"""The approval ledger for a user's own Claude reaching the app's tools.

Work that spends credits, and a model download, is approved by a press in the
app's window, or, while the Settings switch is on (it is, until turned off), by a yes passed on
from the chat after a gap (CHAT_GAP): such an ask has no card in the window while
the switch stays on, and is void once it is off. The tool server posts an ask, the
page lists the waiting ones that are not the chat's and answers them, and the tool
server takes the answer exactly once. The ledger
lives in this process only: closing the app drops every ask, which is right.
Expired asks, and chat asks once the switch is off, are dropped whenever the ledger
is read or written; no timer.

A pack (a program only the desktop app installs) approved from outside is kept
apart too: the page installs it and says how it went, which the tool server reads.
"""
import contextlib
import glob
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StrictBool, field_validator

from app import models, settings_env
from app.agents import base as agent_base
from app.api import downloads as downloads_api
from app.api._launch import CLIENTS, outside_client
from app.i18n import t
from app.report_mask import mask_text

logger = logging.getLogger("persodub.api.outside")

router = APIRouter()

ASK_TTL = 600.0     # seconds an ask, and its approval, stays alive
SCREEN_TTL = 10.0   # the page reports its open job every 3 s; older than this is unknown
CHAT_GAP = 5.0      # seconds: a yes in the chat sooner than this after the question was not a person's
PACK_TTL = 3600.0      # seconds a pack install is remembered since its last move, or a waiting one since the page last listed it
PACK_REASON = 300      # characters of a failed install's reason (ui/src/outsideAsks.mjs cuts to the same)
TOOLS = {"queue_dub", "proofread_dub", "change_speaker", "extract_subtitles",
         "set_default", "download_model"}

# (tool, plan) -> the ask, oldest first. state: waiting | approved | declined | started (a download the page started).
_asks: dict = {}
_screen = {"job": None, "at": None}
# pack id -> {"state": waiting | installing | failed, "reason", "at"}: approved already, so no money and no ask in it.
_packs: dict = {}
# Asks approved in the chat since the page last read; the page shows each once.
_chat_approved: list = []
# Tool calls noted since the page last read, oldest first; the page takes them all each time.
_used: list = []
# The handlers run on a thread pool and the page and the tool server poll at once.
_lock = threading.Lock()


class _Plan(BaseModel):
    tool: str
    plan: str

    @field_validator("tool")
    @classmethod
    def _known_tool(cls, v):
        if v not in TOOLS:
            raise ValueError("unknown tool")
        return v

    @field_validator("plan")
    @classmethod
    def _limit_plan(cls, v):
        if len(v) > 500:  # a cut plan could match an approval for a plan the user never saw
            raise ValueError("plan too long")
        return v


class AskRequest(_Plan):
    name: str = ""
    language: str = ""
    credits: Optional[float] = None
    balance: Optional[float] = None
    gb: Optional[float] = None

    @field_validator("name")
    @classmethod
    def _cut_name(cls, v):
        return v[:200]


class AnswerRequest(BaseModel):
    approve: bool


def chat_approval_on() -> bool:
    """The user's Settings choice, read from the saved file every time it is asked.
    A file that cannot be read is an answer of no; a missing or empty one is yes (Connect is the allow)."""
    try:
        return settings_env.read_outside_chat_approval()
    except (OSError, ValueError):
        return False


def _sweep():
    now = time.monotonic()
    for key in [k for k, a in _asks.items() if now - a["at"] > ASK_TTL]:
        del _asks[key]
    # A chat ask was answered in the chat, never in the window: once the switch is off nobody is asking it, so no card may open for it.
    if any(a["chat"] and a["state"] == "waiting" for a in _asks.values()) and not chat_approval_on():
        for key in [k for k, a in _asks.items() if a["chat"] and a["state"] == "waiting"]:
            del _asks[key]


def _sweep_packs():
    now = time.monotonic()
    for pid in [k for k, p in _packs.items() if now - p["at"] > PACK_TTL]:
        del _packs[pid]


def _who(entry) -> dict:
    """Which Claude put it, as the request said (app/main.py); nothing when no header did."""
    return {"client": entry["client"]} if entry.get("client") else {}


