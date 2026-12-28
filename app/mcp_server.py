# -*- coding: utf-8 -*-
"""A small program that hands PersoDub's script tools to a terminal AI over MCP.

Not a web server. It talks over stdin/stdout only, on this machine, and dies with
whatever started it. Nothing leaves the machine.

Run it with:
    PERSODUB_API=http://127.0.0.1:8000 python -m app.mcp_server

What is not here cannot be reached. Deleting files is deliberately absent, and
settings change only through set_default and set_perso_workspace. Starting a dub (queue_dub) exists since 2026-09-01, behind
the same confirm gate as every other spending tool: nothing starts until the
user has been asked and agreed.
"""
import contextlib
import filecmp
import hashlib
import json
import logging
import math
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime
from typing import Dict, List, Optional, Union

import anyio.to_thread
import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from app import i18n, languages, media, models, runtime
from app.agents.claude import OUTSIDE_RULES
from app.dub_script import DUB_NAME, edit_line, export_srt, load_lines
from app.engines_status import _LOCAL_ENGINES, TRANSLATORS
from app.jobs import JobKind, JobStatus, kind_of
from app.perso_client import TTS_MODEL_RATES, credit_amount, model_label
from app.perso_edit import LOCAL_VOICE
from app.setup import STAGES, checked_choice
from app.stages import progress_of
from app.subtitle_ass import PRESETS

API = os.environ.get("PERSODUB_API", "http://127.0.0.1:8000")

# Started by a user's own Claude rather than by the app: nobody hands it
# the address, so it reads it from the kit's runtime.json (see _api).
OUTSIDE = os.environ.get("PERSODUB_OUTSIDE") == "1"

# Claude's environment as it came, before the PATH change below: what an app this
# program opens on Windows is given, less this program's own values (_open_app).
_ENV_AS_GIVEN = dict(os.environ)

# The shell puts the kit's bin folder (ffmpeg, ffprobe) on the backend's PATH only;
# Claude starts this program with its own, so do here what applyBinDir does there.
if OUTSIDE and os.environ.get("PERSODUB_BIN_DIR"):
    _path_key = next((k for k in os.environ if k.lower() == "path"), "PATH") if os.name == "nt" else "PATH"
    os.environ[_path_key] = os.environ["PERSODUB_BIN_DIR"] + os.pathsep + os.environ.get(_path_key, "")


def _api() -> str:
    """The app's address, read on every call: the app can be closed and opened
    again between two calls, and its port may differ. Outside there is no
    default address (port 8000 is some other local program's): none to read
    means the app is not up, and nothing is sent until _open_app has it up."""
    if not OUTSIDE:
        return API
    url = runtime.url("backend") or _open_app()
    if not url:
        raise _offline()
    return url


# Outside, a closed app is opened by the tool server (owner, 2026-12-06: after the
# one Connect the user never presses anything in the window). It waits this long
# for the backend, asking this often, and does not start it again within APP_RESTART.
APP_WAIT = 40
APP_POLL = 0.5
APP_RESTART = 60
# The shell marks runtime.json just before it quits to install an update (desktop/src/updateFlow.js):
# opening the app then would race the installer. An older mark is an update that failed.
APP_UPDATING = 600
# This program's own, or the exe would run as plain Node (ELECTRON_RUN_AS_NODE); the app
# hands its environment on to its backend and its own assistant's tool server.
_NOT_FOR_THE_APP = {"PERSODUB_OUTSIDE", "PERSODUB_APP_PATH", "PYTHONPATH", "PERSODUB_KIT_DIR", "PERSODUB_BIN_DIR",
                    "ELECTRON_RUN_AS_NODE"}
_app_started = None   # time.monotonic() of the last start
_app_lock = threading.Lock()   # sync tools run on threads, and Claude calls tools in parallel


def _open_app() -> str:
    """Outside, open the installed app (PERSODUB_APP_PATH, which the shell hands
    the backend and Connect writes into Claude's settings) and wait for its
    backend. The address that answered, or "" when there is nothing to open."""
    global _app_started
    path = os.environ.get("PERSODUB_APP_PATH", "")
    if not (OUTSIDE and path and os.path.exists(path)):
        return ""
    updating_at = runtime.updating_at()
    if updating_at and time.time() - updating_at / 1000 < APP_UPDATING:
        raise Refusal("PersoDub is updating itself. Try again in a few minutes.")
    with _app_lock:
        if _app_started is None or time.monotonic() - _app_started > APP_RESTART:
            _app_started = time.monotonic()
            quiet = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
            try:
                if sys.platform == "darwin":
                    # The .app bundle, not its binary: a binary started directly cannot hand over to the updater.
                    # By full path: the kit's bin folder comes first on this program's PATH.
                    subprocess.Popen(["/usr/bin/open", "-a", path.split("/Contents/MacOS/")[0]], **quiet)
                else:
                    # cwd: Claude's working folder (the user's project) would stay locked while the app runs.
                    env = {k: v for k, v in _ENV_AS_GIVEN.items()
                           if k.upper() not in _NOT_FOR_THE_APP and k.upper() != "CLAUDECODE"
                           and not k.upper().startswith("CLAUDE_CODE_")}
                    subprocess.Popen([path], creationflags=0x00000008,   # DETACHED_PROCESS (named on Windows only)
                                     env=env, cwd=os.path.dirname(path), **quiet)
            except OSError:
                _app_started = None   # nothing started: the next call tries again rather than waiting on nothing
                return ""
    deadline = time.monotonic() + APP_WAIT
    while True:
        url = runtime.url("backend")
        # runtime.json keeps the last launch's address after a quit, and the next launch
        # mostly reuses the port: only an answer says the app is up.
        with contextlib.suppress(httpx.HTTPError):
            if url and httpx.get(url + "/health", timeout=APP_POLL).status_code == 200:
                return url
        if time.monotonic() >= deadline:
            raise Refusal("PersoDub is starting but is not ready yet. Try again in a moment.")
        time.sleep(APP_POLL)


# How long download_video waits for a link, and how often it asks. Ten minutes
# covers a long video on a slow line; past that the tool answers rather than
# holding the conversation open, and the download carries on without it.
DOWNLOAD_WAIT = 600
DOWNLOAD_POLL = 5


def _offline() -> ValueError:
    """The app itself is not answering. Every tool here talks to the local app
    over HTTP, so a refused connection means PersoDub is closed -- say so,
    instead of handing the assistant a raw connection error to guess at."""
    # A user's own Claude repeats the name: outside it is the one on the user's screen.
    return Refusal("PersoDub is not running. Ask the user to open it." if OUTSIDE else "PersoDub is not running")


# What a client calls itself at its handshake, as one word the app can keep, compared with only a-z and 0-9 kept.
# Measured: Claude Code announces claude-code; the Claude desktop app announces local-agent-mode-<the name this
# server is registered under>. Guessed, not measured: claude-ai, claude-desktop, Claude Desktop, Claude.
# Measured on a Mac with Claude desktop 0.3.335: a terminal Claude Code starts this server with CLAUDE_CODE_ENTRYPOINT=cli;
# the desktop chat sets no CLAUDE_CODE_ENTRYPOINT; the desktop Code tab runs the app's own Claude Code copy, which sets
# CLAUDE_CODE_ENTRYPOINT=claude-desktop, so that value alone marks the Code tab whatever name it announces.
CLIENT_WORDS = {"claudecode": "claude_code", "claudeai": "claude_desktop", "claudedesktop": "claude_desktop",
                "claude": "claude_desktop"}


def client_word(name) -> str:
    if os.environ.get("CLAUDE_CODE_ENTRYPOINT") == "claude-desktop":
        return "claude_desktop_code"
    name = name.lower() if isinstance(name, str) else ""
    if name.startswith("local-agent-mode"):
        return "claude_desktop"
    return CLIENT_WORDS.get(re.sub(r"[^a-z0-9]", "", name), "other")


# Nothing in this module sets logging up: MCPServer's constructor does (logging.basicConfig to standard error),
# so this line lands on standard error, which an MCP stdio server must keep standard output clear of.
log = logging.getLogger(__name__)
_client_said = False   # the caller's name is said once per process


# One Claude starts this program, so one word serves every call it makes; learned in _NotingServer.call_tool.
_client = "other"


def _outside_header(kw: dict) -> dict:
    """The app's log says a call came from a user's own Claude (app/main.py), and which one."""
    if not OUTSIDE:
        return kw
    return {**kw, "headers": {**(kw.get("headers") or {}), "X-PersoDub-Outside": "1", "X-PersoDub-Client": _client}}


def _api_get(path: str, **kw):
    """GET one of the local app's routes. path starts with "/".

    Every httpx call in this file goes through here or _api_post, so the
    closed-app answer is the same wherever the assistant happens to knock
    (before 2026-09-06 only the three setup tools said it, and the other
    thirteen leaked a raw ConnectError). The url stays positional and the rest
    of the arguments pass through untouched -- the tests' fakes read it that
    way, and httpx is reached through the module attribute so monkeypatching
    mcp_server.httpx.get still bites.
    """
    try:
        return httpx.get(_api() + path, **_outside_header(kw))
    except httpx.ConnectError as e:
        url = _open_app()   # last launch's address, the app closed since
        if not url:
            raise _offline() from e
    try:   # a refused connection sent nothing, so asking again cannot do the work twice
        return httpx.get(url + path, **_outside_header(kw))
    except httpx.ConnectError as e:
        raise _offline() from e


# Outside, a sentence of a Perso edit route that sends the user to a button says
# which tool to call instead (the screens read the routes' own words, so those
# stay). "what the route says": "what the tool says outside". The route gives the
# tool its sentence alone, in the app's language, so it is matched in each language.
OUTSIDE_SENTENCES = {
    "Perso redid this job and the result was never fetched. Press All at once to fetch it. It is not paid for again.":
        "Perso redid this job and the result was never fetched. Call proofread_dub: fetching it is free.",
    "Perso is still making this line's voice. Press the button again in a minute: it is not paid for twice.":
        "Perso is still making this line's voice. Call the same tool again in a minute: it is not paid for twice.",
    "Perso could not finish this job. Press it again in a moment.":
        "Perso could not finish this job. Call the same tool again in a minute.",
    "Perso could not make the change. Press it again in a moment.":
        "Perso could not make the change. Call the same tool again in a minute.",
    "Perso did not answer in time. The change may still have been made: wait a minute, then press again.":
        "Perso did not answer in time. The change may still have been made. Call the same tool again in a minute.",
    "A company network or security program blocked the connection. Connect to another Wi-Fi or a hotspot, then press it again.":
        "A company network or security program blocked the connection. Connect to another Wi-Fi or a hotspot, then call the same tool again.",
    "This project changed on Perso since it was fetched. Use All at once, or make it editable again.":
        "This project changed on Perso since it was fetched. Call proofread_dub to remake it (paid: it asks the user first). "
        "Fetching it again for free is only in the PersoDub window: Make it editable again.",
    "This dubbing's Perso voice cannot remake one line at a time. Use All at once to remake every line.":
        "This dubbing's Perso voice cannot remake one line at a time. Call proofread_dub to remake every line.",
    "ChatGPT translation needs a ChatGPT sign-in. Open Settings and press Sign in with ChatGPT first.":
        "ChatGPT translation needs a ChatGPT sign-in. Call sign_in_chatgpt, or use another translator.",
    "Sign in to ChatGPT first.":
        "Sign in to ChatGPT first. Call sign_in_chatgpt, or use another translator.",
    # A stopped job's own error (app/pipeline.py _NOTICE_ERRORS), which get_job_status hands over as it was written.
    "ChatGPT is not signed in. Sign in with ChatGPT in Settings, then Resume. Or continue with another translator.":
        "ChatGPT is not signed in. Call sign_in_chatgpt, then resume_dub. Or call resume_dub with another translator.",
    "ChatGPT usage limit reached for now. Wait for it to reset, then Resume. Or continue with another translator.":
        "ChatGPT usage limit reached for now. Wait for it to reset, then call resume_dub. Or call resume_dub with another translator.",
    "The voice engine stopped responding. Press Resume.":
        "The voice engine stopped responding. Call resume_dub.",
    "Select a Perso workspace in Settings.":
        "Select a Perso workspace. Call list_perso_workspaces and ask the user which one.",
    "Pick a Perso workspace in Settings to see this project's script.":
        "Pick a Perso workspace to see this project's script. Call list_perso_workspaces and ask the user which one.",
    # The models route (app/models.py request_download) and the voice engine's words (app/engines_status.py
    # _engine_words): a pack, or a pack's process that is not up, is download_model's to fix from outside.
    "Local translation models (Hunyuan, Gemma 3) need a program called Ollama to run. Download it in Settings > Models.":
        "Local translation models (Hunyuan, Gemma 3) need a program called Ollama to run. "
        "Call download_model(\"ollama-runtime\") first.",
    "The voice engine is not running. Quit and reopen {app}.":
        "The voice engine is not running. Call download_model(\"engine\") to start it again.",
    "The voice engine is not running because it could not start, so this computer cannot dub. "
    "Quit and reopen {app}, or use the All-in-one dubbing model.":
        "The voice engine is not running because it could not start, so this computer cannot dub. "
        "Call download_model(\"engine\") to start it again, or use dub_mode=\"perso\" (credits).",
    "The voice engine is not running: this computer ran out of memory. Close other programs, then press "
    "Start dubbing and it will start again. Dubbing with the All-in-one dubbing model uses almost no memory.":
        "The voice engine is not running: this computer ran out of memory. Ask the user to close other programs, "
        "then call download_model(\"engine\") to start it again. dub_mode=\"perso\" (credits) uses almost no memory.",
}


def _outside_words(text):
    """`text` in the tool's words when it is one of OUTSIDE_SENTENCES (what Perso
    said after it, on the lines below, is kept), else as it came."""
    if OUTSIDE and isinstance(text, str):
        for said, say in OUTSIDE_SENTENCES.items():
            for code in i18n.LANGUAGES:
                ours = i18n.english(i18n._table(code).get(said, said))   # {app} filled, as the route said it
                if text.startswith(ours):
                    return say + text[len(ours):]
    return text


class Refusal(ToolError, ValueError):
    """A tool saying no, with the reason attached.

    mcp >= 2.2 hands the agent "Error executing tool X" and nothing more for
    any exception that is not a ToolError. The kit shipped 2.2.0 while the
    dev venv still had 2.0.0, and eleven refused dubs in the 0.6.2 full test
    reached the agent as an error with no reason (2026-09-16). Still a
    ValueError, so nothing that caught one before changes.

    Every relayed route sentence passes through here, so the ones that send the
    user to a button are reworded in one place (OUTSIDE_SENTENCES).
    """

    def __init__(self, message="", *args):
        super().__init__(_outside_words(message), *args)


def _api_post(path: str, **kw):
    """POST one of the local app's routes. See _api_get."""
    try:
        return _note_mine(httpx.post(_api() + path, **_outside_header(kw)))
    except httpx.ConnectError as e:
        url = _open_app()
        if not url:
            raise _offline() from e
    try:
        return _note_mine(httpx.post(url + path, **_outside_header(kw)))
    except httpx.ConnectError as e:
        raise _offline() from e


# The jobs this conversation's own calls started or changed: every route that does answers with the job's id.
# They are what "that earlier one" can mean (cancel_dub). Inside the app this process lives one reply, so the
# ids are kept beside the asks, in a file New chat clears (app/api/agent.py).
_mine = set()


def _jobs_file() -> str:
    return os.path.join(os.path.dirname(_ASK_FILE), ".persodub-jobs")


