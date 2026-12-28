"""Perso's own text to speech (the web service's "Text to Speech"), the voice maker's paid model.

Not in Perso's public API docs: these are the web service's addresses, and they answer the app's key (read, and
one sentence made, 2026-12-18). A script is a TTS project there (a draft in the user's list, under the job's
name) and a line a sentence of it: added or changed, asked to be made, waited for, and its wav taken.

What it acts that the models on this computer read aloud as words: audio tags in square brackets ("[laughs]",
"[whispers]"), written in English inside the sentence.
"""
import logging
import re
import time

import httpx

from app.i18n import both, t
from app.jobs import JobCancelled, shown_error
from app.perso_client import (
    CLIENT_HOST,
    MEDIA_HOST,
    USER_AGENT,
    PersoClient,
    PersoCreditExhaustedError,
    PersoInvalidKeyError,
    PersoUnavailableError,
    _raise_for_status,
)

logger = logging.getLogger("persodub.perso_tts")

API = "/video-translator/api/v1"
# The languages Perso lists its voices under beyond the nineteen this app already names: fifty more, each with a
# voice or more (GET /tts/voices/filter-options and /tts/voices?language=, 69 in all on 2026-12-18), under the names
# Perso's own language list gives them (app/perso_languages.json), in the order of those names.
# shortcut: that day's answer, kept here; read filter-options when a language Perso adds must show without an update.
MORE_LANGUAGES = {
    "af": "Afrikaans", "hy": "Armenian", "as": "Assamese", "az": "Azerbaijani", "bn": "Bengali", "bs": "Bosnian",
    "bg": "Bulgarian", "my": "Burmese", "yue": "Cantonese", "ca": "Catalan", "ceb": "Cebuano", "hr": "Croatian",
    "nl": "Dutch", "et": "Estonian", "fil": "Filipino", "fi": "Finnish", "ka": "Georgian", "gu": "Gujarati",
    "he": "Hebrew", "hi": "Hindi", "id": "Indonesian", "ga": "Irish", "kn": "Kannada", "kk": "Kazakh", "ky": "Kyrgyz",
    "lv": "Latvian", "lt": "Lithuanian", "lb": "Luxembourgish", "mk": "Macedonian", "ms": "Malay", "ml": "Malayalam",
    "mr": "Marathi", "mn": "Mongolian", "ne": "Nepali", "no": "Norwegian", "or": "Odia", "ps": "Pashto",
    "pa": "Punjabi", "ro": "Romanian", "sr": "Serbian", "sk": "Slovak", "so": "Somali", "sw": "Swahili",
    "ta": "Tamil", "te": "Telugu", "th": "Thai", "uk": "Ukrainian", "ur": "Urdu", "uz": "Uzbek", "vi": "Vietnamese",
}
VOICE_ID = re.compile(r"(\d+):.{1,80}")   # "19:Jessica Anne Bogart": Perso's number, and the name the screen shows
PAGE = 100                                # the most voices Perso gives in one answer
WAIT_SECONDS = 300                        # a sentence was made in 2 to 10 s (2026-12-18)

_voices = {}   # language -> its voices. shortcut: kept until the app closes, read again if Perso's list is seen to change in a day


def _ask(method: str, path: str, body=None):
    """One call with the app's key; `{space}` in the path is the workspace. The answer's `result`.
    A refusal the screen has a sentence for is raised with it, in the user's language."""
    try:
        pc = PersoClient()
    except ValueError:   # no key, or several workspaces and none picked
        raise shown_error(*both("Add your Perso API key in Settings first."))
    url = pc.base_url + API + path.replace("{space}", str(pc.space_seq))
    route = "%s %s" % (method, path.split("?", 1)[0])   # the call without the workspace's number or the query
    try:
        if method == "GET":
            r = pc._read("perso tts", url, quiet=True, timeout=60)
        else:
            r = httpx.request(method, url, headers=pc._headers, json=body, timeout=60)
            _raise_for_status(r)
    except PersoCreditExhaustedError:
        logger.warning("PERSO TTS %s refused: credits used up", route)
        raise shown_error(*both("Perso credits are used up. Recharge to continue."))
    except PersoInvalidKeyError:
        logger.warning("PERSO TTS %s refused: the key was rejected", route)
        raise shown_error(*both("Perso rejected the API key. Open Settings and check the key."))
    except PersoUnavailableError:
        logger.warning("PERSO TTS %s failed: Perso's server is unavailable", route)
        raise shown_error(*both("Perso's server is temporarily unavailable. Try again in a few minutes."))
    except httpx.HTTPError as e:
        logger.warning("PERSO TTS %s failed: %s", route,
                       "HTTP %d" % e.response.status_code if isinstance(e, httpx.HTTPStatusError) else type(e).__name__)
        raise
    return (r.json() or {}).get("result") if r.content else None