def _amount(ask) -> str:
    """The log's amount: credits or gigabytes as the ask carried them, never a name or a plan."""
    return (" credits=%s" % ask["credits"] if ask["credits"] is not None
            else " gb=%s" % ask["gb"] if ask["gb"] is not None else "")


@router.post("/api/outside/asks")
def post_ask(body: AskRequest):
    with _lock:
        _sweep()
        key = (body.tool, body.plan)
        _asks.pop(key, None)
        ask = {"id": uuid.uuid4().hex, "tool": body.tool, "plan": body.plan, "name": body.name,
               "language": body.language, "credits": body.credits, "balance": body.balance,
               "gb": body.gb, "state": "waiting", "at": time.monotonic(),
               # Kept: turning it on later does not reach an ask already put.
               "chat": chat_approval_on(), "client": outside_client.get()}
        _asks[key] = ask
    logger.info("OUTSIDE ASK %s", body.tool)
    # The word on the card's yes-button, in the app's language, for the tool to name.
    return {"id": ask["id"], "chat": ask["chat"],
            "button": t("Download") if body.tool == "download_model" else t("Approve")}


@router.post("/api/outside/asks/take")
def take_ask(body: _Plan):
    with _lock:
        _sweep()
        key = (body.tool, body.plan)
        ask = _asks.get(key)
        if ask is None:
            return {"state": "none"}
        if ask["state"] == "waiting" and ask["chat"] and chat_approval_on():
            if time.monotonic() - ask["at"] < CHAT_GAP:
                return {"state": "early"}
            del _asks[key]   # used up in the same locked step that hands it to the page
            _chat_approved.append({**{k: ask[k] for k in ("id", "tool", "name", "language", "credits", "gb")}, **_who(ask)})
            del _chat_approved[:-20]
            logger.info("OUTSIDE ANSWER %s chat%s", ask["tool"], _amount(ask))
            return {"state": "approved"}
        if ask["state"] != "waiting":
            del _asks[key]
        return {"state": ask["state"]}


@router.post("/api/outside/asks/withdraw")
def withdraw_asks(body: _Plan):
    """Free work on a video started, so the paid questions still waiting about it are void."""
    with _lock:
        _sweep()
        # An empty plan is no video: it must not match every ask.
        gone = [k for k, a in _asks.items() if body.plan and k[0] == body.tool and a["state"] == "waiting"
                and (k[1] == body.plan or k[1].startswith(body.plan + "|"))]
        for k in gone:
            del _asks[k]
    if gone:
        logger.info("OUTSIDE WITHDRAW %s %d", body.tool, len(gone))
    return {"withdrawn": len(gone)}


def _fetched_videos() -> list:
    """The links a user's Claude fetched that are here now, each handed to the page once: the page keeps
    it as a Draft card on Home, where a link pasted on the screen is (checklist J108). One that failed is dropped."""
    here = []
    for did in sorted(downloads_api.fetched_outside):
        d = downloads_api.download_store.get(did)
        if d is None or d.status in ("ready", "failed"):
            downloads_api.fetched_outside.discard(did)
        if d is not None and d.status == "ready":
            here.append({"id": d.id, "title": d.title, "duration_sec": d.duration_sec})
    return here


@router.get("/api/outside/page")
def page(job: str = ""):
    shown = ("id", "tool", "plan", "name", "language", "credits", "balance", "gb")
    with _lock:
        _sweep()
        _screen["job"] = job if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", job) else None
        _screen["at"] = time.monotonic()
        chat = chat_approval_on()
        approved = list(_chat_approved)
        _chat_approved.clear()
        noted = list(_used)
        _used.clear()
        _sweep_packs()
        for p in _packs.values():
            if p["state"] == "waiting":
                p["at"] = time.monotonic()   # waiting behind another install, one at a time: not expired while the page is here
        return {"asks": [{**{k: a[k] for k in shown}, **_who(a)} for a in _asks.values()
                         if a["state"] == "waiting" and not (a["chat"] and chat)],
                "chat_approved": approved,
                "used": noted,
                "videos": _fetched_videos(),
                "packs": [pid for pid, p in _packs.items() if p["state"] == "waiting"]}


