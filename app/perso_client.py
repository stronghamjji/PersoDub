"""Perso STT client — speaker diarization + word-level timestamp transcription.

Procedure: (1) issue sas-token -> (2) upload to Azure Blob -> (3) register the file (mediaSeq) ->
(4) create the STT project -> (5) poll progressReason (10s) -> (6) download scriptTimestamps (JSON).

Only the PERSO_API_KEY environment variable is required (ValueError in the
constructor if missing). The workspace id resolves from the key itself when
PERSO_SPACE_SEQ is unset -- see _resolve_space_seq. The key value must never
be exposed in code or logs.
"""
import contextlib
import logging
import os
import re
import sys
import threading
import time
from typing import List, Optional

import httpx

from app import media, netlog, perso_materialize

logger = logging.getLogger("persodub.perso_client")

# PERSO_API_BASE names another of Perso's servers (dev, QA) for a test; each
# has its own accounts and keys (Perso's guide, 2026-11-11).
BASE_URL = (os.environ.get("PERSO_API_BASE") or "https://api.perso.ai").rstrip("/")
# Client identity sent on every Perso API call so Perso can attribute usage to this app.
# Mirrors the official perso-dubbing-plugin, which sends a name/version User-Agent
# (skills/dubbing/lib/client_info.mjs:23) alongside the X-Perso-Client-Host channel on
# every request (http_client.mjs:56).
# The plugin folds no OS into either value; this app reports the platform in its own os=
# field rather than inside the host, so the host stays byte-identical wherever Perso reads
# it -- the header, the User-Agent, or a utm_source -- and mac/Windows stay separable.
APP_NAME = "desktop_app"
# The build's name in the User-Agent and in utm_campaign. Perso's logs and the
# dashboards count by it, so it stays this word.
EDITION = "opensource"


def resolve_identity(platform: str, env) -> tuple:
    """(version, client_host, user_agent) for one runtime.

    Pure on purpose: the constants below are computed once at import, but tests can
    exercise every platform by calling this directly -- reloading the module instead
    would hand out fresh exception classes and break `except`.
    """
    # desktop/package.json is the only place the version is written; the shell passes it
    # down. "0.0.0" marks "not launched by the desktop shell" -- the same unknown-version
    # placeholder the plugin falls back to (client_info.mjs:20).
    version = env.get("PERSODUB_APP_VERSION") or "0.0.0"
    # Friendly "mac"/"windows", not sys.platform's raw darwin/win32, so the stats read
    # without a decoder ring. Linux already names itself "linux".
    os_name = {"darwin": "mac", "win32": "windows"}.get(platform, platform)
    # The edition rides in the User-Agent beside os=, so Perso's logs can tell this build
    # from others while the host stays the one name (user, 2026-11-02).
    return version, APP_NAME, "%s/%s (os=%s; edition=%s)" % (APP_NAME, version, os_name, EDITION)


APP_VERSION, CLIENT_HOST, USER_AGENT = resolve_identity(sys.platform, os.environ)


def _key_headers(api_key: str) -> dict:
    """Auth + app identity for module-level Perso calls (the ones made before a
    PersoClient exists, e.g. the Settings workspace picker). Same three headers
    as PersoClient._headers, so every Perso API call is attributed to this app."""
    return {"XP-API-KEY": api_key, "User-Agent": USER_AGENT,
            "X-Perso-Client-Host": CLIENT_HOST}

# Host the download links resolve against. Not account-specific: the official
# API docs state file paths resolve against portal-media.perso.ai, and the
# perso-dubbing-plugin hardcodes the same default (api_adapter.mjs MEDIA_BASE).
MEDIA_HOST = os.environ.get("PERSO_MEDIA_HOST", "https://portal-media.perso.ai")

# Perso workspace subscription/recharge portal, shown to the user when credits run out.
# Not account-specific (no space/session data embedded) -- same kind of hardcoded, generic
# portal URL the official perso-dubbing-plugin links out to (its SUBSCRIPTION_URL constant,
# skills/dubbing/lib/messages.mjs:4). This app never processes payment itself; it only
# hands the user this link, same as the plugin's billing.mjs does with its Stripe links.
# The workspace with its pricing window already open; it was the subscription tab of
# the space settings (owner, 2026-11-13).
# No language in the three pricing addresses: Perso's site puts it in from the
# browser's own (/en for an English browser, /ko for a Korean one) and keeps the
# query, where /ko showed the Korean page to everyone (measured 2026-11-13).
PERSO_RECHARGE_URL = os.environ.get(
    "PERSO_RECHARGE_URL", "https://perso.ai/workspace/vt?pricing"
)

# Where a user with no key goes to get one. The plugin points at the same portal
# (resolve_key.mjs:90 "Get an API key: https://developers.perso.ai/api-keys"); signing up
# happens there too, so this is the app's only path to a new Perso account.
PERSO_SIGNUP_URL = os.environ.get("PERSO_SIGNUP_URL", "https://developers.perso.ai/api-keys")

# Where a video too long for the plan, or a model the plan does not cover, sends the
# user: the workspace with its pricing window already open, as Recharge does. It was the
# public plan page (user, 2026-10-19); whoever meets either limit has a key, and so a
# Perso account to open the workspace with (owner, 2026-11-13).
PERSO_PRICING_URL = os.environ.get("PERSO_PRICING_URL", "https://perso.ai/workspace/vt?pricing")

# Where the Home sidebar's perso.ai button goes: Perso's workspace. No language in the
# path on purpose -- the site sends the browser to /ko/ or /en/ by its own language.
PERSO_WORKSPACE_URL = os.environ.get("PERSO_WORKSPACE_URL", "https://perso.ai/workspace/vt")

# UTM tags on the outbound links -- mirrors the API-call identity above, the same scheme the
# official plugin uses (messages.mjs:13 "UTM identity — mirrors the API-call identity"):
# utm_source carries the exact CLIENT_HOST the API headers send, so Perso can line up
# "API usage by this app" with "visits from this app" under one name. utm_content says WHICH
# link was clicked, which is what separates new signups from repeat recharges in the report.
# The tail every link into Perso carries; the page adds utm_content for the
# button pressed (ui/src/persoLinks.mjs persoLink), so each link says which.
# utm_campaign names the build, so a visit, a signup or a recharge says this
# one brought it (user, 2026-10-30); utm_source stays the API's CLIENT_HOST
# for the reason above.
UTM_CAMPAIGN = f"{APP_NAME}_{EDITION}"
UTM_TAIL = f"utm_source={CLIENT_HOST}&utm_medium=desktop-app&utm_campaign={UTM_CAMPAIGN}&utm_term=v{APP_VERSION}"


def _with_utm(url: str, content: str) -> str:
    return url + ("&" if "?" in url else "?") + f"{UTM_TAIL}&utm_content={content}"


# How long a proofread is given to show up in the project's progress before a
# "Completed" is believed (PersoClient.proofread).
PROOFREAD_SETTLE_S = 60

RECHARGE_LINK = _with_utm(PERSO_RECHARGE_URL, "recharge")
SIGNUP_LINK = _with_utm(PERSO_SIGNUP_URL, "signup")
PRICING_LINK = _with_utm(PERSO_PRICING_URL, "pricing")
WORKSPACE_LINK = _with_utm(PERSO_WORKSPACE_URL, "home")


class PersoCreditExhaustedError(RuntimeError):
    """Perso billing credits/quota exhausted.

    Detected the same way the official perso-dubbing-plugin does: uniformly by HTTP
    status 402, not by any internal error code in the response body (see
    perso-dubbing-plugin skills/dubbing/lib/scheduler.mjs:22, `isCreditError = (e) =>
    e instanceof PersoApiError && e.httpStatus === 402`). A dedicated exception (not
    plain RuntimeError) so callers can tell "out of credits" apart from other
    PersoClient failures (auth, network, timeout, other server errors) and react to it
    specifically instead of a generic catch-all.
    """

    def __init__(self, message: str = "Perso credits exhausted", link: str = RECHARGE_LINK):
        super().__init__(message)
        self.link = link


class PersoInvalidKeyError(RuntimeError):
    """Perso rejected the API key itself (HTTP 401/403).

    Distinct from PersoCreditExhaustedError for the same reason it exists: the
    fix is different. Out of credits -> recharge; rejected key -> open Settings
    and fix the key. RuntimeError subclass so existing generic handlers still
    catch it."""


class PersoUnavailableError(RuntimeError):
    """Perso's servers are down or overloaded (HTTP 5xx). Not the user's fault
    and nothing to fix on their side -- retrying later is the only remedy.

    A 5xx Perso explains carries its sentence and code (reason, code), which
    the notice shows as a failed project's are; a bare one has neither."""

    def __init__(self, message: str = "Perso server error", reason: str = "", code: str = ""):
        super().__init__(message)
        self.reason = reason
        self.code = code


