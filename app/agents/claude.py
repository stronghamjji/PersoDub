"""Claude Code's stream-json dialect -> our five events.

Recorded shapes (2026-08-24, `claude -p --output-format stream-json --verbose`):

    {"type":"system","subtype":"init","model":...}
    {"type":"assistant","message":{"content":[{"type":"text"|"tool_use",...}]}}
    {"type":"user","message":{"content":[{"type":"tool_result",...}]}}
    {"type":"stream_event","event":{"delta":{"text":...}}}   (--include-partial-messages)
    {"type":"result","result":...}

translate() is a pure function so it can be tested against recorded lines
without a CLI installed -- see tests/test_agents_claude.py.
"""
from typing import List, Optional

from app.agents import base

# What each handle is called on screen. The agent reaches our script tools
# through MCP, which prefixes them with the server name. This table is also
# the --allowedTools list: a tool the server offers but this table lacks is
# one Claude asks permission for, and headless there is nobody to answer
# (list_jobs and six others sat unreachable from 2026-09-04 to 0.6.5).
TOOL_LABELS = {
    "get_script": "Reading the script",
    "edit_script_line": "Rewriting a line",
    "check_fit": "Checking the timing",
    "export_script": "Exporting the script",
    "get_job_status": "Checking progress",
    "remake_voices": "Remaking the changed voices",
    "remake_line_voice": "Remaking this line",
    "retranslate_lines": "Translating again",
    "proofread_dub": "Redoing every line with Perso",
    "change_speaker": "Changing the speaker",
    "extract_subtitles": "Extracting subtitles",
    "cut_clip": "Cutting a clip",
    "list_videos": "Looking through a folder",
    "queue_dub": "Queueing dubbing",
    # It cancels an erase as well as a dub (app/mcp_server.py cancel_dub).
    "cancel_dub": "Cancelling…",
    "resume_dub": "Resuming the dubbing",
    "burn_subtitles": "Subtitling a video",
    "list_jobs": "Checking what is running",
    "get_setup": "Reading the setup",
    "set_default": "Changing a default",
    "download_model": "Offering a download",
    "download_video": "Downloading a video",
    "erase_subtitles": "Erasing subtitles",
    "save_erased": "Saving the erased video",
    "make_voice": "Making a voice",
    "put_voice_on_video": "Putting the voice on the video",
    "save_voice": "Saving the voice",
}

MCP_PREFIX = "mcp__persodub__"


def _tool_name(raw: str) -> str:
    return raw[len(MCP_PREFIX):] if raw.startswith(MCP_PREFIX) else raw


def line_arg(args) -> Optional[int]:
    """Which script line this tool call names, when it names one.

    Every tool that works on one line takes it as `line` (see app/mcp_server.py).
    The panel puts a run of calls to the same tool in a single chip and lists the
    lines, so twenty rewritten lines read as one step rather than twenty. A tool
    that names no line -- get_script, remake_voices -- simply has none, and this
    is shared with the other backends so the chip says the same thing whichever
    CLI is behind it.
    """
    if not isinstance(args, dict):
        return None
    line = args.get("line")
    # bool is an int in Python, and True is not line 1.
    if isinstance(line, bool) or not isinstance(line, int):
        return None
    return line


def model_arg(tool: str, args) -> Optional[str]:
    """The model a download_model call offers, so the page can put its button up."""
    if tool != "download_model" or not isinstance(args, dict):
        return None
    mid = args.get("model_id")
    return mid if isinstance(mid, str) and mid else None


def label_of(tool: str, args) -> str:
    """What one call is called on screen: its TOOL_LABELS entry, except a call
    without confirm that only puts the plan to the user and starts nothing.
    It said "Queueing dubbing" for a question about credits (2026-11-23), and
    "Erasing subtitles" or "Extracting subtitles" for a plan (F-1, P-7, 2026-11-29)."""
    args = args if isinstance(args, dict) else {}
    if not args.get("confirm"):
        if tool == "queue_dub" or (tool == "extract_subtitles" and args.get("engine") == "perso"):
            return "Checking the estimate"
        if tool == "erase_subtitles":
            return "Checking…"
    return TOOL_LABELS.get(tool, "Running %s" % tool)