@router.post("/api/outside/asks/{aid}/answer")
def answer_ask(aid: str, body: AnswerRequest):
    with _lock:
        _sweep()
        ask = next((a for a in _asks.values() if a["id"] == aid and a["state"] == "waiting"), None)
        if ask is None:
            raise HTTPException(404, "That request is gone.")
        if body.approve and ask["tool"] == "download_model":
            # The page started this download itself: the one take after it says so (never "approved", which would start it again), then it is gone.
            ask["state"] = "started"
        else:
            ask["state"] = "approved" if body.approve else "declined"
    logger.info("OUTSIDE ANSWER %s %s%s", ask["tool"], "approve" if body.approve else "decline", _amount(ask))
    return {"ok": True}


class PackRequest(BaseModel):
    id: str

    @field_validator("id")
    @classmethod
    def _a_pack_row(cls, v):
        entry = models.find(v)
        if not entry or entry["role"] != "pack":
            raise ValueError("not a pack")
        return v


class PackResult(BaseModel):
    state: Literal["installing", "done", "failed"]
    reason: str = Field("", max_length=PACK_REASON)


# What a pack install may move to, from where. done is forgotten, not kept.
_PACK_MOVES = {"waiting": {"installing", "failed"}, "installing": {"done", "failed"}}


@router.post("/api/outside/packs")
def post_pack(body: PackRequest):
    """A pack the user approved (in the chat, or on the card): the page installs it on its next poll."""
    with _lock:
        _sweep_packs()
        pack = _packs.get(body.id)
        if pack is not None and pack["state"] != "failed":
            return {"state": pack["state"]}
        _packs[body.id] = {"state": "waiting", "reason": "", "at": time.monotonic()}
    logger.info("OUTSIDE PACK waiting %s", body.id)
    return {"state": "waiting"}


@router.get("/api/outside/packs/{pid}")
def pack_state(pid: str, peek: bool = False):
    """How a pack install asked for from outside stands. A failure is told once, then forgotten (unless peek)."""
    with _lock:
        _sweep_packs()
        pack = _packs.get(pid)
        if pack is None:
            return {"state": "none", "reason": ""}
        if pack["state"] == "failed" and not peek:
            del _packs[pid]
        return {"state": pack["state"], "reason": pack["reason"]}


@router.post("/api/outside/packs/{pid}/result")
def pack_result(pid: str, body: PackResult):
    # Masked here, at collection: an installer's reason can carry a path.
    reason = mask_text(body.reason, os.path.expanduser("~"), models.kit_dir())[:PACK_REASON] if body.reason else ""
    with _lock:
        _sweep_packs()
        pack = _packs.get(pid)
        if pack is None:
            raise HTTPException(404, "That pack install is gone.")
        if body.state not in _PACK_MOVES.get(pack["state"], ()):
            raise HTTPException(409, "That pack install is already %s." % pack["state"])
        if body.state == "done":
            del _packs[pid]
        else:
            pack.update(state=body.state, reason=reason, at=time.monotonic())
    logger.info("OUTSIDE PACK %s %s", body.state, pid)
    return {"ok": True}


@router.get("/api/outside/screen")
def screen():
    with _lock:
        fresh = _screen["at"] is not None and time.monotonic() - _screen["at"] <= SCREEN_TTL
        return {"job_id": _screen["job"] if fresh else None}


# --- the Connect buttons: this app's tool server, told to the user's own Claude ---------

CLI_TIMEOUT = 30.0      # a CLI call that changes something
STATUS_TIMEOUT = 10.0   # the status call is made whenever Settings opens
SETTINGS_FILE = "claude_desktop_config.json"
# The name the tool server goes under in the person's Claude, and the launcher's folder and the backup's ending
# with it: this app's alone (owner, 2026-12-28). An entry under any other name, the plain "persodub" among them,
# is somebody else's: it is never read, changed or removed.
SERVER_NAME = "persodub-opensource"
BACKUP_FILE = SETTINGS_FILE + ".%s-backup" % SERVER_NAME


class DidRequest(BaseModel):
    tool: Literal["edit_script_line", "export_script"]