class PersoProjectFailedError(RuntimeError):
    """Perso took the job, worked on it, and gave up.

    Not an HTTP status -- the request succeeded and the answer said the
    project had failed. The three above are about reaching Perso at all; this
    one is about a project that was reached and did not finish, which is a
    different thing to tell the user and a different thing to do about it.

    Carries Perso's own words so the screen can show exactly what the user
    will read on Perso's own dashboard: nothing here rewrites them.
    """

    def __init__(self, what: str, reason: str = "", code: str = "", failure: Optional[dict] = None):
        self.what = what
        self.reason = reason
        self.code = code
        # Perso's own sentence for it, from the project's record
        # (failure_reason), or None when the record gave none.
        self.failure = failure
        said = reason or "no reason given"
        super().__init__(f"{what} failed: {said} ({code})" if code
                         else f"{what} failed: {said}")


# What Perso answers when a video is longer than the plan allows, and the
# limit inside its sentence: "영상 길이가 60000ms를 초과했습니다 / F4008".
DURATION_LIMIT_CODE = "F4008"
_DURATION_CODE_RE = re.compile(r"\s*/?\s*\b%s\b" % DURATION_LIMIT_CODE)
_LIMIT_MS_RE = re.compile(r"(\d+)\s*ms")


class PersoDurationLimitError(RuntimeError):
    """Perso refused the video as longer than the account's plan allows (HTTP
    400, code F4008). The free plan stops at one minute and the paid ones at 3
    to 60 (perso.ai/pricing, 2026-10-19): about thirty reports came from this one
    refusal, each after the whole video had gone up. Nothing to retry and
    nothing in the app to fix, so the screen says how long the plan allows and
    links to the plans."""

    def __init__(self, reason: str = "", code: str = DURATION_LIMIT_CODE,
                 limit_seconds: Optional[int] = None, link: str = PRICING_LINK):
        self.reason = reason
        self.code = code
        self.limit_seconds = limit_seconds
        self.link = link
        super().__init__(f"Perso refused the video as too long for the plan: {reason or code}")

    @classmethod
    def from_said(cls, said: str) -> "PersoDurationLimitError":
        """From Perso's line as _perso_said gives it, the code taken out of the
        reason (the notice adds it back once) and the limit read off it."""
        found = _LIMIT_MS_RE.search(said)
        limit = int(found.group(1)) // 1000 if found else None
        return cls(reason=_DURATION_CODE_RE.sub("", said).strip(" ./"), limit_seconds=limit or None)


# The code Perso answers a model the plan does not cover with (FINCH needs Pro; NIGHTINGALE
# did too until it opened to every paid plan, perso.ai/pricing 2026-11-23). It comes as a 403, which
# read as a rejected key until it had its own error.
PLAN_REQUIRED_CODE = "VT40314"


class PersoPlanRequiredError(RuntimeError):
    """Perso refused the voice model as one the account's plan does not cover
    (HTTP 403, code VT40314: FINCH needs Pro, NIGHTINGALE any paid plan). Not the key, which
    is what a bare 403 means, and nothing to retry: the screen says so and
    links to the plans."""

    def __init__(self, reason: str = "", code: str = PLAN_REQUIRED_CODE, link: str = PRICING_LINK):
        self.reason = reason
        self.code = code
        self.link = link
        super().__init__(f"Perso refused the voice model for this plan: {reason or code}")


# What Perso answers a free-plan workspace's download of a finished dubbing
# with: HTTP 500, {"code": "VT5003", "detailCode": "FREE_USER_CAN_NOT_DOWNLOAD"},
# while download-info says hasTranslatedVideo (seen live 2026-10-27).
FREE_DOWNLOAD_CODE = "FREE_USER_CAN_NOT_DOWNLOAD"


class PersoFreePlanError(RuntimeError):
    """Perso made the dubbing, took its credits, and will not hand the video
    over: a free-plan workspace cannot download the result (FREE_DOWNLOAD_CODE).
    Not an outage, which the 500 it comes as read as, and nothing to retry:
    the dubbing is on Perso's site, and that is where the job sends the user
    (app/dub_launch.py)."""


class PersoModelRefusedError(RuntimeError):
    """Perso refused because this project's voice model cannot do what was
    asked (HTTP 400, code VT40918): a NIGHTINGALE project has no per-sentence
    voice and no RED speed. Nothing to retry -- the way through is a whole
    proofread, so the screen has to be able to tell this apart."""


# The code Perso answers with when the project's voice model lacks the option.
MODEL_REFUSED_CODE = "VT40918"
NIGHTINGALE = "NIGHTINGALE"
# The voice models a dubbing can be made with are the ones Perso's language
# list names, so one Perso adds is offered without an app update (owner,
# 2026-10-19). These are the ones known on 2026-10-19, in the order the screen
# lists them; a name not here comes after them, in the list's own order.
# LINNET_4_LITE is what a dubbing gets when nobody chose, then LINNET_4, then
# ORIOLE in a language without those: Lite is Perso's own service default
# (perso.ai/pricing "Linnet 4 Lite (default)", 2026-11-18), which the app
# follows itself because it always names the model and Perso's language list
# names no default; when Perso changes it, the app is updated to match. A
# Free plan is refused Lite (VT40314), so there LINNET_4 comes first
# (app/languages.py model_for).
TTS_MODELS = ("LINNET_4_LITE", "ORIOLE", "LINNET_4", "LINNET_3", "WREN", "FINCH", NIGHTINGALE)
DEFAULT_TTS_MODEL = "LINNET_4_LITE"
FALLBACK_TTS_MODEL = "ORIOLE"
# What each known model costs, in credits a second of speech: the page's own
# numbers (ui/src/persoModels.mjs KNOWN, tests/test_mcp_server.py holds the
# two together), for the Dub Agent's question before a Perso dubbing.
TTS_MODEL_RATES = {"LINNET_4_LITE": 0.24, "ORIOLE": 1, "LINNET_4": 1, "LINNET_3": 1, "WREN": 1,
                   "FINCH": 0.2, NIGHTINGALE: 6}
# What a model's name may look like: Perso's own ids are like "LINNET_4".
TTS_MODEL_RE = re.compile(r"^[A-Z][A-Z0-9_]{1,30}$")


def model_label(model: str) -> str:
    """A model id as people read it: "LINNET_4" is "Linnet 4"."""
    return " ".join(w.capitalize() for w in str(model or "").split("_") if w)



def _dubbing_space_candidates(api_key: str, base_url: str = BASE_URL) -> list:
    """Raw workspace dicts the key can dub in (GET /portal/api/v1/spaces).

    Strictly serviceType == "video_translator" first: Perso pairs each account
    with a "studio" sibling that ALSO carries useVideoTranslatorEdit=True
    (observed live 2026-08-06 -- every workspace listed twice under one name),
    so the official plugin's OR-filter shows duplicates and turns a
    one-workspace account into a forced manual pick. The broader tiers only
    apply when nothing matches: dubbing-editable spaces, then all of them
    (the plugin's own fallback -- a transient shape change in the payload must
    not hide real workspaces).
    """
    r = httpx.get(f"{base_url}/portal/api/v1/spaces",
                  headers=_key_headers(api_key), timeout=30)
    _raise_for_status(r)
    spaces = (r.json() or {}).get("result") or []
    vt = [s for s in spaces if s.get("serviceType") == "video_translator"]
    if vt:
        return vt
    editable = [s for s in spaces if s.get("useVideoTranslatorEdit") is True]
    return editable or spaces


def _resolve_space_seq(api_key: str, base_url: str = BASE_URL) -> int:
    """The account's workspace id, resolved from the API key alone.

    Mirrors the official perso-dubbing-plugin's space.mjs: a single candidate
    resolves silently. Several candidates raise with the id/name listing --
    the app cannot guess which workspace's credits to spend, so the user must
    pick one (Settings picker, or PERSO_SPACE_SEQ directly). The workspace id
    appears nowhere in Perso's own web UI, which is why asking the user for
    it up front was never an option.
    """
    candidates = _dubbing_space_candidates(api_key, base_url)
    if not candidates:
        raise ValueError("This Perso API key has no accessible workspace")
    if len(candidates) == 1:
        return int(candidates[0]["spaceSeq"])
    listing = ", ".join(
        f"{s['spaceSeq']} ({s.get('spaceName') or s.get('name') or 'unnamed'})"
        for s in candidates
    )
    raise ValueError(
        f"This Perso API key can use several workspaces -- pick one in "
        f"Settings (or set PERSO_SPACE_SEQ): {listing}"
    )