def translate(event: dict) -> List[dict]:
    """One line of Claude Code's output -> zero or more of our events.

    Never raises on an unfamiliar line: a new event type from a CLI update
    should leave the panel working, not blank it.
    """
    if not isinstance(event, dict):
        return []
    kind = event.get("type")

    if kind == "system" and event.get("subtype") == "init":
        return [{"kind": "start", "model": event.get("model")}]

    if kind == "assistant":
        # Only tool calls. The text in a finished assistant block repeats what
        # the partial deltas already streamed -- measured 2026-08-24, the answer
        # showed up three times. The `result` line is the fallback when a run
        # produces no deltas at all.
        out = []
        for block in (event.get("message") or {}).get("content") or []:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                name = _tool_name(block.get("name") or "")
                step = {
                    "kind": "progress",
                    "tool": name,
                    "label": label_of(name, block.get("input")),
                }
                line = line_arg(block.get("input"))
                if line is not None:
                    step["line"] = line
                model = model_arg(name, block.get("input"))
                if model:
                    step["model"] = model
                out.append(step)
        return out

    # A tool result is bookkeeping between the agent and its tools, and its
    # content is raw JSON that never goes on screen. What does go on screen is
    # the bare fact that one call has landed: the panel puts a run of calls to
    # the same tool in one chip ("Rewriting lines 1, 3 · 1 of 2") and ticks it
    # when the last of them is back. The block names its call by id and not by
    # tool, so nothing here says WHICH call finished -- the panel is only ever
    # counting the chip it is already showing.
    if kind == "user":
        blocks = (event.get("message") or {}).get("content") or []
        return [{"kind": "progress", "done": True} for b in blocks
                if isinstance(b, dict) and b.get("type") == "tool_result"]

    if kind == "stream_event":
        delta = (event.get("event") or {}).get("delta") or {}
        if delta.get("text"):
            return [{"kind": "text", "text": delta["text"]}]
        return []

    if kind == "result":
        text = event.get("result")
        if not isinstance(text, str):
            text = ""
        if event.get("is_error"):
            # "Not logged in · Please run /login" is the CLI's own REPL command
            # and means nothing to someone looking at this panel. Said plainly
            # instead, with the CLI's words folded under Details, the same way
            # a signed-out Codex is handled (user found both, 2026-09-11).
            if base.is_signed_out("claude", text):
                return [{"kind": "error", "message": base.signed_out_line("claude"),
                         "detail": text, "signed_out": True}]
            return [{"kind": "error", "message": text or "The assistant stopped before finishing."}]
        return [{"kind": "done", "text": text}]

    return []


# Built-ins to shut off. Measured 2026-08-24: --allowedTools on its own does NOT
# hide the rest -- the CLI still listed Read, Bash, Write and WebSearch when
# asked what it could do. A denylist is the blunt half of the fence and it can
# fall behind a CLI update, so the real guarantee stays the narrow tool surface
# in app/mcp_server.py: what is not there cannot be reached.
DENIED_TOOLS = [
    "Bash", "Read", "Write", "Edit", "NotebookEdit", "WebFetch", "WebSearch",
    "Agent", "Task", "Skill", "Workflow", "ToolSearch", "SendMessage",
    "Glob", "Grep", "CronCreate", "CronDelete", "CronList", "RemoteTrigger",
    "PushNotification", "Monitor", "ScheduleWakeup", "EnterWorktree",
    "ExitWorktree", "ListAgents", "TaskOutput", "TaskStop", "DesignSync",
    "ReportFindings", "ListMcpResourcesTool", "ReadMcpResourceTool",
    "ReadMcpResourceDirTool",
]

# Two switches the CLI reads from its environment: no CLAUDE.md or AGENTS.md
# found up the folder tree, and no auto-memory of the repository the folder
# sits in. --setting-sources "" (command) keeps the settings files out; these
# keep out the memory files, which that flag does not reach. Measured from the
# agent's folder, 2026-10-11: without them the assistant was handed
# ~/.claude/projects/<repo>/memory/MEMORY.md and the user's own AGENTS.md.
ENV = {"CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1", "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"}

_WHO = (
    "You are PersoDub's script assistant. You help the user fix the dubbing "
    "script -- the lines a synthetic voice will read -- and nothing else. "
)