@router.post("/api/outside/did")
def did(body: DidRequest):
    """A tool that changed something without asking the app says so, so the log carries it. The tool's name only."""
    logger.info("OUTSIDE DID %s", body.tool)
    return {"ok": True}


class UsedRequest(BaseModel):
    tool: str = Field(pattern=r"^[a-z_]{1,40}$")
    client: Literal[CLIENTS]   # the four words of app/api/_launch.py
    ok: StrictBool
    what: Optional[str] = Field(None, pattern=r"^[a-z0-9][a-z0-9_.-]{0,31}$")   # the fixed choice the call named, one short word


@router.post("/api/outside/used")
def used(body: UsedRequest):
    """A tool call a user's Claude made, noted for the page. The tool's name, which Claude, whether it worked and
    the fixed choice it named, if any: nothing else of what it was given."""
    (logger.info if body.ok else logger.warning)(
        "OUTSIDE TOOL %s %s %s%s", body.tool, body.client, "ok" if body.ok else "failed", " " + body.what if body.what else "")
    with _lock:
        _used.append(body.model_dump(exclude_none=True))
        del _used[:-500]   # shortcut: the page takes these every 3 s, so 500 only fills if it is not open; the oldest go, upgrade if a count of calls must be exact
    return {"ok": True}


class ConnectRequest(BaseModel):
    client: Literal["claude_code", "claude_desktop"]


def _direct_entry() -> dict:
    """The tool server's start as this PC knows it: the Python, the repo and the kit, all different on every PC."""
    env = {
        "PERSODUB_OUTSIDE": "1",
        # -m needs the repo on the path; same as agents/base.py write_mcp_config.
        "PYTHONPATH": os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    }
    if os.environ.get("PERSODUB_KIT_DIR"):
        env["PERSODUB_KIT_DIR"] = os.environ["PERSODUB_KIT_DIR"]
    if os.environ.get("PERSODUB_BIN_DIR"):   # ffmpeg and ffprobe: Claude's PATH does not hold the kit's
        env["PERSODUB_BIN_DIR"] = os.environ["PERSODUB_BIN_DIR"]
    if os.environ.get("PERSODUB_APP_PATH"):   # the installed app, which the tool server opens when it is closed
        env["PERSODUB_APP_PATH"] = os.environ["PERSODUB_APP_PATH"]
    return {"command": sys.executable, "args": ["-m", "app.mcp_server"], "env": env}


def _system() -> str:
    return {"darwin": "mac", "win32": "windows"}.get(sys.platform, "other")


_BATCH_CODEC = "oem"   # what cmd reads a batch file in; only Windows has it, a test on another system swaps it


# A folder of this app's alone (owner, 2026-12-28), so the launcher in it is only ever this app's.
LAUNCHER_FOLDER = "." + SERVER_NAME


def launcher_path() -> str:
    return os.path.join(os.path.expanduser("~"), LAUNCHER_FOLDER, "mcp.cmd" if _system() == "windows" else "mcp")


def launcher_text() -> str:
    """The small program that starts the tool server exactly as _direct_entry() says, standard input and output passed straight through.
    ValueError when a value cannot sit in it."""
    entry = _direct_entry()
    if not entry["command"]:   # sys.executable is None or empty when Python cannot say where it is
        raise ValueError("no python to start")
    values = {**entry["env"], "": entry["command"]}
    if any("\n" in v or "\r" in v for v in values.values()):
        raise ValueError("a line break in a value")
    note = "PersoDub rewrites this file each time it starts."
    args = " ".join(entry["args"])
    if _system() == "windows":
        if any('"' in v for v in values.values()):
            raise ValueError("a quote in a value")
        lines = ["@echo off", "rem " + note] + ['set "%s=%s"' % (k, v.replace("%", "%%")) for k, v in entry["env"].items()]
        lines.append('"%s" %s' % (entry["command"].replace("%", "%%"), args))
        return "\r\n".join(lines) + "\r\n"

    def quote(v):
        return "'" + v.replace("'", "'\\''") + "'"
    lines = ["#!/bin/sh", "# " + note] + ["export %s=%s" % (k, quote(v)) for k, v in entry["env"].items()]
    lines.append("exec %s %s" % (quote(entry["command"]), args))
    return "\n".join(lines) + "\n"