def voices(language: str) -> list:
    """The voices Perso offers for a language, the recommended ones first: each its id for this app
    ("number:name"), its gender, and the address of a sample that costs nothing to hear."""
    if language not in _voices:
        rows, page = [], 0
        while True:
            res = _ask("GET", "/tts/voices?language=%s&size=%d&page=%d" % (language, PAGE, page))
            rows += res["content"]
            if not res.get("hasNext"):
                break
            page += 1
        rows.sort(key=lambda v: (not v.get("isRecommended"), v.get("recommendOrder") or 0))   # stable: Perso's order within
        # The whole name ("Mark - Natural Conversations"), not shortName: 79 of the 316 voices for Korean share a
        # short name with another, and no two share a whole one (2026-12-18).
        _voices[language] = [{"id": "%d:%s" % (v["voiceSeq"], (v.get("name") or v.get("shortName") or "")[:80]),
                              "gender": v.get("gender"),
                              "sample": MEDIA_HOST + v["previewAudioUrl"] if v.get("previewAudioUrl") else None}
                             for v in rows]
    return _voices[language]


def quote(chars: int) -> float:
    """The credits Perso says making that many characters takes from this workspace now. Perso's own answer, never
    worked out here: the same 100 characters were 12 credits on a free plan and 0.4 on another (2026-12-18).
    The promotion's figure when there is one: it is what was taken (0.1 said, 0.1 taken, against 0.2)."""
    res = _ask("GET", "/projects/spaces/{space}/tts/quota?characterCount=%d" % chars) or {}
    promo = res.get("promotionExpectedUsedQuota")
    return res.get("expectedUsedQuota") if promo is None else promo


def speak(text: str, voice: str, title: str, at=None, cancel_check=lambda: False):
    """One sentence as wav bytes, and where it is at Perso: (project, sentence).
    `at`: where the script's lines are, (project, this line's sentence or None)."""
    seq = int(VOICE_ID.fullmatch(voice).group(1))
    project, sentence = at or (None, None)
    if project is None:
        project = _ask("POST", "/projects/spaces/{space}/tts", {"title": title})["projectSeq"]
    sentences = "/projects/%d/spaces/{space}/tts/sentences" % project
    line = {"text": text, "voiceType": "CATALOG", "voiceSeq": seq}

    def added():
        return _ask("POST", sentences, {"sentences": [line]})["sentences"][0]["sentenceSeq"]
    try:
        if sentence:
            _ask("PATCH", sentences, {"sentences": [{"sentenceSeq": sentence, **line}]})
        else:
            sentence = added()
        _ask("POST", sentences + "/generate", {"sentenceSeqs": [sentence]})
    except httpx.HTTPStatusError as e:
        # Perso makes a sentence again only once its words or voice changed (409, TTS_SENTENCE_ALREADY_GENERATED:
        # 2026-12-18): a line made again as it is becomes a new sentence.
        if e.response.status_code != 409:
            raise
        sentence = added()
        _ask("POST", sentences + "/generate", {"sentenceSeqs": [sentence]})
    until = time.monotonic() + WAIT_SECONDS
    while True:
        rows = _ask("GET", "/projects/%d/spaces/{space}/tts" % project)["sentences"]
        row = next((s for s in rows if s["sentenceSeq"] == sentence), {})
        if row.get("status") == "COMPLETED" and row.get("audioUrl"):
            break
        if row.get("status") == "FAILED" or time.monotonic() > until:
            logger.warning("PERSO TTS sentence %s: %s code=%s", sentence, "FAILED" if row.get("status") == "FAILED" else "no answer in %ds" % WAIT_SECONDS,
                           row.get("failureCode") or "-")
            raise RuntimeError(t("Could not make the voice.") + (" (%s)" % row["failureCode"] if row.get("failureCode") else ""))
        if cancel_check():   # what Perso already makes is made and paid for; the job stops waiting for it
            raise JobCancelled("Making the voice was stopped.")
        time.sleep(1)
    url = row["audioUrl"]
    # Storage links never see the key (app/perso_client.py download_media).
    r = httpx.get(url if url.startswith("http") else MEDIA_HOST + url, timeout=300,
                  headers={"User-Agent": USER_AGENT, "X-Perso-Client-Host": CLIENT_HOST})
    _raise_for_status(r)
    return r.content, (project, sentence)