def _note_mine(r):
    with contextlib.suppress(Exception):   # a note never fails a call
        jid = r.json().get("job_id") if r.status_code == 200 else None
        if isinstance(jid, str) and jid and jid not in _mine:
            _mine.add(jid)
            if not OUTSIDE:   # outside, one process serves the whole conversation
                with open(_jobs_file(), "a", encoding="utf-8") as f:
                    f.write(jid + "\n")
    return r


def _is_mine(job_id: str) -> bool:
    if job_id in _mine:
        return True
    with contextlib.suppress(OSError), open(_jobs_file(), encoding="utf-8") as f:
        return job_id in f.read().split()
    return False


# Tools whose call names one choice from a list the app itself checks it against: the argument, and the list.
# Anything else (a path, a job id, a line's words) never reaches the note.
_CHOICE_ARG = {"queue_dub": ("dub_mode", STAGES["dub_mode"][1]), "extract_subtitles": ("engine", ("local", "perso")),
               "retranslate_lines": ("translator", STAGES["translator"][1]), "resume_dub": ("translator", STAGES["translator"][1]),
               "burn_subtitles": ("preset", PRESETS)}
_WHAT_WORD = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,31}$")   # the shell's word shape (desktop/src/events.js PROP_WORD)


def _what(tool: str, arguments) -> Optional[str]:
    """One short word for which fixed choice a call named, or None. Built only from a value found in its list."""
    args = arguments if isinstance(arguments, dict) else {}
    word = None
    with contextlib.suppress(Exception):   # a note never fails a call
        if tool == "download_model":
            mid = args.get("model_id")
            if any(m["id"] == mid and m.get("role") != "always" for m in models.load_catalog()):
                word = mid + (".cancel" if args.get("cancel") is True else "")
        elif tool == "set_default":
            word = "%s.%s" % (args["stage"], checked_choice(args["stage"], args["choice"]))
        elif tool == "remake_voices":
            word = "all" if args.get("every_line") is True else "stale"
        elif tool in _CHOICE_ARG:
            key, choices = _CHOICE_ARG[tool]
            if args.get(key) in choices:
                word = args[key]
    word = word.lower() if isinstance(word, str) else ""
    return word if _WHAT_WORD.match(word) else None


def _note_used(tool: str, ok: bool, what: Optional[str] = None) -> None:
    """Tell the app a tool was called (its name, the client word and which fixed choice it named, never what it was
    given; best effort, like _note_did: never opens a closed app, never waits past 2 s, never fails the call)."""
    url = OUTSIDE and runtime.url("backend")
    if url:
        body = {"tool": tool, "client": _client, "ok": ok, **({"what": what} if what else {})}
        with contextlib.suppress(Exception):
            httpx.post(url + "/api/outside/used", **_outside_header({"json": body, "timeout": 2.0}))


class _NotingServer(MCPServer):
    """Every tool call passes through here, so the tools themselves know nothing of it."""

    async def call_tool(self, name, arguments, context=None):
        if not OUTSIDE:
            return await super().call_tool(name, arguments, context)
        global _client, _client_said
        with contextlib.suppress(Exception):   # no handshake name to read: keep the word as it was
            caller = context.session.client_params.client_info.name
            _client = client_word(caller)
            if not _client_said:
                _client_said = True
                shown = re.sub(r"[^ -~]", "?", (caller or "(none)")[:40])
                log.info("client name: %s", shown)
                if _client == "other":
                    log.warning("client name not known: %s", shown)
        what = _what(name, arguments)
        try:
            result = await super().call_tool(name, arguments, context)
        except (Exception, anyio.get_cancelled_exc_class()):   # Esc in Claude or its timeout is a failed call too; the cancel goes on
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(_note_used, name, False, what)
            raise
        await anyio.to_thread.run_sync(_note_used, name, True, what)
        return result


mcp = _NotingServer(
    name="persodub",
    instructions=OUTSIDE_RULES if OUTSIDE else (
        "Tools for reading and rewriting a PersoDub dubbing script. In PersoDub a "
        "script is not on-screen subtitles -- it is what a voice actor reads, so "
        "changing the words changes the audio. Every line has a fixed slot of time, "
        "and a line too long to be spoken inside it has fits=false."
    ),
)


def _job(job_id: str) -> dict:
    """Ask the app server about a job."""
    r = _api_get("/api/dub/jobs/%s" % job_id, timeout=10.0)
    if r.status_code == 404:
        raise Refusal("no such job: %s" % job_id)
    r.raise_for_status()
    return r.json()


def _work_dir(job: dict) -> str:
    """A job's workspace folder.

    The folder name and the job id are two unrelated strings (app/api/_launch.py's
    job_dir names the folder after the title; JobStore.create makes the id),
    so the folder cannot be derived from the id -- it is read back out of the
    result path, the same way app/api/_shared.py's work_dir_of does it.
    """
    out = (job.get("result") or {}).get("out_path")
    if not out:
        raise Refusal("this job has no result yet (status: %s)" % job.get("status"))
    return os.path.dirname(out)


def _lang(job: dict) -> str:
    """The dub's target language, stamped onto the job record by app/api/dub.py
    (the language_code field it passes to launch_job)."""
    return job.get("language_code") or "en"


# What the routes that reach Perso answer with when they refuse
# (app/api/script.py _perso_says), each with its reason in `detail`.
PERSO_REFUSALS = (402, 404, 409, 422, 500, 502, 503, 504, 507)


def _perso_edit(job_id: str, job: dict) -> Optional[dict]:
    """How this job's voices are to be remade: None for "on this computer",
    else what Perso says about the project (app/perso_edit.py live_state).

    On this computer means a job Perso never dubbed, or one a voice was
    already made in here -- the rule at the top of app/perso_edit.py. Any
    other reason Perso editing is off is a reason to stop, not to fall back:
    a local voice on a Perso dub is the one thing the user must choose.
    """
    if job.get("dub_mode") != "perso":
        return None
    r = _api_get("/api/dub/jobs/%s/perso/edit" % job_id, timeout=60.0)
    if r.status_code in PERSO_REFUSALS:
        raise Refusal(r.json().get("detail", "cannot ask Perso about this job"))
    r.raise_for_status()
    edit = r.json()
    if edit.get("reason") == LOCAL_VOICE:
        return None
    if not edit.get("available"):
        raise Refusal(edit.get("reason") or "this job cannot be edited through Perso")
    return edit


# The tools that put a question to the user in this reply, with the plan each
# put. The CLI starts this server afresh for every message (app/api/agent.py),
# so a name here means the user has not answered yet, and a confirm=true now
# would be the agent saying yes for them: Claude asked "Proceed?" and started
# the dubbing in the same reply (night test 2026-10-01).
#
# One exception, kept on disk because it spans two of these processes: the
# agent put the plan in one reply, the user said yes, and in the next reply it
# put the same plan once more before confirming. That ask is the user's own
# question read back, not a new one, so the confirm goes through (Windows F41,
# 2026-10-07: every consent had to be given twice).
#
# "Earlier" means the reply just before, no older: a plan the user turned down
# stayed on file and a later confirm, even in a new conversation, went through
# on it (paid test P-6, 2026-11-29). The app numbers each reply in
# .persodub-reply before the CLI starts (app/api/agent.py) and clears the asks
# on New chat; every ask carries the number of the reply that put it.
_asked = {}
_ASK_FILE = os.path.join(os.getcwd(), ".persodub-asked.json")


def _reply_number() -> int:
    try:
        with open(os.path.join(os.getcwd(), ".persodub-reply"), encoding="utf-8") as f:
            return int(f.read().strip())
    except Exception:
        return 0


_REPLY = _reply_number()   # the reply this process serves: the CLI starts it afresh for each