def _launcher_bytes():
    """launcher_text() as the file holds it, or None when it cannot be written."""
    try:
        return launcher_text().encode(_BATCH_CODEC if _system() == "windows" else "utf-8")
    except (ValueError, LookupError):   # a line break or quote above, a letter the batch codec lacks, or no such codec here
        return None


def _launcher_in_use() -> bool:
    """The file is there, can be run, and holds exactly what this process would write."""
    data = _launcher_bytes()
    try:
        with open(launcher_path(), "rb") as f:
            return data is not None and f.read() == data and os.access(launcher_path(), os.X_OK)
    except OSError:
        return False


def write_launcher() -> bool:
    """Put the launcher in its fixed place, unless it already holds the same text. False, never an error, when it cannot be."""
    path, tmp = launcher_path(), None
    try:
        data = _launcher_bytes()
        if data is None:
            raise ValueError
        if _launcher_in_use():
            return True
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix="mcp.", suffix=".tmp")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, 0o755)
        os.replace(tmp, path)
        return True
    except (OSError, ValueError):
        if tmp and os.path.exists(tmp):
            with contextlib.suppress(OSError):
                os.unlink(tmp)
        logger.warning("OUTSIDE LAUNCHER could not be written")   # no path: it is under the person's home folder
        return False


def server_entry() -> dict:
    """How Claude starts this app's tool server. It carries no address of the
    app: the tool server finds the running app by itself. Once the launcher is in
    its fixed place Claude is told only that place, the same on every PC; where it
    could not be written the full entry goes in, as before."""
    if _launcher_in_use():
        path = launcher_path()
        return {"command": "cmd", "args": ["/c", path], "env": {}} if _system() == "windows" else {"command": path, "args": [], "env": {}}
    return _direct_entry()


def desktop_config_paths() -> list:
    """claude_desktop_config.json inside every Claude settings folder on this computer."""
    system = _system()
    if system == "mac":
        folders = [os.path.join(os.path.expanduser("~"), "Library", "Application Support", "Claude")]
    elif system == "windows":
        # The installer build reads %APPDATA%\Claude; the Store build reads Claude-Data\claude_<publisher id>.
        appdata, local = os.environ.get("APPDATA"), os.environ.get("LOCALAPPDATA")
        folders = [os.path.join(appdata, "Claude")] if appdata else []
        if local:
            folders += sorted(glob.glob(os.path.join(glob.escape(local), "Claude-Data", "claude_*")))
    else:
        folders = []
    return [os.path.join(f, SETTINGS_FILE) for f in folders if os.path.isdir(f)]