def list_dubbing_spaces(api_key: str, base_url: str = BASE_URL) -> list:
    """[{seq, name, tier, credits}] for the Settings workspace picker.

    Label data mirrors what the official plugin shows when it asks the user
    to choose (gates.mjs ensureSpace: "name | (plan) | remaining credits" --
    never the internal seq). Credits come from one plan-status call per
    workspace and fail soft to None: an unreachable quota endpoint must not
    hide the workspace itself.
    """
    out = []
    for s in _dubbing_space_candidates(api_key, base_url):
        seq = int(s["spaceSeq"])
        credits = None
        try:
            pr = httpx.get(
                f"{base_url}/video-translator/api/v1/projects/spaces/{seq}/plan/status",
                headers=_key_headers(api_key), timeout=15,
            )
            if pr.status_code == 200:
                res = (pr.json() or {}).get("result") or {}
                rq = res.get("remainingQuota")
                credits = rq.get("remainingQuota") if isinstance(rq, dict) else rq
        except Exception as e:
            # Credits are decoration on a workspace row; the type is all we
            # need, and an httpx error's text can carry the request (and so
            # the key) with it.
            logger.debug("No credit count for Perso workspace %s (%s)", seq, type(e).__name__)
        out.append({"seq": seq,
                    "name": s.get("spaceName") or s.get("name") or f"space {seq}",
                    "tier": s.get("tier"), "credits": credits})
    return out


# Perso says a project failed in more than one way, and only one of them was
# being read. A dub whose cloud project had already failed went on polling for
# the full hour while Perso's own dashboard said it was over (user,
# 2026-09-11). The words here are Perso's, kept as Perso wrote them: the
# reason, and any code it gave, travel to the screen unchanged so the two
# sides can be compared without a translation in between.
_FAILED_WORDS = re.compile(r"fail|error|abort|reject|cancel", re.I)

# Where Perso has been seen to put a code. Read in this order, first one wins.
_CODE_FIELDS = ("errorCode", "failCode", "code", "errorType")


# Anything with "://" in it and whatever follows, plus the "for url" that
# httpx puts in front of it.
_URL_IN_TEXT = re.compile(r"\s*(?:for url:?\s*)?'?\S+://\S+'?", re.I)

# The words a Python library puts around a failure, which read as noise on
# screen: requests' "400 Client Error: Bad Request", urllib3's connection pool
# name, the path after "with url:", and the chain of causes behind it. The
# Gemini key refusal read "400 Client Error: Bad Request for url: https://..."
# cut in the middle of the address (2026-10-20).
_LIBRARY_WORDS = re.compile(r"\b(?:Client|Server) Error:\s*"
                            r"|HTTPS?ConnectionPool\([^)]*\):\s*"
                            r"|\s*with url:\s*\S+"
                            r"|\s*\(Caused by .*$")

# Long enough for a status and Perso's reason with its code, short enough to
# read at a glance under the sentence.
_REASON_MAX = 90


def short_reason(e) -> str:
    """One short clause from an exception, fit to show a person.

    httpx writes "Client error '400 Bad Request' for url
    'https://api.perso.ai/file/api/upload/video'", and that whole thing was
    going on screen -- so the message ended in an address that looked like
    somewhere the user was being sent, when it is this app's own call to
    Perso (user, 2026-09-11). The address is dropped here and kept in the
    log, where it is the diagnosis.
    """
    text = " ".join(str(e or "").split())
    text = _URL_IN_TEXT.sub("", text)
    text = _LIBRARY_WORDS.sub("", text).strip(" .,:;")
    if len(text) > _REASON_MAX:
        text = text[:_REASON_MAX].rsplit(" ", 1)[0].rstrip(" .,:;/") + "…"
    return text or type(e).__name__


def perso_failure(res):
    # type: (dict) -> tuple
    """Has this project failed, and in Perso's own words?

    Returns (failed, (reason, code)) -- both exactly as Perso spelled them,
    because the point of showing them is to match what the user sees on
    Perso's own side, and a rewrite in between would defeat that.
    """
    if not isinstance(res, dict):
        return False, ("", "")
    reason = str(res.get("progressReason") or "").strip()
    flagged = bool(res.get("hasFailed") or res.get("isFailed") or res.get("failed"))
    # "Completed" wins, however the sentence goes on: a reason can carry a
    # word like "cancelled" while describing something that did finish.
    done = reason.lower().startswith("completed")
    said_failed = not done and bool(_FAILED_WORDS.search(reason))
    if not (flagged or said_failed):
        return False, ("", "")
    code = ""
    for key in _CODE_FIELDS:
        value = res.get(key)
        if value not in (None, ""):
            code = str(value)
            break
    return True, (reason, code)


# Why Perso failed a project, in its record (GET .../projects/<seq>/spaces/
# <space>, measured 2026-11-19): failureReason "ENGINE_ERROR" and
# engineErrorMessage.errorMessage, one sentence per language ("en", "ko",
# "pt", ...), "An unauthorized voice was detected. Please use a different
# voice and try again." The app said only "Perso said: Failed" (owner,
# 2026-11-19). Foreign text: one line each, cut at this many characters.
_SENTENCE_MAX = 300
# The one read of a failed project's record holds back the paid failure's
# screen, so it is short and never asked again: connecting and the answer
# 5 s each, about 10 s in all. A read that runs out is no reason (review M1).
RECORD_READ_TIMEOUT = httpx.Timeout(5.0)


def _one_line(value) -> str:
    return " ".join(value.split())[:_SENTENCE_MAX] if isinstance(value, str) else ""


def failure_reason(res) -> dict:
    """{"code": failureReason, "messages": {language: sentence}} from a
    project record, each empty when the record has none. Never raises on a
    record of another shape."""
    if not isinstance(res, dict):
        return {"code": "", "messages": {}}
    engine = res.get("engineErrorMessage")
    said = engine.get("errorMessage") if isinstance(engine, dict) else None
    messages = {}
    if isinstance(said, dict):
        for lang, text in said.items():
            if isinstance(lang, str) and _one_line(text):
                messages[lang] = _one_line(text)
    return {"code": _one_line(res.get("failureReason")), "messages": messages}


def sentence_in(messages, lang: str) -> str:
    """Perso's sentence in `lang`, else in English, else in any language it
    gave, else ""."""
    if not isinstance(messages, dict) or not messages:
        return ""
    return messages.get(lang) or messages.get("en") or next(iter(messages.values()))


def _perso_answer(r: httpx.Response) -> tuple:
    """(code, sentence) of a refusal in Perso's own words: "VT5003 /
    FREE_USER_CAN_NOT_DOWNLOAD" and "Free user cannot download" (seen
    2026-10-27), each "" when the answer has none -- a gateway's bare 502, an
    empty 500."""
    try:
        body = r.json()
    except ValueError:
        return "", ""
    if not isinstance(body, dict):
        return "", ""
    code = " / ".join(str(body[k]) for k in _CODE_FIELDS + ("detailCode",) if body.get(k) not in (None, ""))
    return code, str(body.get("message") or "")


def _from(r: httpx.Response, e: Exception) -> Exception:
    """`e`, carrying the answer it was made from: the job's log writes that
    answer's status, address and body under the step that failed
    (app/jobs.py _failure_lines)."""
    e.response = r
    return e


def _raise_for_status(r: httpx.Response) -> None:
    """r.raise_for_status(), except statuses the UI reacts to specifically get
    their dedicated exception: 402 -> credits, 401/403 -> bad key, 5xx -> Perso
    outage (see app/pipeline.py, which turns each into a structured notice).

    Checked directly on the status code (matching the plugin's "judged uniformly by
    HTTP 402" approach) rather than by inspecting which exception type
    r.raise_for_status() happens to throw.
    """
    if r.status_code >= 400 and FREE_DOWNLOAD_CODE in _perso_answer(r)[0]:
        # Before the 5xx below, which it comes as.
        raise _from(r, PersoFreePlanError("Perso does not let a free-plan workspace download the result "
                                          "(HTTP %d, %s)" % (r.status_code, _perso_answer(r)[0])))
    if r.status_code == 402:
        raise _from(r, PersoCreditExhaustedError())
    if r.status_code == 403 and PLAN_REQUIRED_CODE in _perso_said(r):
        # Perso's sentence without its code, which the notice adds back once.
        raise _from(r, PersoPlanRequiredError(reason=_perso_said(r).replace(PLAN_REQUIRED_CODE, "").strip(" ./")))
    if r.status_code in (401, 403):
        raise _from(r, PersoInvalidKeyError(f"Perso rejected the API key (HTTP {r.status_code})"))
    if r.status_code >= 500:
        code, said = _perso_answer(r)
        raise _from(r, PersoUnavailableError(
            f"Perso server error (HTTP {r.status_code}" + (f", {code})" if code else ")"), reason=said, code=code))
    if r.status_code >= 400:
        # httpx's own text says only "400 Bad Request", and seven refusals
        # reached the issue tracker with nothing to go on (2026-09-28). Perso's
        # answer says why, so it rides along -- without the address.
        said = _perso_said(r)
        if r.status_code == 400 and DURATION_LIMIT_CODE in said:
            raise _from(r, PersoDurationLimitError.from_said(said))
        if said:
            raise httpx.HTTPStatusError(
                f"Client error '{r.status_code} {r.reason_phrase}': Perso said {said}",
                request=r.request, response=r)
    r.raise_for_status()