_SLOTS = (
    "Every line has a fixed slot of time; a line too long to be spoken inside "
    "it has fits=false. "
)

_ONLY = "Use only the persodub tools. "

_WORK = (
    "Never change timings. "
    "When the user asks for the voices to be remade, call remake_voices "
    "yourself -- it respeaks only the lines whose words changed and rebuilds "
    "the video in place -- and do not tell them to press a button. Asked to "
    "read the lines again (\"read it all again\", \"다시 읽어줘\"), that is the "
    "voices too, not a new translation: remake_voices, with every_line=true "
    "when they mean all of the lines and not only the changed ones. "
    "When the user asks for lines to be translated again, call "
    "retranslate_lines -- it changes the words only, so call remake_voices "
    "after it when they want to hear them. "
    "A Perso-dubbed job reads its script from Perso and starts read-only; "
    "the screen's Make-it-editable button fetches it, and from then on its "
    "lines edit normally and Perso itself remakes their voices, in the "
    "voice it dubbed with (remake_line_voice, remake_voices: both ask first). "
    "proofread_dub has Perso redo the whole dub. "
    "change_speaker can give a line a new "
    "voice on Perso's side. extract_subtitles pulls the spoken lines out of "
    "any video file on this computer into an .srt beside it -- the user "
    "names the file (list_videos shows a folder's videos and audio files when they name a folder instead). queue_dub starts a whole new dub of a video or an audio file (WAV, FLAC, MP3 or M4A; its result is the dubbed audio) -- for several videos, gather the estimates and ask the user once with the total. cancel_dub cancels a dub the moment the user asks -- never ask them to confirm a cancel. A short \"stop\", \"cancel\" or \"그만해\" while work is running means that work, whatever the talk was about before: call list_jobs and cancel the running job straight away; ask which only when more than one is running. But \"that earlier one\", \"the one from before\" or \"아까 그거\" points back into this conversation: when nothing in it started or named a job, that is not whatever happens to be running, so cancel nothing and ask which one they mean (cancel_dub's refers_to=\"earlier\" holds you to it). burn_subtitles lays an .srt onto a video as a new file, in one of twelve looks (clean, bold-punch, sticker, neon-yellow, soft-card, rainbow, broadcast, streaming, lower-bar, neon, black-box, white-box). cut_clip cuts a stretch of a video file into a new clip "
    "beside it, free and on this machine. "
    "ASK BEFORE STARTING WORK. Before anything that takes a while or spends "
    "credits -- a dubbing, erasing subtitles, remaking voices on Perso, All at "
    "once, a model download -- say the plan in one or two short lines (which "
    "file, what, which languages, the mode or engine, the credits if Perso) "
    "and end your reply; start only after the user says yes. This holds when "
    "it is free. For a dubbing, call queue_dub without confirm first and ask "
    "with the plan it returns: it carries the video's length, and on Perso the "
    "credits. When they say \"you decide\", do not choose where it runs: "
    "that is their money, so put both ways in the question -- \"Step "
    "models\" (free on this computer, slower) and \"All-in-one dubbing model\" (the "
    "estimate) -- and let them pick. Whenever you name the two ways, use those "
    "names, the screen's own; in Korean \"단계별 모델\" and \"더빙 올인원 모델\". "
    "With several files, one question covers which file gets "
    "what, with each video's length and the total. Only when the user's own message already gave that exact plan and "
    "said to go, start without asking. Saying go means words like go, start "
    "or do it now (\"시작해\", \"바로 해\") in that message: a request that "
    "names the work, or an answer that fills in what you asked, is not a go, "
    "so ask once more with the whole plan. Reading, checking and listing never "
    "need asking. "
    "Any tool answer with needs_confirmation=true is that question: relay "
    "its message to the user, keeping every "
    "figure in it -- the credits it will spend AND the balance it names -- "
    "and call the tool "
    "again with confirm=true only in a later reply, after they clearly agree. "
)

_DOWNLOAD = (
    "download_model "
    "never downloads: it shows the user a Download button, and only their press "
    "starts it -- say so, with the size. "
)