def _claude(*args, input=None, timeout=CLI_TIMEOUT):
    """Run `claude <args>`; the caller handles OSError and TimeoutExpired. The
    server entry goes in on stdin: a Windows .cmd shell mangles quotes on a command line."""
    return subprocess.run([agent_base.find_cli("claude"), *args], input=input,
                          **({} if input is not None else {"stdin": subprocess.DEVNULL}),
                          capture_output=True, text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def _last_line(r) -> str:
    """The CLI's last non-empty output line, cut, with the home folder left out of it."""
    lines = [ln.strip() for ln in ((r.stdout or "") + "\n" + (r.stderr or "")).splitlines() if ln.strip()]
    home = os.path.expanduser("~")
    # Node prints a Windows path with its backslashes doubled.
    forms = {home, home.replace("\\", "/"), home.replace("/", "\\"), home.replace("\\", "\\\\")}
    line = re.sub("|".join(re.escape(h) for h in sorted(forms, key=len, reverse=True)), "~", lines[-1] if lines else "", flags=re.I)
    return line[:200] or t("Claude Code did not accept it.")


def _read_settings(path: str):
    """The file's JSON object, or None when there is no file yet."""
    if not os.path.exists(path):
        return None
    try:
        with open(path, encoding="utf-8-sig") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = None
    if not isinstance(data, dict) or not isinstance(data.get("mcpServers", {}), dict):
        raise HTTPException(500, t("Claude's settings file could not be read, so nothing was changed."))
    return data


def _write_settings(path: str, data: dict):
    # A link (a dotfiles repo) stays a link: the temp file and the swap are on the file it points at.
    real = os.path.realpath(path)
    backup = os.path.join(os.path.dirname(path), BACKUP_FILE)
    tmp = None
    try:
        if os.path.exists(real) and not os.path.exists(backup):
            shutil.copy2(real, backup)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(real), prefix=SETTINGS_FILE + ".", suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
        if os.path.exists(real):
            shutil.copymode(real, tmp)
        os.replace(tmp, real)
    except (OSError, ValueError):   # a lone surrogate in the user's JSON fails json.dump mid-write
        if tmp and os.path.exists(tmp):
            with contextlib.suppress(OSError):
                os.unlink(tmp)
        raise HTTPException(500, t("Claude's settings file could not be saved."))


def _connect_desktop():
    paths = desktop_config_paths()
    if not paths:
        raise HTTPException(503, t("Not installed on this computer"))
    # Every file is read before the first is written: one that cannot be read stops them all.
    files = [(p, _read_settings(p) or {}) for p in paths]
    for path, data in files:
        data.setdefault("mcpServers", {})[SERVER_NAME] = server_entry()
        _write_settings(path, data)


def _connect_code():
    if not agent_base.find_cli("claude"):
        raise HTTPException(503, t("Not installed on this computer"))
    with contextlib.suppress(OSError, subprocess.SubprocessError):   # nothing to remove is the usual case
        _claude("mcp", "remove", "--scope", "user", SERVER_NAME)
    entry = server_entry()
    try:
        r = _claude("mcp", "add-json", "--scope", "user", SERVER_NAME, "-", input=json.dumps(entry))
        if r.returncode != 0:
            # Older Claude Code (2.1.322) does not read "-" from standard input: give it the same entry as options.
            env = [a for k, v in entry["env"].items() for a in ("-e", "%s=%s" % (k, v))]
            r = _claude("mcp", "add", "--scope", "user", SERVER_NAME, *env, "--", entry["command"], *entry["args"])
    except subprocess.TimeoutExpired:
        raise HTTPException(500, t("Claude Code did not answer."))
    except OSError:
        raise HTTPException(500, t("Claude Code did not accept it."))
    if r.returncode != 0:
        raise HTTPException(500, _last_line(r))


def _desktop_connected(paths: list) -> bool:
    try:
        return bool(paths) and all(
            ((_read_settings(p) or {}).get("mcpServers") or {}).get(SERVER_NAME) == server_entry() for p in paths)
    except HTTPException:
        return False


def _code_connected() -> bool:
    try:
        return _claude("mcp", "get", SERVER_NAME, timeout=STATUS_TIMEOUT).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


@router.get("/api/outside/connect")
def connect_status():
    paths = desktop_config_paths()
    code = bool(agent_base.find_cli("claude"))
    return {"claude_code": {"installed": code, "connected": code and _code_connected()},
            "claude_desktop": {"installed": bool(paths), "connected": _desktop_connected(paths)},
            "system": _system(),
            # shortcut: the Mac line assumes the launcher's usual place under the home folder; the Windows one carries the real path
            # (no %USERPROFILE%, which PowerShell does not expand), in double quotes both shells hand on whole
            "command": None if not _launcher_in_use() else (
                'claude mcp add --scope user %s -- cmd /c "%s"' % (SERVER_NAME, launcher_path()) if _system() == "windows"
                else "claude mcp add --scope user %s -- ~/%s/mcp" % (SERVER_NAME, LAUNCHER_FOLDER))}


@router.post("/api/outside/connect")
def connect(body: ConnectRequest):
    write_launcher()   # a failure is logged there; server_entry() then gives the full entry
    try:
        (_connect_code if body.client == "claude_code" else _connect_desktop)()
    except HTTPException as e:
        logger.warning("OUTSIDE CONNECT %s failed http=%s", body.client, e.status_code)   # not the reason: it can quote the CLI's words and paths
        raise
    logger.info("OUTSIDE CONNECT %s ok", body.client)
    return {"connected": True}