# The waits before a Perso read is asked again when it failed without a
# reason: a 5xx with no code of Perso's, a 429, a timeout, a dropped
# connection (owner, 2026-10-28). A refusal Perso explains with a code is
# taken at its word: asking again would only be refused again.
RETRY_WAITS = (5, 15, 45)


def _worth_asking_again(r: httpx.Response) -> bool:
    return r.status_code == 429 or (r.status_code >= 500 and not _perso_answer(r)[0])


# Where Perso has been seen to put its reason. Read in this order, all kept.
_REASON_FIELDS = ("message", "detail", "error", "errorMessage") + _CODE_FIELDS


def _raise_for_edit(r: httpx.Response) -> None:
    """_raise_for_status for the editing calls, which have one refusal more:
    the project's voice model cannot do what was asked."""
    if r.status_code == 400 and MODEL_REFUSED_CODE in (r.text or ""):
        raise PersoModelRefusedError(
            "This project's voice model does not support that (%s)" % MODEL_REFUSED_CODE)
    _raise_for_status(r)


def _perso_said(r: httpx.Response) -> str:
    """Perso's reason for a refusal, one short line, or "" when it gave none."""
    try:
        body = r.json()
    except ValueError:
        body = r.text
    if isinstance(body, dict):
        parts = [str(body[k]) for k in _REASON_FIELDS if body.get(k) not in (None, "")]
        text = " / ".join(parts)
    else:
        text = str(body or "")
    text = _URL_IN_TEXT.sub("", " ".join(text.split())).strip(" .,:;")
    return text[:160]


# A credit watch: the balance read before a Perso call and again after it is
# what the call cost -- unless another Perso call of this app ran meanwhile,
# when the difference holds both (a separation read 15 for its own 5 while a
# Wren dub spent 10 beside it, Windows C8, 2026-10-07). A watch another call
# overlapped is not counted: an unknown cost is better than a wrong one.
_WATCH_LOCK = threading.Lock()
_WATCH_SEQ = [0]          # one counter for every begin and end, so order is exact
_WATCHES_OPEN = {}        # watch id -> the sequence number it began at
_WATCHES_CLOSED = []      # (began seq, ended seq, ended at) of the last hour
_WATCH_KEEP_SECONDS = 3600.0


def _tick() -> int:
    _WATCH_SEQ[0] += 1
    return _WATCH_SEQ[0]


def begin_credit_watch(pc):
    """describe_workspace() from before a Perso call, marked as a watch for
    note_credits to close. None when the client cannot describe one."""
    ws = getattr(pc, "describe_workspace", lambda: None)()
    if not ws:
        return ws
    with _WATCH_LOCK:
        wid = _tick()
        _WATCHES_OPEN[wid] = wid
        return dict(ws, _watch=wid)


def _close_credit_watch(wid) -> bool:
    """True when no other Perso call of this app ran while this watch was open.
    Order comes from the sequence counter, not the clock: Windows' clock moves
    every 15.6 ms, and two calls one after the other read as overlapping there."""
    with _WATCH_LOCK:
        began = _WATCHES_OPEN.pop(wid, None)
        if began is None:
            return True
        now = time.monotonic()
        alone = not _WATCHES_OPEN and not any(ended > began for _, ended, _ in _WATCHES_CLOSED)
        _WATCHES_CLOSED.append((began, _tick(), now))
        _WATCHES_CLOSED[:] = [w for w in _WATCHES_CLOSED if now - w[2] < _WATCH_KEEP_SECONDS]
        return alone


def end_credit_watch(ws, pc=None, log=None) -> None:
    """Close a watch whose call failed, so it does not count as still running
    against every later call. Nothing when note_credits closed it already.

    With the client and the job's log, what the call cost before it failed or
    was cancelled is counted first: a paid dubbing that failed said nothing of
    what it had spent (2026-12-08). The balance as it stands at that moment --
    a refund Perso makes later is not seen."""
    if ws and "_watch" in ws:
        if pc is not None and log is not None and ws["_watch"] in _WATCHES_OPEN:
            note_credits(ws, pc, log, "a Perso call that did not finish", unfinished=True)
        _close_credit_watch(ws["_watch"])


def credit_amount(x):
    """A credit amount to 2 decimals (0.24 three times is 0.72, not
    0.7200000000000001), a whole one staying a whole number: the log line
    reads "6", never "6.0"."""
    x = round(x, 2)
    return int(x) if x == int(x) else x


def note_credits(ws, pc, log, what: str, unfinished: bool = False) -> None:
    """Log what THIS call cost -- the balance before minus the balance after --
    and add it to the client's running total, which a finished job reports.

    `ws` is begin_credit_watch() (or describe_workspace()) from before the
    call, or None. A call another Perso call overlapped leaves the total
    unknown (None) instead of wrong. Never raises: by the time this runs the
    work has succeeded and been billed, and a surprise in the credits payload
    must not discard the paid result.
    """
    try:
        alone = _close_credit_watch(ws["_watch"]) if ws and "_watch" in ws else True
        if ws and ws.get("credits") is not None:
            after = (getattr(pc, "describe_workspace", lambda: None)() or {}).get("credits")
            if after is None:
                return
            if not alone:
                log("   Perso credits used: not counted (another Perso job ran at the same time)")
                pc.credits_used = None
                return
            used = credit_amount(float(ws["credits"]) - float(after))
            # What this job used, not what is left: the log travels with a
            # failure report, and docs/privacy.md says the balance never does.
            # A call that did not finish (end_credit_watch) says so only when
            # it cost something: "used: 0" under a refusal is no news.
            if used or not unfinished:
                log(f"   Perso credits used: {used}")
            total = getattr(pc, "credits_used", 0)
            pc.credits_used = None if total is None else credit_amount(total + max(used, 0))
    except Exception as e:
        logger.debug("No credits line after %s (%s)", what, type(e).__name__)
    # The total onto the job's log as well, where it is a job's (app/jobs.py
    # _launch): a job that fails after this has no result to carry it.
    if hasattr(log, "stage_seconds"):
        log.perso_credits = getattr(pc, "credits_used", None)


def _find_download_link(o) -> Optional[str]:
    """The first *DownloadLink in a download answer. The link's key varies
    per target, so the answer is scanned -- the official plugin's own
    fallback (api_adapter.mjs findDownloadLink)."""
    if isinstance(o, dict):
        for k, v in o.items():
            if isinstance(v, str) and k.endswith("DownloadLink") and v:
                return v
            hit = _find_download_link(v)
            if hit:
                return hit
    return None