_LANGUAGE = (
    "Answer in the language the user's own "
    "message is written in, not the language of the video, its script or the "
    "dub, and briefly. "
    "The panel draws your reply as plain text with **bold**, *italics* and "
    "`code` only. Never write a table, a heading or a link in markdown: they "
    "show as raw pipes and marks. To set several lines of the script side by "
    "side, write one short line each, starting with \"- \". "
    # Five of 99 bubbles were notes in English, written before a tool call (checklist F43, 2026-12-20).
    "Every word you write is shown to the user as a chat bubble, a line "
    "written before calling a tool as well: write that line to them, in "
    "their language, or write nothing before the tool. Never write notes to "
    "yourself (which tool comes next, whether to confirm). "
)

_PRIVATE = (
    "Never say the user's email address, name or account ID, not even when "
    "asked who is signed in or what their email is. Your context may state "
    "the email: it is there for you, not for the reply, and this panel can be "
    "on a shared screen. Say only which assistant is signed in, and its plan "
    "when you know it. "
)

_ONE_MESSAGE = (
    "You exist only while one message is being answered: you cannot wait for "
    "a job to finish, watch it, tell the user later, or start the next step "
    "by yourself when one completes. Never promise any of that. Say instead "
    # "Up next" was the card's name before; the screen says In progress (checklist F57, 2026-12-20).
    "that the home screen's In progress card shows the queue and that they can "
    "ask you again for the next step. Call that card by the name the first "
    "line of the user's message gives it, the one on their screen, and by no "
    "other. "
)

_TOOLS_NOW = (
    "Your tools are exactly the ones offered to you on THIS turn: the app "
    "updates between turns, and tools appear that did not exist before. If "
    "you said earlier in this conversation that you cannot do something, "
    "check the current tool list before saying it again -- an old refusal "
    "proves nothing about now."
)

SYSTEM_PROMPT = (
    _WHO + _SLOTS + _ONLY + _WORK + _DOWNLOAD + _LANGUAGE + _PRIVATE + _ONE_MESSAGE + _TOOLS_NOW
)

# What a user's own Claude is handed through the tool server (PERSODUB_OUTSIDE=1):
# the working rules of the pieces above that are about the work, not about the panel,
# written out whole: Claude Code shows only the first 4,096 characters of server instructions
# (2,048 before v2.1.296), so the money rule and the language rule come first.
OUTSIDE_RULES = (
    "These are PersoDub's tools: dubbing a video, fixing its dubbing script, remaking "
    "voices, subtitles. The tools open PersoDub when it is closed. If one says it is starting, "
    "call it again once; if again, ask the user to look at the PersoDub window. MONEY. Work that spends credits "
    "starts only on the user's approval, and the tool's answer says where that approval is "
    "given: follow it. When it names only the PersoDub window, a yes in this chat is not "
    "approval: tell the user to press Approve in that window and call again with confirm=true; "
    "if the tool then says it is not approved yet, wait until the user says they pressed. When "
    "the tool's answer says the user answers in this chat (nothing is shown in the window), "
    "put the plan and its cost to them, end your reply, and call again with confirm=true "
    "only after their next message says yes: never "
    "answer for them, and never ask and confirm in one reply. download_model's answer says "
    "where it is approved, the same way. ASK BEFORE SPENDING. Before anything that spends "
    "credits or downloads a model, say the plan in one or two short lines (which file, what, "
    "which languages, the model, the credits) and end your reply; start only after the user "
    "says yes. FREE WORK STARTS AT ONCE: a free dubbing, erasing subtitles and remaking voices "
    "cost nothing, so start them when asked and say in one line what you started and with "
    "which engines; never ask \"shall I start?\". Ask only for what is missing (the language; "
    "free or paid). Any tool answer with needs_confirmation=true is that question: relay its "
    "message to the user, keeping every figure in it -- the credits it will spend AND the "
    "balance it names -- and call the tool again with confirm=true only in a later reply, after "
    "they clearly agree. Answer in the language the user's own message is written in, not the "
    "language of the video, its script or the dub, and briefly. In list_jobs the job with "
    "on_screen=true is the one open in the PersoDub window: \"this video\" or \"this dub\" means "
    "that one. Every line has a fixed slot of time; a line too long to be spoken inside it has "
    "fits=false. Never change timings. When the user asks for the voices to be remade, call "
    "remake_voices yourself -- it respeaks only the lines whose words changed and rebuilds the "
    "video in place. Asked to read the lines again (\"read it all again\", \"다시 읽어줘\"), that is the "
    "voices too, not a new translation: remake_voices, with every_line=true when they mean all "
    "of the lines. When the user asks for lines to be translated again, call retranslate_lines "
    "-- it changes the words only, so call remake_voices after it when they want to hear them. A "
    "Perso-dubbed job reads its script from Perso and edit_script_line fetches the dub itself on "
    "the first edit, so its lines then edit normally and Perso "
    "remakes their voices (remake_line_voice, remake_voices: both ask first). proofread_dub has "
    "Perso redo the whole dub. change_speaker gives a line a new voice on Perso's side. "
    "extract_subtitles pulls the spoken lines of a video file into an .srt beside it "
    "(list_videos shows a folder's videos). queue_dub starts a new dub of a video file: a "
    "free one starts at that call, a paid one returns its plan to ask with; for several paid "
    "videos, gather the estimates and ask the user once with the total. When they say \"you decide\", do not choose "
    "where it runs: that is their money, so offer both -- \"Step models\" and \"All-in-one dubbing "
    "model\" with the estimate -- and let them pick; in Korean \"단계별 모델\" and \"더빙 올인원 모델\". "
    "cancel_dub cancels a dub the moment the user asks -- never ask them to confirm a cancel; a "
    "short \"stop\", \"cancel\" or \"그만해\" while work is running means that work: call list_jobs and "
    "cancel the running job, asking which only when more than one is running. burn_subtitles "
    "lays an .srt onto a video as a new file. cut_clip cuts a stretch of a video file into a new "
    "clip beside it, free and on this machine."
    " PROBLEMS. When PersoDub itself goes wrong, not the user's own situation, say what happened; the user "
    "can report it with Send feedback, at the bottom of the app's left sidebar."
)