def _asks_on_file() -> dict:
    try:
        with open(_ASK_FILE, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _write_asks(asks: dict) -> None:
    try:
        with open(_ASK_FILE, "w", encoding="utf-8") as f:
            json.dump(asks, f, ensure_ascii=False)
    except Exception:
        pass   # a folder that cannot be written only costs the exception above


def _ask_entries(value) -> list:
    """A tool's asks on file, one {"plan", "reply"} each (a single dict before
    2026-10-12, "pid" in place of "reply" before 2026-11-29: never a yes now)."""
    if isinstance(value, dict):
        return [value]
    return [e for e in value if isinstance(e, dict)] if isinstance(value, list) else []


# Outside the app there are no numbered replies: work that spends credits is
# approved by a press in the app's window (app/api/outside.py), which the tool
# server asks about. One call waits under a minute for the press, or the
# user's Claude may cut the call off.
OUTSIDE_WAIT = 45
OUTSIDE_POLL = 2
CHATGPT_ASKS = 4   # a cold check can take eight seconds (sign_in_chatgpt)
OUTSIDE_NOTE = (" The user answers this in the PersoDub window, not in this chat: "
                "tell them to press \"%s\" there, then call again with confirm=true.")
# Said instead when the user allowed approval in the chat (Settings): the ledger decides, this
# only repeats it. A yes within seconds of the question is not taken (app/api/outside.py CHAT_GAP).
OUTSIDE_CHAT_NOTE = (" The user answers this here in the chat and nothing is shown in the PersoDub window: "
                     "put the plan and its exact cost to them, end your reply, and call again with confirm=true "
                     "only after their next message says yes.")


# Free work has no card in the window, so the user's Claude is the only one who can put it to the
# user, and Claude desktop reads no server instructions: this note is where it is said (now only for
# the workspace choice and the Perso remakes).
OUTSIDE_FREE_NOTE = (" This is free and needs no approval in the PersoDub window: "
                     "put the plan to the user, end your reply, and call again with confirm=true "
                     "only after their next message says yes.")
# A confirm this soon after the plan was put is the same reply saying yes for the user (found in the
# real test, 2026-12-05); this server lives across replies outside, so it can tell.
OUTSIDE_FREE_GAP = 5
OUTSIDE_ASK_TTL = 600.0   # how long a workspace question stays good: the ledger's ASK_TTL (app/api/outside.py), pinned by a test
FREE_STARTED = ("Started at once because it is free. Tell the user what is running: "
                "the file, the language and the engines named here.")
NOT_ANSWERED_YET = ("The user has not answered yet. Put the plan to them and end "
                    "your reply. Call with confirm=true only after they say yes.")
_outside_put = {}       # (tool, plan) of a free question put to the user outside (the workspace) -> when
_buttons = {}           # (tool, plan) -> the card's button word the ledger named, for the time-out sentence
_clock = time.monotonic


def _ask(tool: str, answer: dict, plan: str, card: Optional[dict] = None) -> dict:
    """Put a plan to the user. `plan` names what the call would do (file,
    language, engines), not the sentence shown: the sentence carries the
    balance, which moves between two replies.

    Outside the app, `card` (name, language, credits, balance) is what the
    window shows beside its Approve button; a question without one is free and is
    put to nobody there (outside, only the workspace choice and the Perso remakes).

    Every plan put in one reply stays on file, so "Shall I start all three?"
    can be confirmed three times in the next: only the last was kept, and a
    batch that spends credits started one video per answer (final review,
    2026-10-12). The first question of a reply replaces the reply before's."""
    if OUTSIDE:
        if card is None:
            _outside_put[(tool, plan)] = _clock()
            return {**answer, "message": answer["message"] + OUTSIDE_FREE_NOTE}
        r = _api_post("/api/outside/asks", json={"tool": tool, "plan": plan, **card}, timeout=10.0)
        if r.status_code == 422:
            raise Refusal("This cannot be put to the user in the PersoDub window: "
                          "the file or job name is too long.")
        r.raise_for_status()
        chat = r.json().get("chat") is True
        button = _buttons[(tool, plan)] = r.json().get("button") or "Approve"   # an older app names none
        return {**answer, "message": answer["message"] + (OUTSIDE_CHAT_NOTE if chat else OUTSIDE_NOTE % button)}
    first = tool not in _asked
    _asked[tool] = plan
    asks = _asks_on_file()
    entries = _ask_entries(asks.get(tool))
    if first:
        # The same plan put in the reply before stays on file as that earlier ask.
        entries = [e for e in entries if e.get("reply") == _REPLY
                   or (e.get("reply") == _REPLY - 1 and e.get("plan") == plan)]
    if not any(e.get("plan") == plan and e.get("reply") == _REPLY for e in entries):
        entries.append({"plan": plan, "reply": _REPLY})
    asks[tool] = entries
    _write_asks(asks)
    return answer


def _answered(tool: str, plan: str, paid: bool = False) -> None:
    """confirm=true has arrived. It goes through when the user has had the
    plan since the reply before (its ask is on file with that reply's number), or,
    for work that costs nothing, when the user's own message said to go and
    nothing was asked in this reply. Work that spends credits is never started
    on that word alone: the plan with its cost goes to the user first (the
    agent started a dub whose transcription ran on Perso without a quote,
    Mac F10, 2026-10-08).

    Outside the app only a press in the app's window counts (or, when the user
    allowed it in Settings, a yes the ledger takes from the chat), and only for
    work that spends credits: a free question (the workspace, a Perso remake) needs no window,
    only the user's word in a later message, which the gap since the plan was put stands in for."""
    if OUTSIDE:
        if paid:
            _outside_take(tool, plan)
        elif (tool, plan) in _outside_put:
            if _clock() - _outside_put[(tool, plan)] < OUTSIDE_FREE_GAP:
                raise Refusal(NOT_ANSWERED_YET)
            _outside_put.pop((tool, plan), None)    # two confirms at once may both get here
        return
    same = any(e.get("reply") == _REPLY - 1 and e.get("plan") in ("*", plan)
               for e in _ask_entries(_asks_on_file().get(tool)))
    if tool in _asked:
        if same:
            _forget_ask(tool, plan)
            return
        raise Refusal(NOT_ANSWERED_YET)
    if same:
        _forget_ask(tool, plan)
        return
    if paid:
        raise Refusal("This spends credits, so it is not started on the user's word alone: "
                      "call without confirm first, put the plan with its cost to the user, "
                      "end your reply, and call with confirm=true after they say yes.")


def _outside_withdraw(tool: str, video_plan: str) -> None:
    """Free work on this video has started, so a paid question still waiting about it is moot
    (the user chose the free way in the chat, found in the real test 2026-12-05). Best effort:
    a card left open is a nuisance, a failed dub is not."""
    if not OUTSIDE:
        return
    with contextlib.suppress(Exception):
        _api_post("/api/outside/asks/withdraw", json={"tool": tool, "plan": video_plan}, timeout=10.0)


def _outside_take(tool: str, plan: str) -> Optional[str]:
    """Wait for the press of Approve on exactly this tool and plan, and let it
    through only on the ledger's "approved": it hands out a yes and a no once each.
    "started" is handed back, not raised: the window's own button started that download."""
    download = tool == "download_model"      # its refusals speak of a download, the paid tools' of credits
    deadline = time.monotonic() + OUTSIDE_WAIT
    while True:
        r = _api_post("/api/outside/asks/take", json={"tool": tool, "plan": plan}, timeout=10.0)
        r.raise_for_status()
        state = r.json().get("state")
        if state == "approved":
            return None
        if state == "started":   # a download the window's own button already started
            return state
        if state == "early":
            raise Refusal("The user has not answered yet. Put %s to them, end your "
                          "reply, and call with confirm=true only after their next message says yes."
                          % ("its size" if download else "the plan with its cost"))
        if state == "declined":
            raise Refusal("The user declined this in the PersoDub window. "
                          "Do not ask again unless they bring it up.")
        if state != "waiting":
            raise Refusal("%s and nothing has been put to the user: "
                          "call without confirm first." % ("This download" if download else "This spends credits"))
        if time.monotonic() >= deadline:
            raise Refusal("Not approved yet. Ask the user to press \"%s\" in the "
                          "PersoDub window, then call again with confirm=true."
                          % _buttons.get((tool, plan), "Download" if download else "Approve"))
        time.sleep(OUTSIDE_POLL)


def _forget_ask(tool: str, plan: str) -> None:
    """A yes is used once: the plan it answered, or the "*" that stood for it."""
    asks = _asks_on_file()
    entries = _ask_entries(asks.get(tool))
    kept = [e for e in entries if e.get("plan") != plan]
    if len(kept) == len(entries):
        kept = [e for e in entries if e.get("plan") != "*"]
    if kept:
        asks[tool] = kept
    else:
        asks.pop(tool, None)
    _write_asks(asks)


def _perso_post(path: str, refusal: str, changed_only: bool = False, **kw) -> dict:
    body = {"confirm": True, "changed_only": True} if changed_only else {"confirm": True}
    r = _api_post(path, json=body, **kw)
    if r.status_code in PERSO_REFUSALS:
        raise Refusal(r.json().get("detail", refusal))
    r.raise_for_status()
    return r.json()


def _balance_text(space=None) -> str:
    """ " (balance: N)" for a paid question that has no estimate of its own to read it from: the credits of
    the workspace that would pay, a job's own or else the one saved in Settings. "" when Perso does not
    say, as the estimate's balance is left out: Claude could tell the user no balance (checklist J64)."""
    with contextlib.suppress(Exception):
        spaces = _perso_spaces()
        if space is None:
            space = _api_get("/api/settings", timeout=10.0).json().get("perso_space_seq")
        credits = next(s.get("credits") for s in spaces
                       if str(s["seq"]) == str(space or "") or (not space and len(spaces) == 1))
        if credits is not None:
            return " (balance: %s)" % credits
    return ""


NIGHTINGALE_LINES = ("This dubbing's Perso voice cannot remake one line at a time. "
                     "proofread_dub (All at once on screen) remakes every line.")


@mcp.tool()
def get_script(job_id: str) -> List[dict]:
    """Return the dubbing script line by line.

    Each line carries: line (its number), start/end (seconds), slot (the time this
    line has to be spoken in), source (the original-language line), source_line (that
    line's number: lines sharing one are a sentence the dub split), text (the current
    translation), estimated (how long the translation takes to say), fits (true
    when the line can be spoken inside its slot -- judged by the voice made for
    it once there is one, else by the estimate), over (how many seconds the
    line runs past its slot, 0 when it does not: the screen's "+0.9s"; quote
    this rather than working it out from estimated), short (how many seconds the line
    falls short of its slot, 0 under half a second: the screen's "-1.9s"), speaker (who says it: 1, 2, ... in
    the order the voices first speak, as the screen's Speaker 1 -- say it in the
    user's language, 화자 1 in Korean -- or null when this job recorded no speakers), audio_sec (how long the voice made for it actually
    runs, or null when that file is gone), voice_stale (true when the line's
    words changed and its voice has not been made from them yet -- so it
    still sounds like the old ones until remake_line_voice runs), and
    untranslated (true when the translator could not translate this line: it
    has no words and is silent in the dub; write it from source with
    edit_script_line, then remake_line_voice). On a Perso dub a line can also
    carry reworded: the words the user wrote, which Perso replaced with its
    own (text) when it made the voice.

    Asked to show the script, show every line as the screen's table does: its
    number, its time (start-end), the source words and the translation. Never
    leave the time out.
    """
    job = _job(job_id)
    if job.get("dub_mode") == "perso":
        # A Perso dub's lines live on Perso's side; the app's own script
        # endpoint mirrors them (read-only for now -- see change_speaker).
        r = _api_get("/api/dub/jobs/%s/script" % job_id, timeout=60.0)
        if r.status_code in (404, 503):
            raise Refusal(r.json().get("detail", "no script for this job"))
        r.raise_for_status()
        body = r.json()
        return _number_speakers(_as_cut(body["lines"], body.get("clipped")))
    return _script_lines(job)


def _number_speakers(lines: List[dict]) -> List[dict]:
    """Each line's speaker as the screen numbers it (ui/src/speakers.mjs
    numberSpeakers): 1, 2, ... in the order the voices first speak. The agent
    said "speaker 0" for the screen's Speaker 1 (checklist F-6, 2026-11-29).
    No tool takes a speaker back (change_speaker names the line)."""
    seen = {}
    for ln in lines:
        if ln.get("speaker") not in (None, ""):
            ln["speaker"] = seen.setdefault(ln["speaker"], len(seen) + 1)
    return lines


# A cut under this is no cut (ui/src/scriptTable.mjs MISFIT).
MIN_CUT = 0.5


def _as_cut(lines: List[dict], clipped) -> List[dict]:
    """Each line the last assembly cut short, judged as the screen judges it
    (ui/src/scriptTable.mjs lineVerdict): over by the seconds that were cut,
    not by how far its voice runs past its slot -- the voice may spill into
    the silence after it. The agent said 3.01 where the screen said +1.6
    (checklist F9, 2026-11-29)."""
    cuts = {c.get("line"): c.get("cut_s") or 0 for c in clipped or ()}
    for ln in lines:
        if cuts.get(ln["line"], 0) >= MIN_CUT:
            ln["over"] = round(cuts[ln["line"]], 2)
            ln["fits"] = False
    return lines


NO_SCRIPT_YET = "this job has no script yet. Finish dubbing first, then edit its lines"


def _script_lines(job: dict) -> List[dict]:
    """load_lines, with the cuts of the last assembly (clipped_lines.json,
    what the script endpoint hands the screen) applied."""
    work = _work_dir(job)
    try:
        with open(os.path.join(work, "clipped_lines.json"), encoding="utf-8") as f:
            clipped = json.load(f).get("clipped")
    except (OSError, ValueError):
        clipped = None
    try:
        lines = load_lines(work, _lang(job))
    except FileNotFoundError:
        raise Refusal(NO_SCRIPT_YET)   # its own words carry the job's whole folder path
    return _number_speakers(_as_cut(lines, clipped))


def _note_did(tool: str) -> None:
    """Tell the app's log what a tool just changed on its own (best effort: the tool's answer never depends on it).
    Not through _api_post: a closed app would be opened and waited for, and a note must neither open it nor wait past its own timeout."""
    url = OUTSIDE and runtime.url("backend")
    if url:
        with contextlib.suppress(httpx.HTTPError):
            httpx.post(url + "/api/outside/did", **_outside_header({"json": {"tool": tool}, "timeout": 3.0}))


def _note_line_edit(job_id: str, line: int) -> None:
    """The job's own file says an assistant rewrote this line, as it does for one rewritten on screen
    ("SCRIPT EDIT line n", never its words; checklist G46). Best effort and not through _api_post, as _note_did."""
    url = runtime.url("backend") if OUTSIDE else API
    if url:
        with contextlib.suppress(httpx.HTTPError):
            httpx.post(url + "/api/dub/jobs/%s/script/%d/noted" % (job_id, line), **_outside_header({"timeout": 3.0}))


@mcp.tool()
def edit_script_line(job_id: str, line: int, text: str) -> dict:
    """Replace one line's words. Timing is left alone.

    What the dub actually read (translated.srt) is never touched -- edits are kept
    separately. Returns the edited line, so its fits tells you at once whether the
    new wording is short enough.
    """
    job = _job(job_id)
    work_dir = _work_dir(job)
    if job.get("dub_mode") == "perso" and not os.path.exists(os.path.join(work_dir, DUB_NAME)):
        # A Perso dub nobody has opened for editing yet: its parts are
        # fetched first (downloads only, no credits).
        r = _api_post("/api/dub/jobs/%s/perso/materialize" % job_id, timeout=600.0)
        if r.status_code in PERSO_REFUSALS:
            raise Refusal(r.json().get("detail", "could not fetch this dubbing from Perso"))
        r.raise_for_status()
    try:
        edit_line(work_dir, line, text, _lang(job))
        _note_did("edit_script_line")
        _note_line_edit(job_id, line)
        return _script_lines(job)[line - 1]    # as get_script and check_fit give it
    except FileNotFoundError:
        # Its own words carry the job's whole folder path; this is what they mean.
        raise Refusal(NO_SCRIPT_YET)
    except ValueError as e:
        raise Refusal(str(e))


@mcp.tool()
def check_fit(job_id: str, line: Optional[int] = None) -> List[dict]:
    """Measure whether lines can be spoken inside the time they have.

    With a line number, reports just that line; without one, reports every line the
    screen marks in red: the ones that run over their slot (fits false, over) and the
    ones half a second or more short of it (short). Name both kinds to the user.
    """
    job = _job(job_id)
    lines = _script_lines(job)
    if line is not None:
        if not 1 <= line <= len(lines):
            raise Refusal(
                "there is no line %d -- this script runs from line 1 to %d" % (line, len(lines))
            )
        return [lines[line - 1]]
    return [ln for ln in lines if not ln["fits"] or ln.get("short")]


@mcp.tool()
def export_script(job_id: str, out_path: str) -> str:
    """Write the current script out to a file and return that path.

    out_path is a file name inside this job's own folder (e.g. "script.srt");
    paths outside the job folder, and the folder itself, are refused with a
    ValueError. Feeding that file back into PersoDub as a ready-made translated
    subtitle skips transcription and translation, and makes the voices again
    from this script.
    """
    job = _job(job_id)
    try:
        path = export_srt(_work_dir(job), out_path)
    except ValueError as e:
        raise Refusal(str(e))
    _note_did("export_script")
    return path


@mcp.tool()
def get_job_status(job_id: str) -> dict:
    """Where the job is now, whether it finished, and what happened along the way.

    A subtitle-erase job (erase_subtitles) also carries percent, done, the path
    of the cleaned video, and `check`: what the eraser found when it looked at
    its own work -- how many sampled frames of the finished video still hold
    writing, at what seconds, and how many it had to paint again. frames_with_text
    0 is the answer the user is after; anything else names the moments to look at.

    A finished dubbing carries result_path, the finished video (give it to
    burn_subtitles or cut_clip, or tell the user where it is).

    A voice job (make_voice) carries lines, lines_made and, once done, the
    whole voice's length in seconds: save_voice then writes the file.

    status "on_perso": a Perso API dubbing a free-plan workspace cannot
    download. It is done, not failed, and the user sees it on Perso's site:
    perso_link is that page.

    When a stopped job's error, notices or logs say to press Resume or to
    continue with another translator, call resume_dub: never send the user to
    the window for it.
    """
    job = _job(job_id)
    info = {
        "status": job.get("status"),
        "error": _outside_words(job.get("error")),
        "notices": job.get("notices") or [],
        "logs": (job.get("logs") or [])[-20:],
    }
    if job.get("dub_mode") == "perso" and job.get("status") == JobStatus.DONE:
        # Whether Perso is working on it (a proofread) and how that ended.
        r = _api_get("/api/dub/jobs/%s/perso/edit" % job_id, timeout=60.0)
        if r.status_code == 200:
            info["perso_edit"] = edit = r.json()
            edit["reason"] = _outside_words(edit.get("reason"))
    if (job.get("kind") not in (JobKind.ERASE, JobKind.SEPARATE, JobKind.VOICE)
            and job.get("status") in (JobStatus.RUNNING, JobStatus.QUEUED, JobStatus.CANCELLING)):
        # The same percent the home card shows (app/stages.py progress_of):
        # the agent used to answer "no percent given" (Windows F6, 2026-10-07).
        info.update(progress_of(job.get("logs") or []))
    if kind_of(job) == JobKind.DUB and job.get("status") == JobStatus.DONE:
        path = (job.get("result") or {}).get("out_path")
        if path:
            info["result_path"] = path
    seq = job.get("perso_project_seq")
    if job.get("status") == JobStatus.ON_PERSO and str(seq).isdigit():
        # The page's Open in Perso (ui/src/edition.mjs persoResultLink), with the tag the running
        # app gives it: this process does not know the app's version, which is in the tag.
        r = _api_get("/api/settings", timeout=10.0)
        tag = r.json().get("perso_utm") if r.status_code == 200 else None
        if tag:
            info["perso_link"] = "https://perso.ai/en/workspace/vt/detail/%s?%s&utm_content=result" % (seq, tag)
    if job.get("kind") == JobKind.ERASE:
        r = _api_get("/api/erase/%s" % job_id, timeout=10.0)
        if r.status_code == 200:
            erase = r.json()
            info["percent"] = erase.get("percent")
            info["done"] = erase.get("done")
            info["result_path"] = (erase.get("result") or {}).get("out_path")
            info["check"] = erase.get("check")
    if job.get("kind") == JobKind.VOICE:
        r = _api_get("/api/voice/%s" % job_id, timeout=10.0)
        if r.status_code == 200:
            voice = r.json()
            info["lines"] = len(voice["lines"])
            info["lines_made"] = sum(1 for line in voice["lines"] if line["made"])
            info["seconds"] = voice.get("seconds")
    return info


@mcp.tool()
def remake_voices(job_id: str, confirm: bool = False, every_line: bool = False) -> dict:
    """Remake the voices of the lines whose words changed, and nothing else --
    or, with every_line=true, of every line ("read it all again").

    every_line=true speaks every line that has words again, changed or not, and
    rebuilds the video once. It takes a while, so inside the app, without confirm=true,
    it only returns the question with the number of lines; call again with
    confirm=true after the user says yes. From a Claude outside the app it
    starts at this call. On a Perso dub, Perso redoes every line through
    proofread_dub instead.

    Without every_line: on a Perso dub the voices are made BY PERSO, in the
    voice it dubbed with: without confirm=true this only returns the
    confirmation question. Without every_line, confirm means nothing on any
    other job. Perso may put its own words in place of the
    user's to fit the time: each such line comes back under reworded, with
    you_wrote and perso_said. Always tell the user, quoting both.

    Without every_line, only lines whose text was rewritten since their voice
    was made are spoken again. Every other line keeps the voice it already has,
    the timings, the script and the job itself are untouched, and the finished
    video is rebuilt in place -- no new job and no second copy of the job's
    folder.

    Returns {"remade": [line numbers], "skipped": how many lines were left
    alone}; remade is empty when every voice is already up to date. The work is
    done by the time this answers -- seconds per remade line -- so there is
    nothing to poll afterwards.

    This is the whole-script version. To remake one particular line, changed or
    not, call remake_line_voice(job_id, line) instead.

    This and remake_line_voice respeak only THIS job's own lines. (Starting a
    whole new dub is queue_dub's job, behind its own confirm gate.)

    Added 2026-08-24, reversing the 2026-08-20 rule that every GPU-spending
    action stays behind a button. A user put it plainly: an assistant that
    rewrites a line and then asks the user to go press a button themselves is
    doing nothing they could not do alone.
    """
    job = _job(job_id)
    if every_line:
        return _remake_every_voice(job_id, job, confirm)
    if _perso_edit(job_id, job):
        return _perso_remake_stale(job_id, confirm)
    return _voices_post(job_id, "stale", 600.0)


def _remake_every_voice(job_id: str, job: dict, confirm: bool) -> dict:
    """remake_voices(every_line=True): asked first (inside the app), with the number of lines.
    Only the changed lines could be remade before, so with none changed "read
    it all again" did nothing (Windows test F18, 2026-10-11)."""
    # A Perso dub whose voices are made here now is read again here, the way
    # its changed lines are (_perso_edit answers None for it).
    if _perso_edit(job_id, job):
        raise Refusal("On a Perso dub, Perso redoes every line: that is proofread_dub.")
    count = sum(1 for line in load_lines(_work_dir(job), _lang(job)) if line["text"].strip())
    plan = "every_line:%s" % job_id
    if not confirm and not OUTSIDE:   # free, so a Claude outside starts it at this call
        return _ask("remake_voices", {"needs_confirmation": True, "message": (
            "Remaking every voice speaks all %d lines of this dubbing again on this computer, "
            "one after another, and rebuilds the video once at the end. It takes a while. "
            "Proceed?" % count)}, plan=plan)
    _answered("remake_voices", plan)
    # Seconds a line, and the rebuild: a long script can run past the usual ten minutes.
    return _voices_post(job_id, "all", max(600.0, 30.0 * count))


def _voices_post(job_id: str, which: str, timeout: float) -> dict:
    r = _api_post("/api/dub/jobs/%s/voices/%s" % (job_id, which), timeout=timeout)
    if r.status_code == 404:
        raise Refusal("no such job: %s" % job_id)
    # 502 and 503 carry the voice engine's own sentence (busy, not running).
    if r.status_code in (409, 422, 502, 503, 507):
        raise Refusal(r.json().get("detail", "this job's voices cannot be remade"))
    r.raise_for_status()
    return r.json()


def _perso_remake_stale(job_id: str, confirm: bool) -> dict:
    """remake_voices on a Perso dub: each changed line goes to Perso in turn."""
    r = _api_get("/api/dub/jobs/%s/script" % job_id, timeout=60.0)
    if r.status_code in PERSO_REFUSALS:
        raise Refusal(r.json().get("detail", "no script for this job"))
    r.raise_for_status()
    lines = r.json()["lines"]
    stale = [l["line"] for l in lines if l.get("voice_stale")]
    if not stale:
        return {"remade": [], "skipped": len(lines)}
    if not confirm:
        return _ask("remake_voices", {
            "needs_confirmation": True,
            "message": ("Perso will make %d voice%s again, in the voice it dubbed "
                        "with. Proceed?"
                        % (len(stale), "" if len(stale) == 1 else "s")),
        }, plan=job_id)
    _answered("remake_voices", job_id)
    remade, reworded, credits = [], [], 0
    for line in stale:
        done = _perso_post("/api/dub/jobs/%s/perso/script/%d/voice" % (job_id, line),
                           "cannot remake line %d" % line, changed_only=True, timeout=900.0)
        if done.get("unchanged"):
            continue
        remade.append(line)
        if done.get("reworded"):
            reworded.append({"line": line, "you_wrote": done.get("you_wrote"),
                             "perso_said": done.get("perso_said")})
        credits += done.get("credits") or 0
    return {"remade": remade, "skipped": len(lines) - len(remade),
            "credits": credit_amount(credits),
            **({"reworded": reworded} if reworded else {})}


@mcp.tool()
def remake_line_voice(job_id: str, line: int, confirm: bool = False) -> dict:
    """Speak ONE line again, in the same voice, and rebuild the dub around it.

    Use this for one named line -- including a line nobody edited, when its
    voice simply came out wrong. remake_voices does the same thing to every
    line whose words changed, which is the usual way to catch up after a batch
    of rewrites.

    On a Perso dub the voice is made BY PERSO, in the voice it dubbed with,
    without confirm=true this only returns the confirmation question. confirm
    means nothing on any other job. Perso may
    put its own words in place of the user's to fit the time: reworded=true,
    with you_wrote and perso_said. Always tell the user, quoting both.
    """
    edit = _perso_edit(job_id, _job(job_id))
    if edit:
        if edit.get("nightingale"):
            raise Refusal(NIGHTINGALE_LINES)
        if not confirm:
            return _ask("remake_line_voice", {
                "needs_confirmation": True,
                "message": ("Perso will make line %d's voice again, in the voice it "
                            "dubbed with. Proceed?" % line),
            }, plan="%s:%d" % (job_id, line))
        _answered("remake_line_voice", "%s:%d" % (job_id, line))
        return _perso_post("/api/dub/jobs/%s/perso/script/%d/voice" % (job_id, line),
                           "cannot remake line %d" % line, timeout=900.0)
    r = _api_post("/api/dub/jobs/%s/script/%d/voice" % (job_id, line), timeout=600.0)
    if r.status_code in (404, 409, 422, 507):
        raise Refusal(r.json().get("detail", "cannot remake line %d" % line))
    r.raise_for_status()
    return r.json()


@mcp.tool()
def proofread_dub(job_id: str, confirm: bool = False) -> dict:
    """Have PERSO go over a whole Perso dub again: every line is voiced again
    with its quality pass (a line the user edited keeps its words), and the
    script, the voices and the video here are replaced with the result.

    Perso dubs only. THIS MAY SPEND PERSO CREDITS -- up to what the dub itself
    cost (a run measured 2026-09-29 spent none, Perso's price list says
    otherwise). Called without confirm=true it does nothing but return the
    confirmation question: relay that message to the user, and call again
    with confirm=true only after they clearly agree.

    It takes minutes and this answers at once with {"started": true}.
    get_job_status says when it is over: perso_edit.working is "proofread"
    until then, and perso_edit.error carries the reason if it failed.
    """
    job = _job(job_id)
    if job.get("dub_mode") != "perso":
        raise Refusal("All at once works on Perso dubbing only. "
                      "This job was dubbed on this computer.")
    # With the price Perso names for it, for the question (the screen's button asks the same way).
    r = _api_get("/api/dub/jobs/%s/perso/edit" % job_id, params=None if confirm else {"price": "true"}, timeout=60.0)
    if r.status_code in PERSO_REFUSALS:
        raise Refusal(r.json().get("detail", "cannot ask Perso about this job"))
    r.raise_for_status()
    edit = r.json()
    if edit.get("working"):
        raise Refusal("Perso is already working on this job. Wait for it to finish.")
    if not edit.get("unfetched"):
        if not edit.get("available"):
            raise Refusal(edit.get("reason") or "Perso cannot redo this job")
        # A NIGHTINGALE dub's new words go with the proofread, so whether
        # Perso takes it is only known once it is asked.
        if not edit.get("retranslate_available") and not edit.get("nightingale"):
            raise Refusal("Perso has nothing to redo in this project yet.")
        if not confirm:
            price = edit.get("proofread_price")
            costs = ("may spend Perso credits, up to what the dubbing itself cost" if not isinstance(price, (int, float))
                     else "is free now, by the price Perso names" if not price
                     else "will spend about %s credits, the price Perso names now" % credit_amount(price))
            return _ask("proofread_dub", {
                "needs_confirmation": True,
                "message": ("All at once sends the whole dubbing through Perso again and "
                            "%s%s%s. "
                            "Every voice here is made again by Perso. Proceed?"
                            % (costs, " (the first time on this dubbing is free)"
                               if edit.get("nightingale") else "", _balance_text(job.get("perso_space_seq")))),
            }, plan=job_id, card={"name": job.get("project") or job_id})
        _answered("proofread_dub", job_id, paid=True)
    return _perso_post("/api/dub/jobs/%s/perso/proofread" % job_id,
                       "Perso cannot redo this job", timeout=120.0)


@mcp.tool()
def retranslate_lines(job_id: str, lines: Optional[List[int]] = None, translator: str = "") -> dict:
    """Translate the given lines again. WORDS ONLY: no voice is remade.

    Use this when the user asks for lines to be translated again. `lines` is a
    list of line numbers; leave it out for every line. A Perso dub is
    translated by Perso, every other by the translator it was dubbed with,
    fitted to each line's time slot, and the new words are written to the script.
    translator picks another translator for these lines when the user names one
    or the dub's own cannot run (ChatGPT signed out or at its limit): "chatgpt",
    "hunyuan" or "gemma" ("gemini" only if it is the dub's own); empty keeps the dub's own.

    Returns {"changed": [{"line", "was", "text"}]}: show the user each line's
    old and new words. The voices still say the old words until remake_voices
    is called. To rewrite a line in your own words instead, use
    edit_script_line.
    """
    translator = _translator_named(translator)
    # The ask for a quota-spending translator is the ledger's, which knows only queue_dub's own tools (app/api/outside.py).
    if translator and TRANSLATORS[translator].spends and translator != _job(job_id).get("translator"):
        raise Refusal("Re-translating with %s spends the user's own quota and is not asked about here. Use chatgpt, "
                      "hunyuan or gemma, or start the dub again with queue_dub, which asks first."
                      % TRANSLATORS[translator].label)
    r = _api_post("/api/dub/jobs/%s/retranslate" % job_id,
                  json={"lines": lines, **({"translator": translator} if translator else {})}, timeout=1800.0)
    if r.status_code in (404, 409, 422, 429, 502, 507):
        raise Refusal(_dub_refusal_text(r.json().get("detail", "these lines cannot be translated again")))
    r.raise_for_status()
    return r.json()


@mcp.tool()
def change_speaker(job_id: str, line: int, confirm: bool = False) -> dict:
    """Give ONE line of a Perso dub a NEW speaker (a fresh voice), on Perso's side.

    Perso dubs only. THIS MAY SPEND PERSO CREDITS. Called without confirm=true
    it does nothing but return the confirmation question: relay that message to
    the user, and call again with confirm=true only after they clearly agree.
    """
    # Which kind of dub first: a local one got asked about Perso credits for a
    # change that cannot happen there (Windows, 2026-09-26).
    job = _job(job_id)
    if job.get("dub_mode") != "perso":
        raise Refusal("Changing a line's speaker works on Perso dubbing only. "
                      "This job was dubbed on this computer.")
    if not confirm:
        return _ask("change_speaker", {
            "needs_confirmation": True,
            "message": ("Changing this line's speaker runs on Perso's side and "
                        "may spend Perso credits: how many is not known beforehand%s. Proceed?"
                        % _balance_text(job.get("perso_space_seq"))),
        }, plan="%s:%d" % (job_id, line), card={"name": job.get("project") or job_id})
    _answered("change_speaker", "%s:%d" % (job_id, line), paid=True)
    r = _api_post("/api/dub/jobs/%s/perso/speaker" % job_id,
                  json={"line": line}, timeout=600.0)
    if r.status_code in (404, 409, 422):
        raise Refusal(r.json().get("detail", "cannot change line %d's speaker" % line))
    r.raise_for_status()
    return r.json()


@mcp.tool()
def extract_subtitles(video_path: str, engine: str = "",
                      confirm: bool = False) -> dict:
    """Pull the spoken lines out of ANY video file on this computer into a
    subtitle file (.srt).

    Not tied to a job: video_path is a file the user names (e.g. a video in
    their Downloads folder). The .srt is written next to the video with the
    same name, and an existing file is never written over.

    engine is the user's choice, never yours: "local" (free -- Whisper on
    this machine) or "perso" (paid -- Perso's cloud STT, better quality,
    about 1 credit per 20 seconds). When the user has not said which, ask
    them and call again. "local" runs at once and costs nothing. "perso"
    called without confirm=true spends nothing and returns the estimated
    cost: relay that message to the user as a question, and call again with
    confirm=true only after they clearly agree.
    """
    if engine not in ("local", "perso"):
        raise Refusal('Ask the user which engine to use first: "local" '
                         '(free, this machine) or "perso" (paid, better quality).')
    if engine == "perso" and not confirm:
        r = _api_get("/api/subtitles/estimate",
                     params={"video_path": video_path, "engine": "perso"},
                     timeout=60.0)
        if r.status_code in (404, 422):
            raise Refusal(r.json().get("detail", "cannot read that video"))
        r.raise_for_status()
        est = r.json()
        balance = est.get("credits_balance")
        message = ("Extracting subtitles from this video (%.0fs) will spend "
                   "about %s Perso credits%s. Proceed?"
                   % (est.get("seconds", 0), ("%.1f" % est.get("credits_estimate", 0)).removesuffix(".0"),
                      "" if balance is None else " (balance: %s)" % balance))
        return _ask("extract_subtitles",
                    {"needs_confirmation": True, "message": message, "estimate": est},
                    plan=_video_plan(video_path),
                    card={"name": os.path.basename(video_path),
                          "credits": est.get("credits_estimate"), "balance": balance})
    if engine == "perso":
        _answered("extract_subtitles", _video_plan(video_path), paid=True)
    r = _api_post("/api/subtitles/extract",
                  json={"video_path": video_path, "engine": engine},
                  timeout=3600.0)
    if r.status_code in (404, 409, 422, 503):
        raise Refusal(r.json().get("detail", "could not extract subtitles"))
    r.raise_for_status()
    if engine == "local":
        _outside_withdraw("extract_subtitles", _video_plan(video_path))
    return r.json()


@mcp.tool()
def queue_dub(video_path: str, target_language: str, dub_mode: str = "local",
              source_language: str = "", num_speakers: Optional[int] = None,
              translator: str = "", confirm: bool = False,
              stt: str = "", separation: str = "", voice: str = "",
              perso_model: str = "") -> dict:
    """Put ONE video or audio file into PersoDub's dubbing queue.

    video_path is a file on this computer (a video, or audio in WAV, FLAC,
    MP3 or M4A: an audio file is dubbed the same way in both modes and comes
    back as dubbed audio, with no video; anything else is refused with a
    sentence), or the id of a job (the one open on screen, or one from
    list_jobs) to dub THAT job's own video into another language: never look
    for its file yourself, the id is enough, and the new dubbing joins that
    job's Home card.

    target_language (and optional source_language, else auto-detected) are
    codes: en ko zh fr de it ja pt ru es. A local dub spoken by the omnivoice
    voice (below) takes any of OmniVoice's 646 language codes as its target
    instead, such as yue (Cantonese), hi (Hindi) or arb (Standard Arabic): a
    refusal names the codes whose language matches what was given. A perso
    dub takes Perso's own codes. dub_mode is the user's choice:
    "local" (free, dubbed on this machine, one at a time in the queue) or
    "perso" (paid -- Perso's cloud, the voice model's credits per SECOND of
    video, starts at once without waiting in the local line).

    NOTHING PAID STARTS UNASKED. Called without confirm=true a paid dub
    starts nothing and returns the plan: the file, the language, the video's
    length, the estimated credits and the balance. Relay that to the user as
    a question and end your reply; confirm=true is refused in the same reply,
    and goes in once they say yes. A free dub is asked the same way inside
    the app; called from a Claude outside the app it starts at this call, so
    outside call it only once the user has chosen free and the language, and
    say what was started. "You decide" does NOT let you
    pick the mode: the mode is the user's money, so put both to them in one
    question and wait (the agent once chose for them, Windows F36, 2026-10-07).
    Name the two as the screen does: "Step models" (free on this computer, slower) and
    "All-in-one dubbing model" (the estimate); in Korean "단계별 모델" and
    "더빙 올인원 모델".
    Only when the user's own message already names the
    file, the language and the mode and says to go, call with confirm=true
    straight away, without asking (on perso they must also have seen the
    credits). For SEVERAL paid videos, gather every estimate first, ask the
    user ONCE with the total, then call each with confirm=true -- never ask
    five separate questions (free ones outside are called one by one).

    translator picks the translation engine for a local dub when the user
    names one -- "chatgpt" (the user's own ChatGPT account, the default),
    "hunyuan" or "gemma" (on this machine) or "gemini" (Google's API); empty
    keeps the app's default, ChatGPT. If starting fails because a
    model is not downloaded, the error names the model and its size: tell the
    user exactly that, and offer the two ways out it lists.

    stt and separation pick, FOR THIS DUB ONLY, where a local dub's
    transcription and background separation run: "local" (free, this machine)
    or "perso" (paid); separation also takes "roformer" (free, this machine,
    a cleaner background, slower, its own download); empty keeps the app's
    default. Use these when the user
    wants one dub done differently -- never set_default, which changes every
    dub from then on.

    voice picks, FOR THIS DUB ONLY, the engine that speaks a local dub:
    "qwen3" (free, this machine), "moss" (free, this machine: a far smaller
    download and faster, with a plainer voice) or "omnivoice" (free, this
    machine: its own download, 646 languages, personal and non-commercial use
    only). Qwen3-TTS speaks ten local languages; Greek, Polish, Czech, Danish,
    Hungarian, Swedish, Turkish and Persian are "moss" or "omnivoice", Arabic
    "moss" (ar) or "omnivoice" (arb), and every other language "omnivoice"
    only. Empty picks for the language as the app's screen does (the default
    saved in Settings where it can speak it).
    translator "hunyuan" cannot translate into Greek, Danish, Hungarian or
    Swedish; empty there takes another.

    perso_model picks the voice model of a perso dub when the user names one
    -- any model Perso lists for the language, such as "linnet_4", "linnet_4_lite",
    "oriole", "linnet_3", "wren", "finch" or "nightingale" (finch needs a
    Perso Pro plan, nightingale any paid plan from Starter up); empty lets the app choose.
    What each model costs a second is get_setup's perso_rates. The default
    follows the workspace's plan: on a Free plan "linnet_4", on any other
    "linnet_4_lite"; where the language lacks it, "linnet_4",
    then "oriole". Perso refuses "linnet_4_lite" on a Free plan, so never offer
    it there; the plan this tool returns names the model and the plan. Not every
    language has every model: a refusal names the ones the
    language has, so tell the user exactly that.

    Returns {"job_id", "status"} (and a "message" and "engines" for a free start outside); the home screen's In progress card (say the
    name on the user's screen: 진행 중 on a Korean one) shows the queue, and get_job_status
    follows one job.
    """
    code = _check_dub_choices(target_language, dub_mode, translator, stt, separation, voice,
                              perso_model)
    path = _video_of(video_path)
    cloud_stages, spends = _paid_choices(dub_mode, stt, separation, translator)
    plan = "%s|%s|%s|%s%s" % (_video_plan(path), code, dub_mode, ",".join(cloud_stages),
                              "|quota" if spends else "")
    if dub_mode == "perso" and perso_model.strip():
        plan += "|" + perso_model.strip().lower()   # the model sets the price: an approval is for its own
    paid = dub_mode == "perso" or bool(cloud_stages) or bool(spends)
    if not confirm and (paid or not OUTSIDE):   # a free dub outside starts at this call
        question = _dub_question(path, path, code, dub_mode, cloud_stages, spends, model=perso_model)
        card = {"name": _project_of(path).get("project") or os.path.basename(path), "language": code,
                "credits": question["credits"], "balance": question["balance"]} if paid else None
        return _ask("queue_dub", question, plan=plan, card=card)
    _answered("queue_dub", plan, paid=paid)
    if not os.path.isfile(path):
        raise Refusal("No such video: %s" % video_path)
    under_way = None if paid else _dub_under_way(path, code)
    if under_way:
        raise Refusal("This video is already being dubbed into %s: job %s is %s. Nothing new was started. "
                      "Tell the user that; get_job_status follows that job, and cancel_dub stops it if they want "
                      "to start over." % (languages.lookup(dub_mode, code)["name"], under_way["id"], under_way["status"]))
    fields = _dub_start_fields(code, dub_mode, source_language, num_speakers, translator, stt,
                               separation, voice, perso_model)
    fields.update(_project_of(path))
    with open(path, "rb") as f:
        r = _api_post("/api/dub/start", data=fields,
                      files={"video": (os.path.basename(path), f, "video/mp4")},
                      timeout=600.0)
    if r.status_code in (400, 404, 409, 422, 507):
        detail = r.json().get("detail", "could not start dubbing")
        raise Refusal(_dub_refusal_text(detail))
    r.raise_for_status()
    if not paid:
        _outside_withdraw("queue_dub", "%s|%s" % (_video_plan(path), code))   # this language only
        if OUTSIDE:   # Claude desktop reads no server rules, only answers
            started = {**r.json(), "message": FREE_STARTED}
            with contextlib.suppress(Exception):   # the dub is running: a failed read only costs the engines
                job = _job(started["job_id"])
                engines = {name: job.get(key) for name, key in (
                    ("transcription", "stt_engine"), ("separation", "separation"),
                    ("translation", "translator"), ("voice", "tts")) if job.get(key)}
                if engines:
                    started["engines"] = engines
            return started
    return r.json()


# The longest list of language codes a refusal spells out: Perso's own list
# (116 entries on 2026-10-19) fits, OmniVoice's 646 do not.
_MOST_CODES_LISTED = 150


def _dub_under_way(path: str, code: str) -> Optional[dict]:
    """The free dubbing of this very video into this language that is waiting or running, or None. A free
    dub starts on the call alone, so the same request from two conversations made two jobs (checklist
    J109). The video is told by its bytes against the copy each such job keeps: a job's record names no
    file it came from. A list that cannot be read stops no start.
    shortcut: two calls inside the moment a start takes both get through, upgrade by having the start route refuse it."""
    with contextlib.suppress(Exception):
        body = _api_get("/api/dub/jobs", timeout=10.0).json()
        for row in body.get("jobs", body) if isinstance(body, dict) else body:
            if (kind_of(row) == JobKind.DUB and row.get("status") in (JobStatus.QUEUED, JobStatus.RUNNING)
                    and row.get("dub_mode") == "local" and row.get("language_code") == code):
                own = os.path.join(_job(row["id"])["work_dir"], "input.mp4")
                if os.path.isfile(own) and filecmp.cmp(own, path, shallow=False):   # a link's video is not here yet
                    return row
    return None


_TRANSLATOR_CHOICES = 'translator must be "chatgpt", "gemma", "hunyuan", "gemini" or empty'


def _translator_named(translator: str) -> str:
    """A translator named for a re-run, read as the routes read it (stripped,
    lowercased, "" keeps the job's own) and checked as queue_dub checks one."""
    name = translator.strip().lower()
    if name not in ("", *STAGES["translator"][1]):
        raise Refusal(_TRANSLATOR_CHOICES)
    return name


def _check_dub_choices(target_language, dub_mode, translator, stt, separation, voice,
                       perso_model) -> str:
    """queue_dub's choices, checked before anything is asked or started: each
    engine against the choices its stage offers (app/setup.py STAGES, the
    table set_default and the Settings screen read too; "" keeps the app's
    default), then the language against the chosen path's list, and a local
    dub's voice and translator against the language. Returns the language's
    code."""
    if dub_mode not in STAGES["dub_mode"][1]:
        raise Refusal('dub_mode must be "local" or "perso"')
    if translator not in ("", *STAGES["translator"][1]):
        raise Refusal(_TRANSLATOR_CHOICES)
    for name, value in (("stt", stt), ("separation", separation)):
        if value not in ("", *STAGES[name][1]):
            raise Refusal('%s must be %s or empty' % (name, ", ".join('"%s"' % c for c in STAGES[name][1])))
    if voice not in ("", *STAGES["voice"][1]):
        raise Refusal('voice must be %s or empty' % ", ".join('"%s"' % c for c in STAGES["voice"][1]))
    code = (target_language or "").strip()
    if languages.lookup(dub_mode, code) is None:
        known = languages.languages_for(dub_mode)
        if len(known) <= _MOST_CODES_LISTED:
            raise Refusal("target_language must be one of: %s" % " ".join(sorted(e["id"] for e in known)))
        # OmniVoice's 646 codes are not a sentence anyone reads. The ones whose
        # language is named like what was given are what an agent holding
        # "Cantonese" and not "yue" needs.
        like = ["%s (%s)" % (e["id"], e["name"]) for e in known if code.lower() in e["name"].lower()]
        hint = ". Named like %s: %s" % (code, ", ".join(like[:10])) if code and like else ""
        raise Refusal("target_language must be one of the %d language codes a local voice speaks, "
                      "such as en, ko, hi, yue or arb%s" % (len(known), hint))
    if dub_mode == "local" and voice and languages.lookup("local", code, voice) is None:
        raise Refusal('voice "%s" cannot speak %s: use %s for it'
                      % (voice, code, " or ".join('"%s"' % v for v in languages.lookup("local", code)["voices"])))
    if dub_mode == "local" and translator in languages.lookup("local", code)["no_translators"]:
        raise Refusal('translator "%s" cannot translate into %s: use "chatgpt", "gemma" or "gemini" for it'
                      % (translator, code))
    if dub_mode == "perso":
        try:
            languages.model_for(languages.lookup(dub_mode, code), perso_model)
        except ValueError as e:
            raise Refusal(str(e))
    return code


def _paid_choices(dub_mode, stt, separation, translator):
    """What a local dub pays for: (the stages it sends through Perso, what its
    translator spends -- its TRANSLATORS entry, "Gemini API quota", or ""),
    from the engines named for it or else the saved defaults. A Perso dub pays
    for the whole, and its question says so.

    A "local" dub still goes through Perso for whichever stages the saved
    defaults send there. The agent called such a dub free and never named the
    balance (0.6.2 full test, 2026-09-16).
    """
    if dub_mode != "local":
        return [], ""
    r = _api_get("/api/setup", timeout=10.0)
    if r.status_code != 200:
        raise Refusal("The saved dubbing choices cannot be read right now, so what this would "
                      "cost is unknown. Try again.")
    defaults = r.json().get("defaults", {})
    # What this dub will really use: the engine named for it, else the default.
    chosen = {"stt": stt or defaults.get("stt"),
              "separation": separation or defaults.get("separation")}
    # The same word set_default asks about before Gemini becomes the default:
    # a Gemini dub was called free and started on the user's word alone.
    info = TRANSLATORS.get(translator or defaults.get("translator") or "")
    return ([s for s in ("stt", "separation") if chosen[s] == "perso"],
            info.spends if info else "")


def _dub_credits(seconds, model) -> float:
    """What a Perso dubbing of `seconds` with `model` costs, rounded as the
    page's cost pill rounds (ui/src/draftSetup.mjs persoCost): the model's
    credits a second for the whole seconds, to a tenth. A model with no known
    price (one Perso added since) is quoted at 1 a second, as every dubbing
    was before the prices differed; none is made up for it."""
    rate = TTS_MODEL_RATES.get(model, 1)
    return math.floor(math.floor(seconds) * rate * 10 + 0.5) / 10


def _dub_question(video_path, path, code, dub_mode, cloud_stages, spends="", model=None) -> dict:
    """The plan queue_dub puts to the user before anything starts: the file,
    the language, the video's length and what the dub will spend."""
    # The estimate route already measures the video and, for perso, the
    # balance. A Perso dubbing costs the voice model's credits a second
    # (_dub_credits; the route's own figure is STT's 1-per-20s, so only
    # seconds and balance are read from it).
    r = _api_get("/api/subtitles/estimate",
                 params={"video_path": video_path,
                         "engine": "perso" if dub_mode == "perso" or cloud_stages else "local"},
                 timeout=60.0)
    if r.status_code in (404, 422):
        raise Refusal(r.json().get("detail", "cannot read that video"))
    r.raise_for_status()
    est = r.json()
    seconds = est.get("seconds", 0)
    balance = est.get("credits_balance")
    credits = None
    balance_text = "" if balance is None else " (balance: %s)" % balance
    if dub_mode == "perso":
        # The model a Perso dubbing will be made with prices it: the one named,
        # else the plan's default, as the dubbing picks it (app/languages.py model_for).
        named = bool((model or "").strip())
        free = str(est.get("tier") or "").lower() == "free"
        model = languages.model_for(languages.lookup(dub_mode, code), model, tier=est.get("tier"))
        # Named with the model it priced, and when nobody chose, as the plan's
        # default: an agent offered Lite as "the default" to a Free plan,
        # which Perso refuses it (Dub Agent test F35/F45, 2026-11-18).
        which = "" if named else (", the Free plan's default (Perso refuses Linnet 4 Lite on a Free plan),"
                                  if free else ", the default,")
        credits = _dub_credits(seconds, model)
        message = ("Dubbing this video (%.0fs) on Perso with %s%s will spend about %s credits%s."
                   % (seconds, model_label(model), which,
                      ("%.1f" % credits).removesuffix(".0"), balance_text))
    elif cloud_stages:
        # Perso's price page (perso.ai/pricing, read 2026-11-29): transcription
        # and separation 0.05 credits per second each (1 per 20 s). Separation
        # was priced at ten times that until then (10 s: 5 said, 0.5 taken).
        # Quoted to a tenth, never under: 10 s of one step is 0.5, which a whole number said as 1.
        credits = math.ceil(round(seconds * len(cloud_stages) * 0.5, 6)) / 10
        what = " and ".join({"stt": "transcription", "separation": "separation"}[s]
                            for s in cloud_stages)
        message = ("Dubbing this video (%.0fs) runs on this machine, but its "
                   "%s goes through Perso: about %s credits%s."
                   % (seconds, what, ("%.1f" % credits).removesuffix(".0"), balance_text))
    else:
        message = ("Dubbing this video (%.0fs) runs %son this machine and takes a "
                   "while; queued videos run one at a time." % (seconds, "" if spends else "free "))
    if spends:
        message += " Its translation uses the user's %s." % spends
    # The plan says which file and which language: "Proceed?" alone let
    # "2 dubbing, 1 erase" start without the user seeing which was which.
    # A job's own video is named as its card is, not "input.mp4".
    message = "%s into %s. %s Proceed?" % (_project_of(path).get("project") or os.path.basename(path),
                                           languages.lookup(dub_mode, code)["name"], message)
    return {"needs_confirmation": True, "message": message, "seconds": seconds,
            "credits": credits, "balance": balance}


def _video_plan(path: str) -> str:
    # A plan names one video (every job's own is input.mp4), by a digest so no folder name is written to the ask file or a log.
    return "%s#%s" % (os.path.basename(path), hashlib.sha256(
        os.path.normcase(os.path.realpath(os.path.expanduser(path))).encode("utf-8")).hexdigest()[:12])


def _video_of(video_path: str) -> str:
    """queue_dub's video: a file, or a job's id for that job's own video. The
    app tells the agent the job open on screen by its id, not its file, and
    the file it guessed was another project's copy of the same name, or the
    id itself, which no file is (Mac, Claude and Codex, 2026-11-30)."""
    given = video_path.strip()
    if len(given) == 8 and not given.strip("0123456789abcdef"):
        job = _job(given)   # refuses an id that names no job
        return os.path.join(job.get("work_dir") or _work_dir(job), "input.mp4")
    return os.path.expanduser(video_path)


def _project_of(path: str) -> dict:
    """The start fields of a video in one of the app's own folders: its
    project's name and its Home card, or {}. In a job's folder that is the
    job.json beside it (app/jobs.py persist). Uploaded by its file name alone,
    such a dub was named "input" or "erased" (checklist F52, 2026-11-29); by
    its name alone it made a second card of that name, where Add language
    joins the first (Codex, 2026-11-30)."""
    try:
        with open(os.path.join(os.path.dirname(path), "job.json"), encoding="utf-8") as f:
            job = json.load(f)
    except (OSError, ValueError):
        job = _held_job(path)
    try:
        card = str(job.get("project_id") or job.get("id") or "")
        # title is the name the user gave the card: without it a language the
        # agent added put the video's own name back on the card (Mac, 2026-11-30).
        found = {"project": str(job.get("title") or job.get("project") or ""),
                 # A job's id is eight hex digits; any other names no card (app/api/dub.py refuses it).
                 "project_id": card if len(card) == 8 and not card.strip("0123456789abcdef") else ""}
        return {k: v for k, v in found.items() if v}
    except AttributeError:
        return {}   # a video of the user's own: named after itself, as before


def _held_job(path: str) -> dict:
    """The newest job made from a video the app fetched or was handed
    (downloads/<id>/source.mp4, the first thing list_videos offers), else that
    video's title, else {}. Handed over as it is, the dub was named "source"
    on a card of its own (Mac, Claude and Codex, 2026-11-30). The id is read
    off the folder: a copy the app no longer lists as held is still on disk."""
    try:
        folder = os.path.dirname(os.path.realpath(path))
        if os.path.basename(os.path.dirname(folder)) != "downloads":
            return {}
        did = os.path.basename(folder)
        body = _api_get("/api/dub/jobs", timeout=10.0).json()
        jobs = body.get("jobs", body) if isinstance(body, dict) else body   # newest first
        rows = _api_get("/api/downloads", timeout=10.0).json()["downloads"]
        return next((j for j in jobs if j.get("download_id") == did),
                    {"project": next((d.get("title") or "" for d in rows if d.get("id") == did), "")})
    except Exception:
        return {}   # the app closed, or not one of its videos


def _dub_start_fields(code, dub_mode, source_language, num_speakers, translator, stt, separation,
                      voice, perso_model) -> dict:
    """The form queue_dub posts to POST /api/dub/start, in dub_start's own
    field names (tests/test_mcp_dub_contract.py holds the two sides together)."""
    # Always said, local included: the server's own default can be Perso
    # (app/setup.py), and a local dub that left it unsaid went to
    # Perso and spent credits the agent had promised were not needed (Windows F10, 2026-10-07).
    fields = {"language": languages.lookup(dub_mode, code)["name"], "language_code": code,
              "dub_mode": dub_mode}
    if dub_mode == "perso" and perso_model:
        fields["perso_model"] = perso_model.upper()
    if source_language:
        fields["source_language_code"] = source_language.lower()
    if num_speakers:
        fields["num_speakers"] = str(num_speakers)
    if dub_mode == "local":
        # The engines named for this dub only; the rest keep the app's defaults.
        for field, value in (("translate_engine", translator), ("stt_engine", stt),
                             ("sep_engine", separation), ("tts_engine", voice)):
            if value:
                fields[field] = value
    return fields


def _dub_refusal_text(detail) -> str:
    """The app's refusal, as a sentence the agent can repeat. A 409 for missing
    models arrives as {"missing": [{"name", "bytes"}, ...]}; relayed raw, the
    agent could only say "an error" (2026-09-04). Name what is missing and the
    two ways out: download it, or pick an engine this computer already has."""
    if isinstance(detail, str):
        return detail
    missing = detail.get("missing") if isinstance(detail, dict) else None
    if not missing:
        return str(detail)
    if OUTSIDE:
        # No other engine is offered: one named here was offered with the program it needs missing (Hunyuan without Ollama).
        return ("Not downloaded on this computer: %s. Call download_model for each (the user says yes once "
                "per download), then start again." % ", ".join(
                    '%s (id "%s", %.1f GB)' % (m.get("name", m.get("id")), m.get("id"), (m.get("bytes") or 0) / 1e9)
                    for m in missing))
    names = ", ".join("%s (%.1f GB)" % (m.get("name", m.get("id", "?")),
                                          (m.get("bytes") or 0) / 1e9) for m in missing)
    return ("Not downloaded on this computer: %s. Ask the user to download it in "
            "Settings > Models, or start with an engine that is already here "
            "(for example translator=\"hunyuan\", or dub_mode=\"perso\" with a Perso key)."
            % names)


@mcp.tool()
def get_setup() -> dict:
    """How the app is set up right now, stage by stage: which engine each
    stage uses when nobody chooses (dub_mode, separation, stt, translator,
    voice_quality, voice), the choices each stage offers, every optional model with
    its download state (ready / downloading / paused / not_downloaded), how
    far a download has got (progress_text, e.g. "downloading 41%") and its
    size, whether a Perso or Gemini key is saved, and perso_rates: what each
    Perso voice model costs, in credits a second of video. Read this before
    answering "what does each step use?" or what a model costs, before
    changing a default, and to follow a download's progress.
    """
    r = _api_get("/api/setup", timeout=10.0)
    r.raise_for_status()
    data = r.json()
    # From the price table the estimate uses, so the two cannot disagree.
    data["perso_rates"] = {m.lower(): rate for m, rate in TTS_MODEL_RATES.items()}
    asking = OUTSIDE
    for m in data.get("models", []):
        m["gb"] = round((m.get("bytes") or 0) / 1e9, 1)
        # state stays the app's own word (the same one download_model answers
        # with) -- the percentage rides alongside it, so the two tools never
        # describe the same model in two vocabularies.
        if m.get("state") == "downloading" and m.get("progress") is not None:
            m["progress_text"] = "downloading %d%%" % m["progress"]
        # A pack the ledger has taken but the shell has not stamped yet reads not_downloaded for ~3 s.
        # Only "waiting" is that gap: "installing" on a row not downloading is a lost install, as download_model reads it.
        if asking and m.get("role") == "pack" and m.get("state") not in ("ready", "downloading"):
            try:   # peek: a failure is still the ledger's to tell once, to download_model
                r = _api_get("/api/outside/packs/%s" % m["id"], params={"peek": "true"}, timeout=10.0)
                r.raise_for_status()
                if r.json().get("state") == "waiting":
                    m["state"] = "downloading"
            except (httpx.HTTPError, Refusal, ValueError):
                asking = False   # a hung app costs one timeout, not one per pack
    return data


@mcp.tool()
def set_default(stage: str, choice: str, confirm: bool = False) -> dict:
    """Change what one stage uses from now on -- for every dub, from the
    screen or from here, no restart. NOT for one dub: queue_dub takes stt,
    separation, translator and voice for that. A choice that spends money (perso for
    any stage, gemini for translation) answers needs_confirmation=true first:
    put its message to the user and call again with confirm=true only after
    they clearly agree -- the assistant once switched transcription to Perso
    before asking, the user declined the dub, and the paid default stayed. stage is one of dub_mode (local |
    perso), separation (local | roformer | perso), stt (local | perso), translator
    (chatgpt | hunyuan | gemma | gemini), voice_quality (fast | high),
    voice (qwen3 | omnivoice | moss). Cloud choices
    need the matching key saved (see get_setup); a local model that is not
    downloaded is not a reason to refuse -- download_model handles that.
    Returns the defaults now in force.
    """
    # Read the way the app saves it (trimmed, lowercased, one the stage offers),
    # so the choice judged paid or free below is the one that is saved.
    try:
        choice = checked_choice(stage, choice)
    except ValueError as e:
        raise Refusal(str(e))
    # A translator that spends the user's money says so in its TRANSLATORS entry.
    info = TRANSLATORS.get(choice) if stage == "translator" else None
    paid = choice == "perso" or bool(info and info.spends)
    plan = "%s:%s" % (stage, choice)
    if paid and not confirm:
        spend = "Perso credits" if choice == "perso" else info.spends
        if choice == "perso":
            # What _dub_question quotes a dubbing by (Perso's price page), and the balance it would be taken from.
            spend += ": %s%s" % ("its voice model's credits a second of video (get_setup's perso_rates)" if stage == "dub_mode"
                                 else "0.05 credits a second of video (1 per 20 s)", _balance_text())
        return _ask("set_default", {"needs_confirmation": True, "message": (
            "This makes %s the default %s for every dubbing from now on, and each of "
            "them will spend %s. To do it for one dubbing only, queue that one with "
            "the engine named instead. Change the default?"
            % (choice, stage, spend))}, plan=plan, card={"name": choice})
    if paid:
        _answered("set_default", plan, paid=True)
    r = _api_post("/api/setup", json={stage: choice}, timeout=10.0)
    if r.status_code in (422, 503):
        raise Refusal(r.json().get("detail", "could not change that setting"))
    r.raise_for_status()
    return r.json()


def _hand_pack(pid: str, restart: bool = False) -> str:
    """Give an approved pack to the ledger for the page to install. Returns the catalog's
    "downloading" or "ready" when the pack was already in the page's hands, else "".

    One the ledger already calls installing is either live (the page claimed it after a press
    on the window's card while this call waited for the yes) or lost (a reload, a lost post).
    The catalog, read again now, tells which: the shell stamps a live install, so it reads
    downloading. Only a lost one is ended and given again. `restart`: the pack was ready and
    its process down, so "ready" now is no install at all."""
    r = _api_post("/api/outside/packs", json={"id": pid}, timeout=10.0)
    r.raise_for_status()
    if r.json().get("state") != "installing":
        return ""
    r = _api_get("/api/models", timeout=10.0)
    r.raise_for_status()
    now = next((m.get("state") for m in r.json()["models"] if m["id"] == pid), None)
    if now == "downloading" or (now == "ready" and not restart):
        return now
    _api_post("/api/outside/packs/%s/result" % pid, json={"state": "failed"}, timeout=10.0)
    _api_post("/api/outside/packs", json={"id": pid}, timeout=10.0).raise_for_status()
    return ""


@mcp.tool()
def download_model(model_id: str, confirm: bool = False, cancel: bool = False) -> dict:
    """Offer one optional model for download (ids and sizes come from
    get_setup: whisper, qwen3-tts, moss-nano, gemma, hunyuan, the voice maker's
    supertonic-3 and qwen3-tts-customvoice, and the programs
    engine, ollama-runtime and subtitle-eraser). This never starts a
    download on its own: its answer says where the user approves it (a Download
    button in the chat or in the PersoDub window, or a yes in the chat), and
    you tell them that, with the size. Call it before you ask the user: a yes
    given before this answer does not count. Pass confirm=true only when the answer asks
    for it (the user answers in the chat): confirm=true starts only what the user
    approved, and changes nothing otherwise. Never say a download has started
    unless this tool's answer says so; get_setup shows its progress.
    cancel=true stops a download under way at once, asking nothing.
    """
    r = _api_get("/api/models", timeout=10.0)
    r.raise_for_status()
    # GET /api/models answers {"models": [...]} -- the same shape the screen's
    # catalog reads. Assuming a bare list here crashed the first live call.
    rows = {m["id"]: m for m in r.json()["models"]}
    if model_id not in rows:
        raise Refusal("No such model: %s (one of %s)" % (model_id, ", ".join(rows)))
    row = rows[model_id]
    gb = round((row.get("bytes") or 0) / 1e9, 1)
    if cancel:   # stopping costs nothing, so no ask, like cancel_dub
        if row.get("state") != "downloading":
            return {"model": row["name"], "state": row.get("state"), "message": "Nothing is downloading for %s." % row["name"]}
        if row.get("role") == "pack":   # the desktop shell's installer, stopped only by the window's Cancel button (an IPC call)
            return {"model": row["name"], "state": "downloading", "message": "The install of %s cannot be stopped from here: "
                    "only the Cancel button on its row in the PersoDub window's model list stops it." % row["name"]}
        _api_post("/api/models/%s/cancel" % model_id, timeout=10.0).raise_for_status()
        return {"model": row["name"], "state": "stopping", "message": "The download of %s is stopping. What was received "
                "stays, and you can call download_model again to carry on from there." % row["name"]}
    # A pack only the desktop app installs: from outside, its yes goes to the ledger, and the page installs it.
    pack = OUTSIDE and row.get("role") == "pack"
    which = next((w for w, (_, p) in _LOCAL_ENGINES.items() if p == model_id), None)
    down = False
    if pack and which and row.get("state") == "ready":
        # Its files are here but its process may not be up: installing it again starts it, as the window does.
        r = _api_get("/api/engines", timeout=10.0)
        down = r.status_code == 200 and ((r.json().get("local_engines") or {}).get(which) or {}).get("state") in ("stopped", "failed")
    if row.get("state") == "ready" and not down:   # the catalog is the truth, whatever the ledger still says
        return {"model": row["name"], "state": "ready", "message": "%s is already downloaded." % row["name"]}
    if pack:
        r = _api_get("/api/outside/packs/%s" % model_id, timeout=10.0)
        r.raise_for_status()
        said = r.json()
        state = said.get("state")
        if state == "failed":   # the ledger tells it once
            return {"model": row["name"], "state": "failed", "reason": said.get("reason") or "",
                    "message": "The install of %s did not finish: %s. Tell the user; calling download_model "
                               "again asks them again." % (row["name"], (said.get("reason") or "no reason was given").rstrip("."))}
        # Installing while the catalog shows no install under way: the page lost it (a reload, a lost post), so the row is said.
        if state == "waiting" or (state == "installing" and row.get("state") == "downloading"):
            return {"model": row["name"], "state": "downloading",
                    "message": "%s is on its way: the PersoDub app is installing or starting it. "
                               "get_setup shows when it is ready." % row["name"]}
        if down:
            _hand_pack(model_id, restart=True)
            return {"model": row["name"], "state": "starting",
                    "message": "%s is on this computer but was not running: it is starting again now, which needs "
                               "no new download in the usual case. Try again in a minute." % row["name"]}
    if row.get("state") == "downloading":
        return {"model": row["name"], "state": "downloading", "progress": row.get("progress")}
    # Only a person's yes starts gigabytes: the old confirm=true could be
    # sent by the agent itself, and Codex did, 7.6 GB before asking (Windows
    # full test, 2026-09-25). So confirm=true alone starts nothing: inside the
    # app the page shows the button when this call returns; outside, a yes in
    # the chat counts only through the ledger (the user's Settings switch, and
    # its gap since the question), and the ledger hands it out once.
    where = "the chat"
    if OUTSIDE and confirm:
        if _outside_take("download_model", model_id) == "started":
            return {"model": row["name"], "id": model_id, "gb": gb, "state": "downloading",
                    "message": "The user approved the download of %s (%.1f GB) in the PersoDub window and it is running. "
                               "Nothing more is needed: get_setup shows its progress." % (row["name"], gb)}
        if pack:
            if _hand_pack(model_id) == "ready":
                return {"model": row["name"], "state": "ready", "message": "%s is already downloaded." % row["name"]}
            return {"model": row["name"], "id": model_id, "gb": gb, "state": "downloading", "started": True,
                    "message": "The install of %s (%.1f GB) has started. get_setup shows when it is ready."
                               % (row["name"], gb)}
        r = _api_post("/api/models/%s/download" % model_id, timeout=10.0)
        if 400 <= r.status_code < 500:
            raise Refusal(r.json().get("detail", "could not start the download"))
        r.raise_for_status()
        return {"model": row["name"], "id": model_id, "gb": gb, "state": "downloading", "started": True,
                "message": "The download of %s (%.1f GB) has started." % (row["name"], gb)}
    button = "Download"
    if OUTSIDE:
        r = _api_post("/api/outside/asks", json={"tool": "download_model", "plan": model_id,
                                                 "name": row["name"], "gb": gb}, timeout=10.0)
        r.raise_for_status()
        button = _buttons["download_model", model_id] = r.json().get("button") or button
        if r.json().get("chat") is True:
            return {"model": row["name"], "id": model_id, "gb": gb, "state": row.get("state"),
                    "needs_confirmation": True,
                    "message": ("Nothing is downloading yet. The user answers this here in the chat: tell them "
                                "%s is %.1f GB, end your reply, and call again with confirm=true only after "
                                "their next message says yes." % (row["name"], gb))}
        where = "the PersoDub window"
    return {"model": row["name"], "id": model_id, "gb": gb, "state": row.get("state"),
            "button_shown": True,
            "message": ("A \"%s\" button for %s (%.1f GB) is now in %s. Nothing is "
                        "downloading yet: it starts only when the user presses it."
                        % (button, row["name"], gb, where))}


HELD_FIRST = ("The first %d videos (held=true) are not files of this folder: PersoDub itself is holding them "
              "(videos the user fetched from a link or put into the app; do not call them all links). Show them to "
              "the user FIRST, at the top of your list under a heading of their own, then the folder's own files, "
              "newest first. \"Every video in this folder\" means the "
              "folder's own files only.")


@mcp.tool()
def list_videos(folder: str) -> dict:
    """List the video and audio files in ONE folder on this computer, newest
    first.

    folder is a path the user names (e.g. "~/Downloads"). Only video files
    (.mp4 .mov .mkv .webm .avi) and the audio files a dubbing takes (WAV,
    FLAC, MP3, M4A) are listed, nothing is opened or changed, and subfolders
    are not entered. Each entry carries name, path (hand this to the other
    tools), size_mb and modified. This plus the user's word is how "the
    second one" or "the newest one" becomes a real file path. An audio file
    can be dubbed (queue_dub); the tools that work on a picture (cut_clip,
    erase_subtitles, burn_subtitles) refuse it.

    The files PersoDub is holding are listed first, marked held=true: a link
    the user fetched on the New project screen is a real file on this computer,
    sitting where they would never think to look for it.
    """
    root = os.path.expanduser(folder)
    if not os.path.isdir(root):
        raise Refusal("No such folder: %s" % folder)
    # The audio a dubbing takes is the backend's own list, so a format added
    # there is listed here too.
    exts = (".mp4", ".mov", ".mkv", ".webm", ".avi", *("." + fmt for fmt in media.AUDIO_CODECS))
    videos = []
    for entry in os.scandir(root):
        # "._x" is macOS metadata litter, "." anything is hidden -- neither is
        # a file the user means.
        if not entry.is_file() or entry.name.startswith("."):
            continue
        if not entry.name.lower().endswith(exts):
            continue
        st = entry.stat()
        videos.append({
            "name": entry.name,
            "path": entry.path,
            "size_mb": round(st.st_size / (1024 * 1024), 1),
            # The full timestamp orders; the rounded one is what is shown.
            "_mtime": st.st_mtime,
            "modified": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
        })
    videos.sort(key=lambda v: v.pop("_mtime"), reverse=True)
    held = _held_videos()
    # A folder of thousands would drown the conversation; the newest 100 is
    # every realistic ask, and the count says when there were more.
    out = {"folder": root, "total": len(videos) + len(held)}
    if held:
        # Said in the answer: one assistant left the held ones out and one listed them last, and one
        # took them for the folder's and queued nine erases (checklist F5 and F27, 2026-12-20).
        out.update(held=len(held), in_folder=len(videos), note=HELD_FIRST % len(held))
    return {**out, "videos": held + videos[:100]}


def _held_videos() -> List[dict]:
    """The videos the app is holding right now, in the shape of the entries
    above plus held=true.

    The app being closed is not an error here: the folder the user asked about
    is still on disk, and listing it is most of what was wanted.
    """
    try:
        r = _api_get("/api/downloads", timeout=10.0)
        r.raise_for_status()
        rows = r.json()["downloads"]
    except Exception:
        return []
    out = []
    for d in rows:
        if d.get("status") != "ready" or not d.get("path") or not os.path.exists(d["path"]):
            continue
        st = os.stat(d["path"])
        out.append({
            "name": d.get("title") or "video",
            "path": d["path"],
            "size_mb": round(st.st_size / (1024 * 1024), 1),
            "modified": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
            "held": True,
        })
    return out


@mcp.tool()
def cut_clip(video_path: str, start: str, end: str) -> dict:
    """Cut one stretch of a video file into a NEW video file beside it.

    Free and local (ffmpeg on this machine) -- no Perso, no credits, no
    confirmation needed. start and end take seconds ("85") or colon timecodes
    ("1:25", "0:01:25"). The original video is never touched, and an existing
    file is never written over. Returns the new clip's path and length.
    """
    r = _api_post("/api/clips/cut",
                  json={"video_path": video_path, "start": start, "end": end},
                  timeout=600.0)
    if r.status_code in (404, 422, 503):
        raise Refusal(r.json().get("detail", "could not cut this video"))
    r.raise_for_status()
    return r.json()




@mcp.tool()
def download_video(url: str) -> dict:
    """Fetch ONE video from a link onto this computer and wait for it.

    Free and local (yt-dlp on this machine) -- no Perso, no credits, no
    confirmation needed. Answers when the file is really there, which can take
    a few minutes on a long video, and returns {path, title, duration_sec,
    download_id}: hand `path` to erase_subtitles, cut_clip, extract_subtitles
    or queue_dub. The video is kept in PersoDub's own workspace, not in the
    user's Downloads folder.
    """
    r = _api_post("/api/downloads", json={"url": url}, timeout=30.0)
    if r.status_code in (404, 422):
        detail = r.json().get("detail", "could not fetch that link")
        raise Refusal(detail if isinstance(detail, str)
                         else detail.get("message") or str(detail))
    r.raise_for_status()
    did = r.json()["id"]
    info = {}
    deadline = time.time() + DOWNLOAD_WAIT
    while time.time() < deadline:
        s = _api_get("/api/downloads/%s" % did, timeout=10.0)
        s.raise_for_status()
        info = s.json()
        if info.get("status") == "ready":
            return {"path": info["path"], "title": info["title"],
                    "duration_sec": info["duration_sec"], "download_id": did}
        if info.get("status") == "failed":
            raise Refusal(info.get("error") or "could not fetch that link")
        time.sleep(DOWNLOAD_POLL)
    raise Refusal("this download is still %s after %d minutes -- it is carrying on, "
                     "ask again in a while" % (info.get("status") or "running", DOWNLOAD_WAIT // 60))


def _erase_area(path: str, area):
    """The band to erase, as the route wants it, and a phrase naming it.

    "auto" asks the app where the subtitles look to be -- the same detector
    that will do the erasing, so the box offered is the box worked in.
    "bottom"/"top" are that quarter of the frame, worked out from the video's
    own size. "whole" is every pixel (slower, but it catches writing anywhere),
    and four numbers are passed through as they stand.
    """
    if isinstance(area, (list, tuple)):
        if len(area) != 4:
            raise Refusal("an area given as numbers must be [ymin, ymax, xmin, xmax]")
        return [int(v) for v in area], "the box you gave"
    word = (area or "auto").strip().lower()
    if word == "whole":
        return "whole", "the whole frame"
    if word == "auto":
        with open(path, "rb") as f:
            r = _api_post("/api/erase/suggest",
                          files={"video": (os.path.basename(path), f, "video/mp4")},
                          timeout=600.0)
        _check_eraser(r)
        found = r.json()
        return found["area"], ("where the subtitles were found" if found.get("found")
                               else "the bottom of the frame -- none were found")
    if word in ("bottom", "top"):
        try:
            w, h = media.video_size(path)
        except OSError:   # ffprobe itself is missing
            raise Refusal("this video cannot be measured right now -- give the area as "
                          '[ymin, ymax, xmin, xmax], or use "whole"')
        if not (w and h):
            raise Refusal("could not read this video's size -- give the area as "
                             '[ymin, ymax, xmin, xmax], or use "whole"')
        band = [int(h * 0.75), h, 0, w] if word == "bottom" else [0, int(h * 0.25), 0, w]
        return band, "the %s quarter of the frame" % word
    raise Refusal('area must be "auto", "bottom", "top", "whole", '
                     "or [ymin, ymax, xmin, xmax]")


def _check_eraser(r) -> None:
    """Turn an erase route's refusal into a sentence. The 409 is the pack, not
    a model, so there is no size to name -- the user installs it from the
    screen, or from outside through download_model."""
    if r.status_code == 409:
        raise Refusal("The subtitle eraser is not installed on this computer. " + (
            "Call download_model(\"subtitle-eraser\")." if OUTSIDE else
            "Ask the user to install it from the Erase subtitles screen."))
    if r.status_code in (400, 404, 422, 503, 507):
        detail = r.json().get("detail", "could not erase this video's subtitles")
        raise Refusal(detail if isinstance(detail, str) else str(detail))
    r.raise_for_status()


SAY_THE_JOB_ID = "It is in the queue. Tell the user so and say its job id to them, written out: %s."


@mcp.tool()
def erase_subtitles(video_path: str, area: Union[str, List[int]] = "auto",
                    start: Optional[float] = None,
                    end: Optional[float] = None, confirm: bool = False) -> dict:
    """Rub out the subtitles BURNED INTO a video and keep the rest of the picture.

    Free and local (no Perso, no credits), but slow -- minutes per minute of
    video -- so inside the app NOTHING STARTS UNASKED: called without
    confirm=true it starts nothing and returns the plan (which file, which
    part of the frame). Relay it to the user as a question and end your reply;
    confirm=true is refused in the same reply. Only when the user's own
    message already names the file and says to go, call with confirm=true
    straight away. From a Claude outside the app it starts at this call. With several
    videos, put the whole plan (which file is erased, which is dubbed) to the
    user in one question.

    It goes in the same queue a dub does and, with confirm=true, answers at
    once with {job_id, status, area_used}. Follow it with get_job_status, which
    gives a percent, and once it says done=true call save_erased(job_id) to put
    the cleaned video under the user's Downloads folder (Downloads/<day>/<project>).

    area is where to work: "auto" (the default -- the app looks for the
    subtitles first), "bottom" or "top" (that quarter of the frame), "whole"
    (every pixel: about twice as slow, but it catches writing anywhere), or
    exact numbers [ymin, ymax, xmin, xmax]. A narrow band is faster and safer;
    writing outside it is left alone.

    start and end (seconds, both or neither) cut the video down first, so one
    call does what would otherwise be two: "cut 20-30 s and erase the subtitles
    at the bottom" is erase_subtitles(path, area="bottom", start=20, end=30),
    not cut_clip followed by this.

    This is for writing baked into the picture. Subtitles the user can turn off
    are not this; a script the actors read is get_script.
    """
    path = os.path.expanduser(video_path)
    if not os.path.isfile(path):
        raise Refusal("No such video: %s" % video_path)
    if (start is None) != (end is None):
        raise Refusal("give both start and end, or neither")
    if not confirm and not OUTSIDE:   # free, so a Claude outside starts it at this call
        where = {"auto": "where the app finds them", "whole": "anywhere in the frame",
                 "bottom": "in the bottom quarter", "top": "in the top quarter"}
        said = (where.get(area.strip().lower(), "in the area given")
                if isinstance(area, str) else "in the box you gave")
        part = "" if start is None else " from %gs to %gs" % (start, end)
        return _ask("erase_subtitles", {"needs_confirmation": True, "message": (
            "Erase the subtitles in %s%s, %s. Free on this machine, but it takes "
            "minutes per minute of video. Proceed?" % (os.path.basename(path), part, said))},
            plan="%s|%s|%s|%s" % (os.path.basename(path), area, start, end))
    _answered("erase_subtitles", "%s|%s|%s|%s" % (os.path.basename(path), area, start, end))
    band, area_used = _erase_area(path, area)
    fields = {"area": band if band == "whole" else json.dumps(band)}
    if start is not None:
        fields["trim_start"] = str(start)
        fields["trim_end"] = str(end)
    with open(path, "rb") as f:
        r = _api_post("/api/erase", data=fields,
                      files={"video": (os.path.basename(path), f, "video/mp4")},
                      timeout=600.0)
    _check_eraser(r)
    # Neither assistant said the id, of one job or of a folder's two (checklist F11 and F27, 2026-12-20).
    return {**r.json(), "area_used": area_used, "message": SAY_THE_JOB_ID % r.json().get("job_id")}


@mcp.tool()
def save_erased(job_id: str, dir: str = "") -> dict:
    """Save a finished erase job's cleaned video and return where it went.

    dir is a folder the user names; left empty it goes to Downloads/<day>/
    <project>, the folder the dub's exports use, named after the project with
    "(no subtitles)" on the end. An
    existing file is never written over. Check get_job_status says done first.
    """
    body = {"dir": dir} if dir else {}
    r = _api_post("/api/erase/%s/save" % job_id, json=body, timeout=120.0)
    _check_eraser(r)
    return r.json()


def _check_voice(r) -> None:
    """Turn a voice route's refusal into a sentence (a 409 names the model to download)."""
    if r.status_code in (404, 409, 422, 503, 507):
        raise Refusal(_dub_refusal_text(r.json().get("detail", "could not make this voice")))
    r.raise_for_status()


# One call waits under a minute, as OUTSIDE_WAIT: a CLI may cut a longer call off.
VOICE_WAIT = 45
VOICE_POLL = 1


def _wait_for_voice(job_id: str) -> None:
    """Wait while a voice job is working: the routes that place and save refuse a running job, and the
    assistant, which cannot wait between its calls, ended its reply with the save undone (checklist K15, 2026-12-20)."""
    deadline = time.monotonic() + VOICE_WAIT
    while True:
        status = _job(job_id).get("status")
        if status not in (JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.CANCELLING):
            return
        if time.monotonic() >= deadline:
            if status == JobStatus.QUEUED:
                raise Refusal("This voice job is waiting in the queue behind other work, so it is not done yet. "
                              "Tell the user it runs when its turn comes and that asking again then finishes this.")
            raise Refusal("This voice job is still working (making its lines, or taking the speech out of the "
                          "video). Nothing is wrong: call this tool again now with the same arguments, it waits again.")
        time.sleep(VOICE_POLL)


@mcp.tool()
def make_voice(text: str, language: str = "en", model: str = "supertonic", voice: str = "") -> dict:
    """Make a voice-over from written text (text to speech), with no video:
    each sentence becomes a line, spoken in one of the model's own voices.

    Free, on this machine, no confirmation needed. language is the code of the
    language the text is written in ("ko", "en", "ja" ...): nothing is
    translated. model "supertonic" is fast (voices F1-F5 female, M1-M5 male);
    "custom" is Qwen3-TTS CustomVoice, slower and higher quality (sohee is
    Korean, ono_anna Japanese, ryan and aiden English, vivian, serena,
    uncle_fu, dylan and eric Chinese: each speaks other languages too). voice
    left empty takes the model's first. This answers with a job_id as soon as
    the work is queued: put_voice_on_video and save_voice wait for it
    themselves, so call them straight after. A model that is not on this computer is
    refused with its name and size (download_model offers it).
    """
    if model.strip().lower() == "perso":
        # Perso's model takes credits, and the screen shows what it takes before Make. Here nobody would be asked.
        raise Refusal("The Perso voice model takes credits, so it is made in the app's Text to Speech screen, "
                      "which shows the price first. From here: \"supertonic\" or \"custom\", both free.")
    body = {"text": text, "language": language, "model": model}
    if voice:
        body["voice"] = voice
    r = _api_post("/api/voice", json=body, timeout=60.0)
    _check_voice(r)
    return r.json()


@mcp.tool()
def put_voice_on_video(job_id: str, video_path: str = "", starts: Optional[Dict[str, float]] = None,
                       sound: str = "") -> dict:
    """Lay a finished make_voice job onto a video, and say when each line is heard.

    Free, on this machine, no confirmation needed. video_path is a video file
    on this computer (a copy is kept with the job; the file is not touched);
    left empty the job keeps the video it has. starts maps a line number to
    the second of the video it begins at, e.g. {"1": 0.5, "3": 12}: a line
    not named stays where it was put, and one never put anywhere begins right
    after the line before it. The answer lists every
    line with its start and its length in seconds, and video_seconds: read it
    to see lines that overlap or run past the end, and move them. sound is
    what stays of the video's own sound under the voice: "background" (its
    speech taken out, music and effects kept) or "none" (all of it removed).
    It is the user's to choose and must come with video_path: when they have
    not said which, ask them before calling, in a sentence each; never choose
    for them. Left empty without a video_path the job keeps what it has.
    Taking the speech out takes a while the
    first time a video is given: the answer then has status "running" or
    "queued", and save_voice waits for it, so when the user asked for the file
    call save_voice in this same reply. Nothing is written until save_voice
    with format "mp4". The same lines can be dragged on the timeline in the
    PersoDub window.
    """
    # Asked before the video's speech is taken out, as the window asks (owner, 2026-12-21): it began without a word.
    if video_path and sound not in ("background", "none"):
        raise Refusal('Ask the user first what to keep of the video\'s own sound, then call again with sound: '
                      '"background" takes its speech out and keeps its music and effects under the new voice '
                      '(free, on this computer, takes a while on a long video); "none" removes all of its sound '
                      '(put on at once). Do not choose for them.')
    _wait_for_voice(job_id)
    body = {**({"video_path": video_path} if video_path else {}), "starts": starts or {},
            **({"sound": sound} if sound else {})}
    r = _api_post("/api/voice/%s/place" % job_id, json=body, timeout=600.0)
    _check_voice(r)
    voice = r.json()
    return {"video_seconds": voice.get("video_seconds"), "status": voice.get("status"),
            "lines": [{"line": line["n"], "start": line["start"], "seconds": line["seconds"], "text": line["text"]}
                      for line in voice["lines"]]}


@mcp.tool()
def save_voice(job_id: str, format: str = "mp3", dir: str = "", sound: str = "") -> dict:
    """Save a finished make_voice job as one file and return where it went.

    format is "mp3" or "wav" for the voice alone, or "mp4" for the job's video
    with the voice on it (put_voice_on_video first). sound is for mp4: what
    stays of the video's own sound, "background" or "none"; left empty, as
    put_voice_on_video left it.
    dir is a folder the user names; left empty it goes to
    Downloads/<day>/<project>. An existing file is never written over. A job
    still making its lines or taking the speech out of its video is waited
    for here: no need to check get_job_status first.
    """
    _wait_for_voice(job_id)
    body = {"audio": format, **({"dir": dir} if dir else {}), **({"sound": sound} if format == "mp4" and sound else {})}
    r = _api_post("/api/voice/%s/save" % job_id, json=body, timeout=120.0)
    _check_voice(r)
    return r.json()


def _screen_job() -> Optional[str]:
    """The job open in the app's window, or None when the window says nothing
    (the answer only decorates the list, so a failed one is not an error)."""
    try:
        r = _api_get("/api/outside/screen", timeout=10.0)
        r.raise_for_status()
        return r.json().get("job_id")
    except Exception:
        return None


@mcp.tool()
def list_jobs(active_only: bool = True) -> List[dict]:
    """What PersoDub is working on right now, newest first.

    Each entry carries id, kind ("dub", "erase" or "voice"), title, status, the
    target language_code and project_id: the dubbings of one video into
    several languages share one project_id (the first one's id). This is
    how "stop it", "how far along is it?" or "what is it doing?" becomes a job
    id: work the user started on the screen has an id they have never seen and
    cannot be asked for. Follow it with get_job_status for the percentage, or
    cancel_dub to stop one.

    active_only lists only what is queued, running or stopping. False lists
    the finished ones too, newest first. on_screen=true marks the job open in
    the PersoDub window.
    """
    r = _api_get("/api/dub/jobs", timeout=10.0)
    r.raise_for_status()
    body = r.json()
    jobs = body.get("jobs", body) if isinstance(body, dict) else body
    live = (JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.CANCELLING)
    on_screen = _screen_job() if OUTSIDE else None
    out = []
    for j in jobs:
        status = j.get("status") or ""
        shown = on_screen is not None and j.get("id") == on_screen
        if active_only and status not in live and not shown:
            continue
        out.append({"id": j.get("id"), "kind": j.get("kind") or "dub",
                    "title": j.get("project") or "", "status": status,
                    "language_code": j.get("language_code"),
                    "project_id": j.get("project_id") or j.get("id")})
        if shown:
            out[-1]["on_screen"] = True
    return out


NOT_THIS_TALKS = ("Nothing was cancelled. This conversation did not start that job, so \"the earlier one\" is not known "
                  "to be it: work that merely happens to be running may be somebody else's. Ask the user which job they "
                  "mean, and cancel only the one they then name. In the line now: %s.")


@mcp.tool()
def cancel_dub(job_id: str, refers_to: str) -> dict:
    """Cancel ONE job AT ONCE -- a dub or a subtitle erase: a waiting job
    leaves the line, a running one stops at its next safe point.

    refers_to is how the user's own message pointed at the job: "running" (stop
    or cancel the work going on now: "stop", "cancel it", "그만해"), "named"
    (they named the job, its file or its title) or "earlier" (they pointed back
    at something from before: "that earlier one", "the one from before",
    "아까 그거", "방금 그거"). "earlier" cancels only a job this conversation
    itself started: for any other job NOTHING is cancelled and the answer lists
    what is in the line, so ask the user which one they mean. Never pass
    "running" or "named" to get around that.

    Never ask the user to confirm first -- "cancel it" IS the confirmation,
    and a cancel is urgent (asking again meant the job sometimes finished
    before the user could answer). A job that already ended
    (done/on_perso/error/cancelled) has nothing left to stop. Job ids come from
    queue_dub, erase_subtitles and list_jobs -- and list_jobs is the one to
    use when the user says "stop it" about work they started on the screen,
    whose id they have never seen.
    """
    said = (refers_to or "").strip().lower()
    if said not in ("running", "named", "earlier"):
        raise Refusal('refers_to must be "running", "named" or "earlier"')
    job = _job(job_id)
    status = job.get("status")
    if status in (JobStatus.DONE, JobStatus.ON_PERSO, JobStatus.ERROR, JobStatus.CANCELLED):
        raise Refusal("nothing to cancel: this job is already %s" % status)
    if said == "earlier" and not _is_mine(job_id):
        # A new conversation cancelled another assistant's running erase for "that earlier one" (checklist F55, 2026-12-19).
        raise Refusal(NOT_THIS_TALKS % (", ".join(
            "%s (%s, %s, id %s)" % (j["title"] or "untitled", j["kind"], j["status"], j["id"])
            for j in list_jobs()) or "nothing"))
    r = _api_post("/api/dub/jobs/%s/cancel" % job_id, timeout=30.0)
    if r.status_code in (404, 409):
        detail = r.json().get("detail", "cannot cancel this job")
        raise Refusal(detail if isinstance(detail, str) else str(detail))
    r.raise_for_status()
    return r.json()


@mcp.tool()
def resume_dub(job_id: str, translator: str = "") -> dict:
    """Carry on a free dubbing that stopped part-way (ChatGPT's usage limit, a
    missing model, out of memory) from the step that stopped, as Resume in the
    window does: what is already made is kept. queue_dub starts from the top.

    translator picks another translator for the rest when the user names one
    or the dub's own cannot run: the free ones, "chatgpt", "hunyuan" or "gemma"
    ("gemini" spends the user's quota and is refused here).
    Only a stopped (failed or cancelled) free dubbing can be resumed, and no
    credits are spent: a Perso dubbing, or one with a step that spends credits,
    is refused, and queue_dub asks the user about it. Returns {"job_id", "status"}.
    """
    translator = _translator_named(translator)
    job = _job(job_id)
    # The engines the job was made with, judged as queue_dub judges a plan.
    cloud_stages, spends = _paid_choices(job.get("dub_mode") or "local", job.get("stt_engine") or "",
                                         job.get("separation") or "", translator or job.get("translator") or "")
    if job.get("dub_mode") == "perso" or cloud_stages:
        raise Refusal("Resuming this job would spend credits. Use queue_dub with its job_id, which asks the user first.")
    if spends:
        raise Refusal("Resuming this job would use the user's %s. Use queue_dub with its job_id, which asks the user first." % spends)
    if translator and translator == job.get("translator"):
        # The route's "Cannot resume with translator: hunyuan" gave no reason, and Claude guessed one (checklist J110).
        raise Refusal("This dubbing's translator is already %s. Call resume_dub without translator to carry on with it."
                      % TRANSLATORS[translator].label)
    r = _api_post("/api/dub/jobs/%s/resume" % job_id,
                  json={"translator": translator} if translator else {}, timeout=30.0)
    if r.status_code in (404, 409, 422, 507):
        raise Refusal(_dub_refusal_text(r.json().get("detail", "cannot resume this job")))
    r.raise_for_status()
    return {"job_id": job_id, "status": JobStatus.QUEUED}


@mcp.tool()
def burn_subtitles(video_path: str, srt_path: str = "", preset: str = "clean") -> dict:
    """Lay subtitles onto a video file as a NEW video beside it.

    Free, on this machine, no confirmation needed. srt_path names the subtitle
    file; left empty, the .srt sitting next to the video with the video's own
    name is used (extract_subtitles leaves one exactly there -- if neither
    exists, offer to extract subtitles first). preset picks the look, one of
    twelve: clean (white, outlined -- the default), bold-punch (huge,
    shouted), sticker (white on a dark chip), neon-yellow (bold yellow),
    soft-card (dark on a pale card), rainbow (a colour per word), broadcast,
    streaming, lower-bar (news-style band), neon (cyan glow), black-box or
    white-box (solid grounds that cover whatever sits under them). When the
    user names no style use clean and mention the others exist. The original
    video is never touched.
    """
    r = _api_post("/api/subtitles/burn",
                  json={"video_path": video_path, "srt_path": srt_path,
                        "preset": preset},
                  timeout=1800.0)
    if r.status_code in (404, 422, 503):
        detail = r.json().get("detail", "could not subtitle this video")
        raise Refusal(detail if isinstance(detail, str) else str(detail))
    r.raise_for_status()
    return r.json()


@mcp.tool()
def sign_in_chatgpt() -> dict:
    """Open the ChatGPT sign-in page in the user's browser: ChatGPT is the
    default translator of a free dubbing and needs the user's own ChatGPT sign-in.

    Call it when a dub or a re-translation is refused for the ChatGPT sign-in,
    or the user asks. If ChatGPT is already signed in it says so and starts
    nothing. Otherwise ask the user to sign in on the page that opened and tell
    you when they are done, then call it again to check. The user can instead
    pick another translator ("hunyuan", "gemma" or "gemini").
    """
    if not OUTSIDE:
        raise Refusal("Inside the app the user signs in themselves: Sign in with ChatGPT in Settings.")
    # The app answers "not known yet" to the first ask after a sign-in began; posting then would open a second page.
    for ask in range(CHATGPT_ASKS):
        if ask:
            time.sleep(OUTSIDE_POLL)
        agents = _api_get("/api/agent/status", params={"login": 1}, timeout=15.0).json()["agents"]
        row = next(a for a in agents if a["id"] == "chatgpt")
        if row["logged_in"] is not None or row.get("signing_in"):
            break
    else:
        raise Refusal("Could not tell whether ChatGPT is signed in. Call this again in a moment.")
    if row["logged_in"]:
        return {"state": "signed_in", "message": "ChatGPT is already signed in. Nothing to do."}
    if row.get("signing_in"):   # posting the login again would end the one the user is in
        return {"state": "waiting", "message": "The ChatGPT sign-in page is still open in the user's browser. "
                "Ask them to finish there and tell you; then call this again."}
    r = _api_post("/api/agent/login", json={"agent": "chatgpt"}, timeout=180.0)
    if r.status_code in (404, 409, 500, 502):
        raise Refusal(r.json().get("detail", "the ChatGPT sign-in could not be started"))
    r.raise_for_status()
    return {"state": "opened", "message": "A ChatGPT sign-in page opened in the user's browser. Ask them to sign in "
            "there and tell you when they are done; then call this again to check."}


def _perso_spaces() -> List[dict]:
    r = _api_get("/api/perso/spaces", timeout=30.0)
    if r.status_code in (409, 502):
        raise Refusal(r.json().get("detail", "could not list the Perso workspaces"))
    r.raise_for_status()
    return r.json()["spaces"]


@mcp.tool()
def list_perso_workspaces() -> List[dict]:
    """The Perso workspaces the saved Perso key can work in: seq (the number
    set_perso_workspace takes), name, tier (the plan) and credits (its balance),
    and chosen: true for the one paid work uses now. Call it when a paid dubbing,
    Perso transcription or a Perso dub's script is refused for the missing
    workspace, then put the list to the user and ask which one.
    """
    if not OUTSIDE:
        raise Refusal("Inside the app the user picks the workspace themselves: Perso workspace in Settings.")
    spaces = _perso_spaces()
    r = _api_get("/api/settings", timeout=10.0)
    r.raise_for_status()
    chosen = str(r.json().get("perso_space_seq") or "")
    # With one workspace and none saved the app uses that one by itself (app/api/_launch.py).
    return [{**s, "chosen": str(s["seq"]) == chosen or (not chosen and len(spaces) == 1)} for s in spaces]


@mcp.tool()
def set_perso_workspace(workspace: int, confirm: bool = False) -> dict:
    """Choose the Perso workspace (a seq from list_perso_workspaces) whose
    credits every paid dubbing and Perso transcription from now on uses. Never
    choose one the user did not name. Without confirm it saves nothing: put the
    workspace to the user, end your reply, and call again with confirm=true only
    after their next message says yes.
    """
    if not OUTSIDE:
        raise Refusal("Inside the app the user picks the workspace themselves: Perso workspace in Settings.")
    spaces = _perso_spaces()
    found = next((s for s in spaces if s["seq"] == workspace), None)
    if found is None:
        raise Refusal("No Perso workspace %s. The workspaces are: %s." % (
            workspace, ", ".join("%s (%s)" % (s["seq"], s["name"]) for s in spaces)))
    plan = str(workspace)
    credits = found.get("credits")
    what = "%s (plan %s, %s)" % (found["name"], found.get("tier"), "credits unknown" if credits is None else "%s credits" % credits)
    if not confirm:
        return _ask("set_perso_workspace", {"needs_confirmation": True, "message": (
            "Nothing is saved yet. This makes %s the Perso workspace whose credits every paid dubbing "
            "and Perso transcription uses from now on." % what)}, plan=plan)
    # Unlike other free work, a save never goes through on a plan nobody put: the choice decides whose credits are spent.
    put = _outside_put.get(("set_perso_workspace", plan))
    if put is None or _clock() - put >= OUTSIDE_ASK_TTL:
        _outside_put.pop(("set_perso_workspace", plan), None)
        raise Refusal("Put workspace %s to the user first: call set_perso_workspace(%s) without confirm, tell them its "
                      "name, plan and credits, and confirm only after their next message says yes." % (workspace, workspace))
    _answered("set_perso_workspace", plan)
    r = _api_post("/api/settings", json={"perso_space_seq": plan}, timeout=10.0)
    if 400 <= r.status_code < 500:
        raise Refusal(r.json().get("detail", "could not save the workspace"))
    r.raise_for_status()
    return {"perso_space_seq": workspace, "message": "Paid work now uses the Perso workspace %s." % what}


if __name__ == "__main__":
    mcp.run(transport="stdio")