class PersoClient:
    def __init__(
        self,
        api_key: Optional[str] = None,
        space_seq: Optional[int] = None,
        poll_interval: float = 10.0,
        base_url: str = BASE_URL,
    ):
        # current_value = kit.env first, process env second: a key or workspace
        # saved in Settings applies to this client right away, with no restart.
        from app.settings_env import current_value

        self.api_key = api_key or current_value("PERSO_API_KEY")
        if not self.api_key:
            raise ValueError("PERSO_API_KEY environment variable is not set")
        if space_seq is None:
            # `or None`: PERSO_SPACE_SEQ= (present but empty, e.g. cleared via
            # Settings) must mean "unset", not int("") -> ValueError.
            space_seq = current_value("PERSO_SPACE_SEQ") or None
        if space_seq is None:
            # No pin anywhere: ask Perso which workspace this key belongs to.
            space_seq = _resolve_space_seq(self.api_key, base_url.rstrip("/"))
        self.space_seq = int(space_seq)
        self.poll_interval = poll_interval
        self.base_url = base_url.rstrip("/")
        # Optional () -> bool, set by the caller (app/pipeline.py). Polled
        # inside _wait_completed so Cancel doesn't hang for up to an hour of
        # Perso progress polling. An attribute (not a transcribe() kwarg) so
        # existing callers and test fakes keep their signature.
        self.cancel_check = None
        # True once download_dub took a free-plan workspace's video the
        # project names instead of the refused download: the result plays
        # in the app and is not handed back (dub_launch.py reads it).
        self.free_plan = False
        # The job's log.trace (app/jobs.py _launch), set by the caller like
        # cancel_check: the upload's and the downloads' lines (_say) go into
        # the job's file as well as the app log. None outside a job.
        self.trace = None
        # Credits this client has spent so far, added up by note_credits after
        # each billed call. A finished job reports the total (usage counts).
        self.credits_used = 0
        # mediaSeq per (path, space): a job that uses Perso for BOTH separation
        # and STT must not upload the same multi-hundred-MB video twice.
        self._media_seq_cache = {}

    @property
    def _headers(self) -> dict:
        return {
            "XP-API-KEY": self.api_key,
            "User-Agent": USER_AGENT,
            "X-Perso-Client-Host": CLIENT_HOST,
        }

    def _say(self, line: str, level: str = "INFO") -> None:
        """A transfer line (app/netlog.py): through the job's trace when the
        caller set one, else into the app log."""
        netlog.say(self.trace, logger, line, level)

    def describe_workspace(self) -> dict:
        """{seq, name, tier, credits} of the workspace this client bills.

        Feeds the job log's "Perso workspace: ..." line, so the user can see
        which workspace actually paid -- with a pin saved in Settings but not
        yet applied by a restart, it can differ from what Settings shows.
        The tier (the plan) picks a dubbing's model when nobody chose one
        (app/languages.py model_for). Every lookup fails soft to None fields,
        because a logging helper must never take the job down with it.
        """
        name = tier = credits = None
        try:
            for s in _dubbing_space_candidates(self.api_key, self.base_url):
                if int(s.get("spaceSeq", -1)) == self.space_seq:
                    name = s.get("spaceName") or s.get("name")
                    tier = s.get("tier")
                    break
        except Exception as e:
            logger.debug("Could not name Perso workspace %s (%s)", self.space_seq, type(e).__name__)
        try:
            r = httpx.get(
                f"{self.base_url}/video-translator/api/v1/projects/spaces/{self.space_seq}/plan/status",
                headers=self._headers, timeout=15,
            )
            if r.status_code == 200:
                rq = ((r.json() or {}).get("result") or {}).get("remainingQuota")
                credits = rq.get("remainingQuota") if isinstance(rq, dict) else rq
        except Exception as e:
            logger.debug("Could not read credits for Perso workspace %s (%s)",
                         self.space_seq, type(e).__name__)
        return {"seq": self.space_seq, "name": name, "tier": tier, "credits": credits}

    @staticmethod
    def _is_audio(path: str) -> bool:
        """Whether the file is sound with no picture (app/media.py media_kind).
        Perso registers such a file at an address of its own and makes a
        project of it that is not a video: the official plugin's upload/audio
        and isVideoProject false (api_adapter.mjs), not yet seen live. Asked
        of the file and not of its name, which for a job is always input.mp4."""
        return media.media_kind(path) == "audio"

    def _upload_media(self, video_path: str, space: int, stt: bool = False) -> int:
        """Upload steps (1)-(3), shared by transcribe() and separate():
        issue a SAS token, PUT the file to Azure Blob, register it -> mediaSeq.
        stt registers it for a transcription: Perso's file server then takes a
        paid plan's video up to two hours, not only the plan's dubbing length
        (a Starter's 4:59 was refused at three minutes without it).
        The PUT is written between UPLOAD START and DONE or FAILED lines
        (app/netlog.py); the signed link loses its query on the way."""
        cached = self._media_seq_cache.get((video_path, space, stt))
        if cached is None and stt:
            # What a separation already sent serves a transcription too.
            cached = self._media_seq_cache.get((video_path, space, False))
        if cached is not None:
            return cached
        file_name = os.path.basename(video_path)
        audio = self._is_audio(video_path)
        fmt = media.audio_format(video_path) if audio else None
        if fmt:
            # The plugin picks the audio address by the name's ending, so the
            # name is what tells Perso the format: input.wav, not input.mp4.
            # Sound in any other container keeps the name it came with.
            file_name = "%s.%s" % (os.path.splitext(file_name)[0], fmt)

        # (1) Issue SAS token
        r = httpx.get(
            f"{self.base_url}/file/api/upload/sas-token",
            params={"fileName": file_name}, headers=self._headers, timeout=60,
        )
        _raise_for_status(r)
        blob_sas_url = r.json()["blobSasUrl"]

        # (2) Upload to Azure Blob (direct PUT)
        with open(video_path, "rb") as f:
            data = f.read()
        what = "perso media"
        self._say(netlog.start(what, video_path, blob_sas_url, note=f"({netlog.size_text(len(data))})",
                               word="UPLOAD"))
        began = time.monotonic()
        try:
            r = httpx.put(
                blob_sas_url, content=data,
                headers={"x-ms-blob-type": "BlockBlob",
                         "Content-Type": "application/octet-stream"},
                timeout=1800,
            )
            # The storage's answer comes once the whole file is sent: its size is what went.
            self._say(netlog.connected(what, r.status_code, blob_sas_url, len(data), word="UPLOAD"))
            _raise_for_status(r)
        except Exception as e:
            self._say(netlog.failed(what, time.monotonic() - began, netlog.described(e), blob_sas_url,
                                    word="UPLOAD"), "ERROR")
            raise
        self._say(netlog.done(what, time.monotonic() - began, len(data), word="UPLOAD"))

        # (3) Register the uploaded file -> mediaSeq
        file_url = blob_sas_url.split("?")[0]
        r = httpx.put(
            f"{self.base_url}/file/api/upload/{'audio' if audio else 'video'}",
            json={"spaceSeq": space, "fileUrl": file_url, "fileName": file_name,
                  # Said for a video only: the audio address was never seen to take it.
                  **({"sttMode": True} if stt and not audio else {})},
            headers=self._headers, timeout=120,
        )
        _raise_for_status(r)
        media_seq = r.json()["seq"]
        self._media_seq_cache[(video_path, space, stt)] = media_seq
        return media_seq

    def separate(self, video_path: str, out_dir: str,
                 space_seq: Optional[int] = None, title: Optional[str] = None) -> dict:
        """Voice/background separation through Perso -> {"vocals", "background"}.

        `title` names the project on Perso's workspace, as dub_video's does
        (the plugin's requestAudioSeparation sends it the same way).

        Mirrors the official plugin's flow (api_adapter.mjs): upload -> POST
        audio-separation -> poll -> read the project detail's downloadPathInfo.
        The generic download?target endpoint does NOT serve separation tracks
        (server gap the plugin verified 2026-07), so the project detail is the
        only source. sub_background is ignored -- the local pipeline only ever
        consumes vocals + background (app/separate.py's contract).
        """
        space = int(space_seq) if space_seq is not None else self.space_seq
        media_seq = self._upload_media(video_path, space)

        r = httpx.post(
            f"{self.base_url}/video-translator/api/v1/projects/spaces/{space}/audio-separation",
            json={"mediaSeq": media_seq, "isVideoProject": not self._is_audio(video_path),
                  **({"title": title} if title else {})},
            headers=self._headers, timeout=120,
        )
        _raise_for_status(r)
        project_seq = r.json()["result"]["startGenerateProjectIdList"][0]

        self._wait_completed(project_seq, space, what="Perso separation")

        r = httpx.get(
            f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}",
            headers=self._headers, timeout=60,
        )
        _raise_for_status(r)
        body = r.json() or {}
        info = (body.get("result") or body).get("downloadPathInfo") or {}
        tracks = {"vocals": info.get("originalVoicePath"),
                  "background": info.get("originalBackgroundPath")}
        if not all(tracks.values()):
            raise RuntimeError("Perso separation finished but returned no downloadable tracks")

        os.makedirs(out_dir, exist_ok=True)
        out = {}
        for key, rel in tracks.items():
            # Storage download links, fetched like every other one
            # (download_media): identity only, no API key -- the key must not
            # travel to a different host -- and asked for again when the
            # connection drops.
            # The SAME names local Demucs writes (vocals.wav / background.wav):
            # the per-line voice remake reads work_dir/background.wav by name,
            # and a perso-separated job must feed it identically.
            out[key] = self.download_media(rel, os.path.join(out_dir, f"{key}.wav"), what=f"perso {key}")
        return out

    def dub_video(self, video_path: str, out_path: str,
                  source_code: Optional[str], target_code: str,
                  num_speakers: Optional[int] = None,
                  space_seq: Optional[int] = None, log=None,
                  target_tag: Optional[str] = None,
                  tts_model: str = DEFAULT_TTS_MODEL,
                  title: Optional[str] = None, on_project=None) -> str:
        """Full cloud dub: upload -> translate project -> poll -> download.

        The whole pipeline runs on Perso's side (translation, voices, mix);
        what comes back is the finished dubbed video, saved to out_path.
        Request contract mirrors the official plugin's api_adapter.mjs
        requestTranslation/download exactly (verified 2026-08-31).

        A file that is sound with no picture (_is_audio) goes the plugin's
        audio way, which was not verified: registered as audio, a project
        that is not a video, and the dubbing brought back as a WAV
        (_download_dubbed_audio). Lip-sync is never asked for here.

        `title` names the project on Perso's workspace, as the plugin's
        requestTranslation does; without one Perso names it after the
        uploaded file, which here is always input.mp4 (sheet feedback 4,
        2026-10-21).

        on_project(project_seq, space) is called the moment Perso has taken
        the dubbing, before the wait, as proofread's on_asked is.
        """
        from app.jobs import timed_step  # late, as _wait_completed's JobCancelled

        log = log or (lambda m: None)
        space = int(space_seq) if space_seq is not None else self.space_seq
        # Three steps in the job's file, each between START and DONE lines
        # (timed_step); the three lines the screen reads its progress from
        # are as they were.
        with timed_step(log, "1/3", "upload",
                        bytes=os.path.getsize(video_path) if os.path.isfile(video_path) else None):
            log("   Uploading the video to Perso…")
            media_seq = self._upload_media(video_path, space)
        audio = self._is_audio(video_path)
        with timed_step(log, "2/3", "perso-dubbing", target=target_code, model=tts_model, speakers=num_speakers):
            log("   Perso is dubbing… this takes a few minutes.")

            r = httpx.post(
                f"{self.base_url}/video-translator/api/v1/projects/spaces/{space}/translate",
                json={
                    "mediaSeq": media_seq,
                    "isVideoProject": not audio,
                    # "auto" is the server's own detect-the-source value.
                    "sourceLanguageCode": source_code or "auto",
                    # languageTag tells Perso's regional variants apart (en-GB,
                    # es-ES, pt-PT); the plain code alone means its default region.
                    "targetLanguages": [{"languageCode": target_code, "ttsModel": tts_model,
                                         **({"languageTag": target_tag} if target_tag else {})}],
                    "numberOfSpeakers": int(num_speakers) if num_speakers else 1,
                    "preferredSpeedType": "GREEN",
                    **({"title": title} if title else {}),
                },
                headers=self._headers, timeout=120,
            )
            _raise_for_status(r)
            project_seq = r.json()["result"]["startGenerateProjectIdList"][0]
            # Handed over before the wait: from here on the credits are spent
            # and the project is where the result is, whatever happens to the
            # download (Windows, 2026-10-27).
            if on_project:
                on_project(project_seq, space)
            logger.info("Perso dubbing project %s (workspace %s)", project_seq, space)

            self._wait_completed(project_seq, space, what="Perso dubbing", read_reason=True)
        with timed_step(log, "3/3", "download", project=project_seq):
            log("   Downloading the finished video…")
            return self.download_dub(project_seq, out_path, space, audio=audio)

    def download_dub(self, project_seq: int, out_path: str,
                     space_seq: Optional[int] = None, audio: bool = False) -> str:
        """Save a finished project's dubbed video to out_path. Free: a download.

        `audio` is for a project made of sound with no picture: there is no
        video of it, so its dubbing is fetched as sound and saved as a WAV
        (_download_dubbed_audio)."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        # The gate the plugin checks before asking for a link: a completed
        # project whose video is not served yet must fail loudly, not save
        # an empty file.
        project = f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}"
        r = self._read("perso download info", f"{project}/download-info", timeout=60)
        info = (r.json() or {}).get("result") or {}
        if audio:
            return self._download_dubbed_audio(project, info, out_path)
        if info.get("hasTranslatedVideo") is False:
            raise RuntimeError("Perso dubbing finished but the video is not ready to download")

        try:
            r = self._read("perso download link", f"{project}/download", params={"target": "dubbingVideo"},
                           timeout=120)
            link = r.json()["result"]["videoFile"]["videoDownloadLink"]
        except PersoFreePlanError as refused:
            # A free-plan workspace gets no download link, but the project
            # itself names the finished video's storage file
            # (translatedMetaData.filePath) -- the one Perso's own web player
            # plays to that same workspace, open on the media host like every
            # other storage link (seen live 2026-11-07: fetched with no key).
            # The app takes that file, so the dubbing is a job like any other
            # (owner, 2026-11-07). A project that names no file -- or one the
            # extra read cannot get, Perso being down or answering in another
            # shape -- is what it was before: the dubbing stays on Perso, and
            # that is the outcome dub_launch.py tells apart, never a server
            # error in its place.
            try:
                link = self._free_plan_video(project)
            except Exception as err:  # noqa: BLE001 -- any failure of the extra read
                logger.warning("Perso project could not be read for the free-plan video: %s", err)
                link = None
            if not link:
                raise refused
            # The result plays in the app but is not handed back: Perso sells
            # the download, and the screen dims its button (owner, 2026-11-09).
            self.free_plan = True
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        # A storage link, fetched like every other one: identity only, no API
        # key, and asked for again when the connection drops.
        return self.download_media(link, out_path, what="perso dubbing")

    def _download_dubbed_audio(self, project: str, info: dict, out_path: str) -> str:
        """An audio project's dubbing, the new voices over the background,
        saved to out_path as a WAV. The target, the two flags and the link's
        key are the official plugin's (api_adapter.mjs download, kind audio);
        none of them had been seen live when this was written.

        What Perso serves is made a WAV here unless it is one already. The
        result that is there stays whole until the new one is: after edits
        this fetches over a dubbing the user already has."""
        # Not ready only when both flags say so, as the plugin reads them.
        if info.get("hasTranslatedVoice") is False and info.get("hasTranslateAudio") is False:
            raise RuntimeError("Perso dubbing finished but the audio is not ready to download")
        r = self._read("perso download link", f"{project}/download",
                       params={"target": "voiceWithBackgroundAudio"}, timeout=120)
        result = (r.json() or {}).get("result") or {}
        link = ((result.get("audioFile") or {}).get("voiceWithBackgroundAudioDownloadLink")
                or _find_download_link(result))
        if not link:
            raise RuntimeError("Perso served no download link for the dubbed audio")
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        # The second name ends in .wav because ffmpeg goes by the ending.
        src, new = out_path + ".perso-src", out_path + ".perso-new.wav"
        try:
            self.download_media(link, src, what="perso dubbing")
            if media.audio_format(src) == "wav":
                os.replace(src, out_path)
            else:
                perso_materialize._ffmpeg_to_wav(src, new)
                os.replace(new, out_path)
        finally:
            for leftover in (src, new):
                with contextlib.suppress(OSError):
                    os.remove(leftover)
        return out_path

    def _free_plan_video(self, project: str) -> Optional[str]:
        """The finished video's storage path from the project's own answer,
        or None when the answer names none."""
        r = self._read("perso project", project, timeout=60)
        # The project comes unwrapped (no "result" around it, seen live
        # 2026-11-07), unlike most answers; both shapes are read.
        body = r.json() or {}
        meta = (body.get("result") or body).get("translatedMetaData") or {}
        path = meta.get("filePath")
        if not path:
            logger.info("Perso project names no translated video file for the free-plan workspace")
            return None
        logger.info("Free-plan workspace: taking the translated video the project names")
        return path

    def get_project_script(self, project_seq: int, space_seq: Optional[int] = None) -> dict:
        """A dubbing project's script: {"sentences": [...], "speakers": [...]}.

        Pages through GET /projects/{seq}/spaces/{space}/script the way the
        official plugin's getProjectScript does (size 100, cursor pagination;
        every page carries the full speaker array, last one wins). Sentences
        carry originalText/translatedText, offsetMs/durationMs, a per-sentence
        audioUrl and speakerOrderIndex (shape verified live 2026-08-31).
        """
        space = int(space_seq) if space_seq is not None else self.space_seq
        sentences, speakers = [], []
        cursor = None
        for _ in range(50):
            params = {"size": 100}
            if cursor is not None:
                params["cursorId"] = cursor
            r = httpx.get(
                f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}/script",
                params=params, headers=self._headers, timeout=60,
            )
            _raise_for_status(r)
            body = r.json() or {}
            body = body.get("result") or body
            sentences.extend(body.get("sentences") or [])
            if body.get("speakers"):
                speakers = body["speakers"]
            if not body.get("hasNext"):
                break
            cursor = body.get("nextCursorId")
        return {"sentences": sentences, "speakers": speakers}

    def add_speaker_from_sentence(self, project_seq: int, sentence_seq: int,
                                  space_seq: Optional[int] = None) -> dict:
        """Give one sentence a NEW speaker, derived from that sentence's own
        audio -- the write API the official plugin's speaker.mjs uses. The
        response shape is unverified upstream; callers re-read the script to
        confirm the effect (the plugin's own defensive pattern)."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        r = httpx.post(
            f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}/speakers/from-sentence",
            json={"sourceSentenceSeq": sentence_seq},
            headers=self._headers, timeout=120,
        )
        _raise_for_status(r)
        return r.json() or {}

    # ── Editing a finished dub on Perso's side ──────────────────────────────
    # One sentence at a time, or the whole project (proofread). Request and
    # response fields are the documented ones (developers.perso.ai, read
    # 2026-09-29). None of the writes had been called for real when this was
    # written -- the owner had not approved spending credits -- so every
    # answer is read defensively: a field that is missing is None, not a crash.

    def _sentence_url(self, project_seq: int, sentence_seq: int, tail: str = "") -> str:
        return (f"{self.base_url}/video-translator/api/v1/project/{project_seq}"
                f"/audio-sentence/{sentence_seq}{tail}")

    @staticmethod
    def _result(r: httpx.Response) -> dict:
        """The `result` of an answer, or the answer itself when it has none."""
        _raise_for_edit(r)
        try:
            body = r.json()
        except ValueError:
            return {}
        if not isinstance(body, dict):
            return {}
        res = body.get("result", body)
        return res if isinstance(res, dict) else {}

    def edit_sentence(self, project_seq: int, sentence_seq: int, text: str) -> dict:
        """Give one sentence new words. Perso takes them as the sentence's new
        SOURCE (originalText) and translates them again, fitted to its time;
        the answer's translatedText is what it keeps, and may differ from
        `text`. The sentence has no voice until generate-audio (audioUrl is
        empty meanwhile). Free (seen live 2026-09-29)."""
        r = httpx.patch(self._sentence_url(project_seq, sentence_seq),
                        json={"targetText": text}, headers=self._headers, timeout=120)
        return self._result(r)

    def match_rewrite(self, project_seq: int, sentence_seq: int, text: str) -> dict:
        """How well `text` would fit the sentence's time: {matchingRate, rewrite}.
        Nothing is saved -- it is the check Perso's own editor runs when a
        field loses focus (seen in the browser, 2026-09-10)."""
        r = httpx.post(self._sentence_url(project_seq, sentence_seq, "/match-rewrite"),
                       json={"targetText": text}, headers=self._headers, timeout=60)
        return self._result(r)

    def regenerate_sentence_audio(self, project_seq: int, sentence_seq: int, text: str) -> dict:
        """Speak one sentence again in Perso's voice. It speaks the words the
        sentence has SAVED (edit_sentence); targetText is required but not
        spoken (seen live 2026-09-29). Answers when the voice exists, with
        its generateAudioFilePath (relative, under MEDIA_HOST). Counted as
        spending credits, though none were taken on 2026-09-29.
        A NIGHTINGALE project refuses: PersoModelRefusedError."""
        r = httpx.patch(self._sentence_url(project_seq, sentence_seq, "/generate-audio"),
                        json={"targetText": text}, headers=self._headers, timeout=300)
        return self._result(r)

    def reset_sentence(self, project_seq: int, sentence_seq: int) -> dict:
        """Put one sentence back to what the last proofread left."""
        r = httpx.put(self._sentence_url(project_seq, sentence_seq, "/reset"),
                      headers=self._headers, timeout=120)
        return self._result(r)

    def project_detail(self, project_seq: int, space_seq: Optional[int] = None, timeout=60) -> dict:
        """The project's own record: ttsModel, isEditable, progress (seen live
        2026-09-29; it arrives with no `result` around it)."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        r = httpx.get(
            f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}",
            headers=self._headers, timeout=timeout,
        )
        return self._result(r)

    def retranslation_status(self, project_seq: int, space_seq: Optional[int] = None) -> bool:
        """Whether Perso would take a proofread of this project right now.
        False on a project nothing was changed in (seen live 2026-09-29)."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        r = httpx.get(
            f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}"
            "/retranslation/status",
            headers=self._headers, timeout=60,
        )
        return bool(self._result(r).get("retranslateAvailable"))

    def proofread_price(self, project_seq: int, duration_ms: int, width: int, height: int,
                        space_seq: Optional[int] = None,
                        tts_model: Optional[str] = None) -> dict:
        """What a proofread of this project would cost, asked of Perso's
        estimate: {"credits": number or None, "export_count": int or None}.
        Free, a read. The address and fields are the documented ones
        (developers.perso.ai, read 2026-09-30) and were never seen live, so a
        field that is missing or not a number is None, not a guess: the
        discounted price is what Perso takes, the list price stands in for it.
        export_count is 1 on a NIGHTINGALE project never proofread."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        params = {"mediaType": "video", "durationMs": int(duration_ms),
                  "width": int(width), "height": int(height),
                  "projectSeq": int(project_seq)}
        if tts_model:
            # The rate per second depends on the voice model (NIGHTINGALE: 6).
            params["ttsModelCounts"] = "%s:1" % tts_model
        r = httpx.get(
            f"{self.base_url}/video-translator/api/v1/projects/spaces/{space}/media/quota",
            params=params, headers=self._headers, timeout=30,
        )
        res = self._result(r)

        def number(value):
            ok = isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0
            return value if ok else None

        credits = number(res.get("promotionExpectedUsedQuota"))
        if credits is None:
            credits = number(res.get("expectedUsedQuota"))
        count = res.get("exportCount")
        return {"credits": credits,
                "export_count": count if isinstance(count, int) and not isinstance(count, bool) else None}

    def proofread(self, project_seq: int, space_seq: Optional[int] = None,
                  speed: str = "GREEN", lip_sync: Optional[bool] = None,
                  on_asked=None) -> None:
        """Have Perso go over the whole project again, and wait until it has.
        SPENDS CREDITS (what the first dub cost; a NIGHTINGALE project's first
        one is free). RED on a NIGHTINGALE project: PersoModelRefusedError.

        on_asked() is called the moment Perso has taken the request, before
        the wait: from there on the credits are spent, whatever happens to
        this process, and the caller may want that written down."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        body = {"preferredSpeedType": speed}
        if lip_sync is not None:
            body["isLipSync"] = bool(lip_sync)
        r = httpx.post(
            f"{self.base_url}/video-translator/api/v1/project/{project_seq}/space/{space}/proofread",
            json=body, headers=self._headers, timeout=120,
        )
        _raise_for_edit(r)
        if on_asked:
            on_asked()
        logger.info("Perso proofread of project %s (workspace %s)", project_seq, space)
        # The project said "Completed" before this was asked, and may go on
        # saying so for a moment: that one must not be taken for the new run.
        self._wait_completed(project_seq, space, what="All at once",
                             settle_s=PROOFREAD_SETTLE_S)

    def wait_for_project(self, project_seq: int, space_seq: Optional[int] = None,
                         what: str = "Perso") -> None:
        """Wait until a project Perso is already working on has finished."""
        space = int(space_seq) if space_seq is not None else self.space_seq
        self._wait_completed(project_seq, space, what=what)

    def download_media(self, url: str, out_path: str, what: str = "perso file") -> str:
        """Fetch one storage file (a sentence's audio, a subtitle) to disk,
        between DOWNLOAD START and DONE or FAILED lines (app/netlog.py).
        Identity headers only -- storage links never see the API key.

        httpx.get reads the whole answer before it returns, so the CONNECTED
        line -- the status and the size -- is written once the bytes are in."""
        full = url if url.startswith("http") else MEDIA_HOST + url
        self._say(netlog.start(what, full, out_path))
        began = time.monotonic()
        try:
            # The file is the paid-for result; a connection dropped mid-body
            # (httpx RemoteProtocolError, Windows 2026-09-29) threw it away with
            # the credits already spent. Storage links are safe to ask for again,
            # so a dropped connection is asked again, twice, before giving up.
            for attempt in range(3):
                try:
                    r = httpx.get(full, headers={"User-Agent": USER_AGENT,
                                                 "X-Perso-Client-Host": CLIENT_HOST}, timeout=1800)
                    break
                except httpx.TransportError as e:
                    if attempt == 2:
                        raise
                    self._say(netlog.retry(what, attempt + 2, 3, time.monotonic() - began, netlog.described(e)),
                              "WARNING")
                    time.sleep(2 * (attempt + 1))
            self._say(netlog.connected(what, r.status_code, full, len(r.content)))
            _raise_for_status(r)
            with open(out_path, "wb") as f:
                f.write(r.content)
        except Exception as e:
            self._say(netlog.failed(what, time.monotonic() - began, netlog.described(e), full), "ERROR")
            raise
        self._say(netlog.done(what, time.monotonic() - began, len(r.content)))
        return out_path

    def _read(self, what: str, url: str, quiet: bool = False, **kw) -> httpx.Response:
        """GET one Perso API address and check the answer (_raise_for_status),
        asked again after each of RETRY_WAITS while it fails without a reason
        (_worth_asking_again). Written as a download is (app/netlog.py):
        START, CONNECTED, a RETRY before each new try, then DONE or FAILED.
        `quiet` is for the progress poll, asked every few seconds for
        minutes: its lines start with the first try that went wrong."""
        began = time.monotonic()
        loud = not quiet
        if loud:
            self._say(netlog.start(what, url))
        tries = len(RETRY_WAITS) + 1
        try:
            for n, wait in enumerate(RETRY_WAITS + (None,), start=1):
                try:
                    r = httpx.get(url, headers=self._headers, **kw)
                except httpx.TransportError as e:   # a timeout is one too
                    if wait is None:
                        raise
                    why = netlog.described(e)
                else:
                    if loud:
                        self._say(netlog.connected(what, r.status_code, url, len(r.content)))
                    if wait is None or not _worth_asking_again(r):
                        _raise_for_status(r)
                        break
                    why = f"HTTP {r.status_code} with no reason given"
                loud = True
                self._say(netlog.retry(what, n + 1, tries, time.monotonic() - began, why), "WARNING")
                time.sleep(wait)
        except Exception as e:
            self._say(netlog.failed(what, time.monotonic() - began, netlog.described(e), url), "ERROR")
            raise
        if loud:
            self._say(netlog.done(what, time.monotonic() - began, len(r.content)))
        return r

    def download_target(self, project_seq: int, target: str, out_path: str,
                        space_seq: Optional[int] = None) -> str:
        """Download one of a project's named artifacts (e.g. backgroundAudio).

        The link's key varies per target, so the response is scanned for any
        *DownloadLink value (_find_download_link).
        """
        space = int(space_seq) if space_seq is not None else self.space_seq
        r = httpx.get(
            f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}/download",
            params={"target": target}, headers=self._headers, timeout=120,
        )
        _raise_for_status(r)
        link = _find_download_link((r.json() or {}).get("result") or {})
        if not link:
            raise RuntimeError(f"Perso served no download link for {target}")
        return self.download_media(link, out_path, what=f"perso {target}")

    def transcribe(self, video_path: str, space_seq: Optional[int] = None,
                   title: Optional[str] = None) -> list:
        """Upload one video to Perso STT and return scriptTimestamps (JSON).

        The return value is a list of segments (each: order/speaker_name/text_original/words).
        Use perso_to_cues() to convert it into our cue format. `title` names
        the project on Perso's workspace, as dub_video's does (the plugin's
        requestStt sends it the same way).
        """
        space = int(space_seq) if space_seq is not None else self.space_seq
        media_seq = self._upload_media(video_path, space, stt=True)

        # (4) Create the STT project -> projectSeq
        r = httpx.post(
            f"{self.base_url}/video-translator/api/v1/projects/spaces/{space}/stt",
            json={"mediaSeq": media_seq, "isVideoProject": not self._is_audio(video_path),
                  **({"title": title} if title else {})},
            headers=self._headers, timeout=120,
        )
        _raise_for_status(r)
        project_seq = r.json()["result"]["startGenerateProjectIdList"][0]

        # (5) Poll until completion
        self._wait_completed(project_seq, space)

        # (6) Download scriptTimestamps
        return self._fetch_script_timestamps(project_seq, space)

    def _wait_completed(self, project_seq: int, space: int, timeout_s: int = 3600,
                        what: str = "Perso STT", settle_s: float = 0, read_reason: bool = False) -> None:
        """settle_s is for work asked of a project that had ALREADY finished:
        for that long a "Completed" is the old run's unless the project has
        been seen doing something else since. read_reason: a failure carries
        Perso's own sentence for it (_failure_of), for a dubbing."""
        began = time.time()
        deadline = began + timeout_s
        moved = False
        said = None
        while time.time() < deadline:
            if self.cancel_check and self.cancel_check():
                from app.jobs import JobCancelled
                raise JobCancelled(f"cancelled while waiting for {what}")
            r = self._read(f"{what} progress",
                           f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/space/{space}/progress",
                           quiet=True, timeout=60)
            res = r.json().get("result", {}) or {}
            # Every change of mind, written down. This loop used to run for up
            # to an hour saying nothing at all, so when the user saw "failed"
            # on Perso's own dashboard while this app carried on there was no
            # record of what Perso had actually been telling us
            # (user, 2026-09-11).
            reason = str(res.get("progressReason") or "")
            if reason != said:
                logger.info("%s project %s: %s", what, project_seq, reason or "(no reason given)")
                said = reason
            failed, (why, code) = perso_failure(res)
            if failed:
                logger.warning("%s project %s failed: %s %s", what, project_seq, why, code)
                failure = self._failure_of(project_seq, space, res, what) if read_reason else None
                raise PersoProjectFailedError(what, why, code, failure=failure)
            if reason != "Completed":
                moved = True
            elif moved or time.time() - began >= settle_s:
                return
            time.sleep(self.poll_interval)
        raise TimeoutError(f"{what} timed out after {timeout_s}s (last said: {said or 'nothing'})")

    def _failure_of(self, project_seq: int, space: int, res: dict, what: str) -> Optional[dict]:
        """Perso's reason for a project that failed (failure_reason): from the
        progress answer `res` when it carries the sentences, else from one
        short read of the project's record, where they were measured; a code
        the progress answer gave stays when the record has none (review I1).
        None when neither says anything."""
        failure = failure_reason(res)
        if not failure["messages"]:
            try:
                record = failure_reason(self.project_detail(project_seq, space, timeout=RECORD_READ_TIMEOUT))
            except Exception as e:
                logger.info("%s project %s: its record could not be read (%s)", what, project_seq, type(e).__name__)
            else:
                failure = {"code": record["code"] or failure["code"], "messages": record["messages"]}
        if not (failure["code"] or failure["messages"]):
            return None
        self._say("%s project %s: Perso said %s: %s" % (
            what, project_seq, failure["code"] or "(no code)",
            sentence_in(failure["messages"], "en") or "(no sentence)"), "WARNING")
        return failure

    def _fetch_script_timestamps(self, project_seq: int, space: int) -> list:
        r = httpx.get(
            f"{self.base_url}/video-translator/api/v1/projects/{project_seq}/spaces/{space}/download",
            params={"target": "scriptTimestamps"}, headers=self._headers, timeout=120,
        )
        _raise_for_status(r)
        link = r.json()["result"]["audioFile"]["scriptTimestampsDownloadLink"]
        # The link may arrive relative (/perso-storage/...) or already absolute;
        # the official plugin's absolutize() handles both the same way.
        url = link if link.startswith("http") else MEDIA_HOST + link
        # Identity only, no API key: this is a storage download link, not the
        # Perso API -- the key must not travel to a different host.
        r = httpx.get(url, headers={"User-Agent": USER_AGENT,
                                    "X-Perso-Client-Host": CLIENT_HOST}, timeout=120)
        _raise_for_status(r)
        return r.json()