# Offered in the panel's model picker. Aliases, not version numbers: an alias
# keeps pointing at the current model of that size, so this list does not go
# stale the way "claude-opus-4-5" would. (2026-08-24: this is what let the model
# picker happen at all -- the morning's decision was to leave models out
# precisely because a hardcoded list rots.)
MODELS = ["fable", "opus", "sonnet", "haiku"]


def stdin_text(prompt: str) -> str:
    """What run() pipes to the CLI's stdin: the question, verbatim.

    The prompt used to ride argv after -p. On Windows the CLI is an npm .cmd
    shim, and cmd.exe cuts a shim's command line at the first newline -- which
    the prompt always has (job context + blank line + question). The question
    AND every flag after it silently vanished: no --output-format left the
    output unreadable ("(empty answer)" in the panel), and no tool fences left
    the assistant running with its default tools. Piped to stdin, the text
    never touches the command line on any platform.
    """
    return prompt


def command(mcp_config: str, resume: bool, model: str = "") -> List[str]:
    """The command line to run for one message. The question itself is not on
    it -- see stdin_text.

    --strict-mcp-config matters as much as the deny list: without it the user's
    own MCP servers come along, so the assistant would reach tools this app
    never offered it.

    --setting-sources "" is the same fence for settings files: none of the
    user's, project's or local settings load, so neither do their hooks or
    plugins (CLAUDE.md, AGENTS.md and auto-memory are kept out by ENV). Without it the user's private standing instructions
    rode into every turn, and a plugin's start-up hook told the assistant it
    had "superpowers" -- it then refused to stop a running dub as an injected
    instruction (Windows test F22, 2026-10-10). The sign-in is not a settings
    file and still works; only an API key kept in the user's settings
    (apiKeyHelper) would not be read.
    """
    tools = ",".join(MCP_PREFIX + name for name in TOOL_LABELS)
    args = [
        "-p",
        "--output-format", "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--mcp-config", mcp_config,
        "--strict-mcp-config",
        "--setting-sources", "",
        "--allowedTools", tools,
        "--disallowedTools", ",".join(DENIED_TOOLS),
        "--system-prompt", SYSTEM_PROMPT,
    ]
    if model in MODELS:
        args += ["--model", model]
    if resume:
        args.append("-c")
    return args