def perso_to_cues(script_json: list) -> List[dict]:
    """Convert Perso scriptTimestamps -> our cue format (pure function).

    Turns each segment into {start, end, text, speaker_id}.
    Times are the minimum start and maximum end of the word timestamps (real data
    contains start>end reversals, so min/max makes it robust). Speaker prefers speaker_name.
    Segments with no words are skipped.
    """
    cues = []
    for seg in script_json:
        word_groups = seg.get("words") or []
        words = word_groups[0] if word_groups else []
        starts = [w["start"] for w in words if "start" in w]
        ends = [w["end"] for w in words if "end" in w]
        if not starts or not ends:
            continue
        text = (seg.get("text_original") or "").strip()
        speaker = seg.get("speaker_name") or seg.get("speaker_id")
        cues.append({
            "start": min(starts),
            "end": max(ends),
            "text": text,
            "speaker_id": speaker,
        })
    return cues


def _safe_name(speaker: str) -> str:
    """Turn a speaker name into a filename-safe form (pure function)."""
    return "".join(ch if ch.isalnum() else "_" for ch in str(speaker))


def pick_speaker_spans(
    cues: List[dict],
    min_total: float = 6.0,
    max_total: float = 15.0,
    guard: float = 0.3,
) -> dict:
    """Pick clean sample time ranges per speaker (pure function).

    Lines that sit within guard (0.3s) of another speaker's line risk contamination and are excluded.
    Remaining lines are picked longest-first to build a span list whose per-speaker total is
    between min_total and max_total seconds. {speaker: [[start,end], ...]} (spans sorted by start).
    """
    clean = []
    for i, c in enumerate(cues):
        spk = c.get("speaker_id")
        if not spk:
            continue
        contaminated = False
        for j, d in enumerate(cues):
            if i == j or d.get("speaker_id") == spk:
                continue
            # Gap between the two ranges (negative if overlapping) — within guard counts as contamination
            gap = max(d["start"] - c["end"], c["start"] - d["end"])
            if gap <= guard:
                contaminated = True
                break
        if not contaminated:
            clean.append(c)

    by_spk: dict = {}
    for c in clean:
        by_spk.setdefault(c["speaker_id"], []).append(c)

    out: dict = {}
    for spk, cs in by_spk.items():
        cs = sorted(cs, key=lambda c: c["end"] - c["start"], reverse=True)
        spans = []
        total = 0.0
        for c in cs:
            if total >= min_total:
                break
            dur = c["end"] - c["start"]
            # If something is already collected and adding this line would exceed max, look for a shorter line
            if total > 0 and total + dur > max_total:
                continue
            spans.append([c["start"], c["end"]])
            total += dur
        if spans:
            out[spk] = sorted(spans)
    return out
