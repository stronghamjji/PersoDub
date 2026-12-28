"""The Codex translator turns `codex exec --json` JSONL into our five events.

Every sample below is a real line recorded from codex-cli 0.149.0 on
2026-08-26 (`codex exec --json` against the persodub MCP server). Recording
them means this test runs on a machine with no CLI installed, and a format
change shows up here rather than as a blank chat panel.
"""
import json

from app.agents import codex
from app.agents.codex import translate


def ev(line: str):
    return translate(json.loads(line))


def test_thread_started_starts_the_turn():
    """Codex names the thread, not the model -- so the panel keeps showing the
    model the user picked rather than replacing it with a guess."""
    out = ev('{"type":"thread.started","thread_id":"01234567-89ab-7cde-8f01-23456789abcd"}')
    assert [e["kind"] for e in out] == ["start"]
    assert out[0]["model"] is None


def test_turn_started_says_nothing():
    assert ev('{"type":"turn.started"}') == []


def test_an_agent_message_is_the_answer():
    """Codex has no partial deltas, so the finished message IS the text --
    the opposite of Claude, where the same block is dropped as a repeat."""
    out = ev('{"type":"item.completed","item":{"id":"item_2","type":"agent_message",'
             '"text":"4"}}')
    assert out == [{"kind": "text", "text": "4\n"}]


def test_two_messages_in_one_turn_do_not_run_together():
    """Codex often opens with a preamble and answers in a second message. Both
    are shown, and the newline is what keeps them from reading as one word."""
    first = ev('{"type":"item.completed","item":{"id":"item_0","type":"agent_message",'
               '"text":"I’ll retrieve the script and count its lines."}}')
    second = ev('{"type":"item.completed","item":{"id":"item_2","type":"agent_message",'
                '"text":"4"}}')
    assert (first[0]["text"] + second[0]["text"]).endswith("lines.\n4\n")


def test_a_tool_call_becomes_progress_with_its_label():
    out = ev('{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call",'
             '"server":"persodub","tool":"get_script","arguments":{"job_id":"04caffe7"},'
             '"result":null,"error":null,"status":"in_progress"}}')
    assert out == [{"kind": "progress", "tool": "get_script",
                    "label": "Reading the script"}]


def test_a_finished_tool_call_says_only_that_it_landed():
    """The result is bookkeeping between the agent and its tools -- showing it
    would put the whole script back on screen as raw JSON. That the call came
    back is what the chip counts ("Rewriting lines 1, 3 · 1 of 2")."""
    out = ev('{"type":"item.completed","item":{"id":"item_1","type":"mcp_tool_call",'
             '"server":"persodub","tool":"get_script","arguments":{"job_id":"04caffe7"},'
             '"result":{"content":[{"type":"text","text":"{...}"}]},"error":null,'
             '"status":"completed"}}')
    assert out == [{"kind": "progress", "done": True}]


def test_a_line_the_tool_names_rides_with_the_step():
    """One chip per run of calls to the same tool, listing the lines -- so the
    line number has to reach the panel, whichever CLI is behind the strip."""
    out = ev('{"type":"item.started","item":{"id":"item_3","type":"mcp_tool_call",'
             '"server":"persodub","tool":"edit_script_line",'
             '"arguments":{"job_id":"04caffe7","line":3,"text":"고친 말"},'
             '"result":null,"error":null,"status":"in_progress"}}')
    assert out == [{"kind": "progress", "tool": "edit_script_line",
                    "label": "Rewriting a line", "line": 3}]


def test_a_tool_that_names_no_line_carries_none():
    out = ev('{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call",'
             '"server":"persodub","tool":"remake_voices","arguments":{"job_id":"a"},'
             '"result":null,"error":null,"status":"in_progress"}}')
    assert "line" not in out[0]


def test_a_refused_tool_call_says_so():
    """Recorded 2026-08-26: without the approval settings in command(), every
    MCP call comes back like this and the turn ends with an empty answer."""
    out = ev('{"type":"item.completed","item":{"id":"item_1","type":"mcp_tool_call",'
             '"server":"persodub","tool":"get_script","arguments":{"job_id":"04caffe7"},'
             '"result":null,"error":{"message":"MCP tool call requires approval, '
             'but approval policy is never"},"status":"failed"}}')
    assert out[0]["kind"] == "error"
    assert "get_script" in out[0]["message"]
    assert "requires approval" in out[0]["message"]
    # The agent usually carries on afterwards, so this is not how the turn
    # ended -- if it were, a run that then died would lose its exit code.
    assert out[0]["ends_turn"] is False


def test_a_shell_command_is_reported_as_one_step():
    """Codex keeps a shell we cannot take away from it. The user should at
    least see that it went off to run something."""
    out = ev('{"type":"item.started","item":{"id":"item_1","type":"command_execution",'
             '"command":"/bin/zsh -lc \\"sed -n \'1,240p\' /tmp/x\\"",'
             '"aggregated_output":"","exit_code":null,"status":"in_progress"}}')
    assert out == [{"kind": "progress", "tool": "shell",
                    "label": "Running a command"}]


def test_a_finished_command_lands_like_any_other_call():
    out = ev('{"type":"item.completed","item":{"id":"item_1","type":"command_execution",'
             '"command":"/bin/zsh -lc true","aggregated_output":"","exit_code":0,'
             '"status":"completed"}}')
    assert out == [{"kind": "progress", "done": True}]


def test_turn_completed_ends_the_turn():
    out = ev('{"type":"turn.completed","usage":{"input_tokens":35079,'
             '"cached_input_tokens":34304,"output_tokens":100}}')
    assert out == [{"kind": "done", "text": ""}]


def test_a_failed_turn_is_an_error():
    out = ev('{"type":"turn.failed","error":{"message":"rate limit reached"}}')
    assert out[0]["kind"] == "error"
    assert out[0]["message"] == "Usage limit reached. Wait a while or pick another assistant."


def test_lines_we_do_not_recognise_are_ignored():
    assert ev('{"type":"item.updated","item":{"type":"todo_list"}}') == []
    assert ev('{"type":"something_new","whatever":1}') == []
    assert ev('{}') == []


# --- the command line -------------------------------------------------------

def _mcp_config(tmp_path):
    from app.agents.base import write_mcp_config
    return write_mcp_config(str(tmp_path), "http://127.0.0.1:8765")


def test_the_command_carries_our_mcp_server_and_leaves_the_user_config_alone(tmp_path):
    from app.agents.codex import command

    args = command(_mcp_config(tmp_path), resume=False)
    assert args[0] == "exec"
    assert "--json" in args
    # The user's own ~/.codex/config.toml -- and every MCP server in it -- stays
    # out of this run. Ours is handed over on the command line instead.
    assert "--ignore-user-config" in args
    joined = " ".join(args)
    assert "mcp_servers.persodub.command=" in joined
    assert "app.mcp_server" in joined
    assert "PERSODUB_API" in joined


def test_the_command_lets_a_tool_call_through_without_anyone_to_ask(tmp_path):
    """Measured 2026-08-26: headless Codex refuses every MCP tool call unless a
    reviewer is named -- see openai/codex#24135. Without these three the panel
    runs, answers, and quietly changes nothing."""
    from app.agents.codex import command

    joined = " ".join(command(_mcp_config(tmp_path), resume=False))
    # Measured 2026-08-26: the reviewer is the load-bearing one. A real turn
    # with approval_policy="on-request" and NO reviewer got the same refusal
    # ("approval policy is never") and rewrote nothing, so this line cannot be
    # dropped on the grounds that the policy alone should cover it.
    assert 'approvals_reviewer="auto_review"' in joined
    assert 'approval_policy="on-request"' in joined
    # Our own tools are approved outright, so a turn is not a queue of reviews
    # (Windows full test 2026-09-25: 15-80 s each, turns cut at 180 s).
    assert 'mcp_servers.persodub.default_tools_approval_mode="approve"' in joined
    # The floor the shell runs at. An escalation the reviewer approves gets
    # workspace-write on the working directory, so this is not the ceiling.
    assert 'sandbox_mode="read-only"' in joined
    assert 'sandbox_mode="workspace-write"' not in joined


def test_the_command_keeps_the_users_skills_and_the_web_out(tmp_path):
    from app.agents.codex import command

    joined = " ".join(command(_mcp_config(tmp_path), resume=False))
    assert "skills.include_instructions=false" in joined
    assert "tools.web_search=false" in joined


def test_the_assistant_is_told_what_it_is_for(tmp_path):
    """Codex has no --system-prompt, so the standing instructions ride in front
    of the question -- over stdin, like the question itself: cmd.exe cuts a
    .cmd shim's command line at the first newline, and this text is full of
    them (see test_the_question_never_rides_the_command_line in the claude
    tests for the Windows failure this prevents)."""
    from app.agents.claude import SYSTEM_PROMPT
    from app.agents.codex import command, stdin_text

    text = stdin_text("고쳐줘")
    assert SYSTEM_PROMPT in text
    assert text.endswith("고쳐줘")
    args = command(_mcp_config(tmp_path), resume=False)
    assert all("\n" not in a for a in args)


def test_resuming_continues_the_conversation_the_app_started(tmp_path):
    """By its own id, never `--last`. Codex's auto-review runs in a thread of
    its own ("guardian") in the same folder, and whenever that one was touched
    last, `--last` resumed IT: a thread with none of our tools, so the
    assistant answered "there are no PersoDub tools" for the rest of the
    session (0.6.2 retest, 2026-09-17)."""
    from app.agents.codex import command

    config = _mcp_config(tmp_path)
    translate({"type": "thread.started", "thread_id": "01a0-main-thread"}, remember_in=str(tmp_path))
    args = command(config, resume=True)
    assert args[:4] == ["exec", "resume", "01a0-main-thread", "--json"]
    assert "--last" not in args


def test_with_no_thread_of_its_own_yet_a_resume_starts_a_new_one(tmp_path):
    """The first turn after an install, or after this fix arrives: nothing was
    remembered, and guessing with `--last` is the bug."""
    from app.agents.codex import command

    args = command(_mcp_config(tmp_path), resume=True)
    assert args[:2] == ["exec", "--json"]
    assert "resume" not in args


def test_a_thread_id_that_is_not_an_id_is_not_remembered(tmp_path):
    """It lands on a command line, so it is held to the shape ids have."""
    from app.agents.codex import command

    translate({"type": "thread.started", "thread_id": "--last --full-auto"}, remember_in=str(tmp_path))
    assert "resume" not in command(_mcp_config(tmp_path), resume=True)


def test_no_model_is_ever_asked_for(tmp_path):
    """Codex names its models by version, so a picker list would go stale. The
    argument is taken and ignored rather than half-wired: MODELS is empty, so
    the panel never offers one."""
    from app.agents.codex import MODELS, command

    assert MODELS == []
    assert "-m" not in command(_mcp_config(tmp_path), resume=False,
                               model="gpt-5.5")


def test_a_cli_that_reads_stdin_is_not_left_hanging(monkeypatch):
    """Codex reads stdin when nobody has closed it, and the app server's stdin
    is whatever started the app. Measured 2026-08-26: the very first headless
    run printed "Reading additional input from stdin..." and never returned."""
    import subprocess
    import sys

    from app.agents import base

    seen = {}
    real = subprocess.Popen

    def spy(cmd, **kw):
        seen.update(kw)
        return real(cmd, **kw)

    monkeypatch.setattr(base.subprocess, "Popen", spy)
    monkeypatch.setattr(base, "TIMEOUT_SECONDS", 10.0)
    out = list(base.run(sys.executable, ["-c", "import sys; sys.stdin.read()"], lambda e: []))
    assert seen.get("stdin") == subprocess.DEVNULL
    assert [e["kind"] for e in out] == ["done"]


def test_the_environment_is_handed_over_as_a_toml_table(tmp_path):
    """A dict written the JSON way is refused: Codex answered the first real
    turn with `expected a map in mcp_servers.persodub.env` (2026-08-26)."""
    from app.agents.codex import command

    args = command(_mcp_config(tmp_path), resume=False)
    env = next(a for a in args if a.startswith("mcp_servers.persodub.env="))
    assert '"PERSODUB_API" = "http://127.0.0.1:8765"' in env
    assert '"PERSODUB_API":' not in env  # the JSON form Codex refused


def test_the_users_own_execpolicy_is_left_alone(tmp_path):
    """Dropping --ignore-rules bought nothing -- a real turn rewrote a script
    with the user's .rules file loaded -- so their own fence stays up."""
    from app.agents.codex import command

    assert "--ignore-rules" not in command(_mcp_config(tmp_path),
                                           resume=False)


def test_retry_chatter_is_a_step_not_a_failure():
    """Recorded 2026-08-26 against an empty CODEX_HOME: a failing run printed
    eleven of these before saying how it really ended. A run that reconnects
    and then answers prints them too, so red would be a lie."""
    out = ev('{"type":"error","message":"Reconnecting... 2/5 (stream closed '
             'before completion)"}')
    assert out[0]["kind"] == "progress"
    assert "Reconnecting" in out[0]["label"]


def test_a_long_connection_complaint_is_trimmed_to_fit_a_chip():
    """The real ones carry a URL and a trace id -- 180 characters of nothing
    the reader can use."""
    out = ev('{"type":"error","message":"Reconnecting... 2/5 (stream closed before '
             'completion, url: wss://api.openai.com/v1/responses, cf-ray: '
             '0123456789abcdef-ICN, request id: req_0123456789abcdef0123456789abcdef)"}')
    assert len(out[0]["label"]) <= 120
    assert out[0]["label"].endswith("…")


def test_a_signed_out_cli_says_so_once_instead_of_ten_times():
    """Codex never says "you are signed out". It says 401, once per retry, ten
    times over, each line carrying a URL and a trace id -- and then the same
    thing again in red at the end. The user signed out mid-session and got a
    wall of that (2026-09-11). Every retry now carries the same words, so the
    panel counts them in one chip rather than printing ten."""
    for wire in ('Reconnecting... 2/5 (unexpected status 401 Unauthorized: '
                 'Missing bearer or basic authentication in header, url: wss://a)',
                 'unexpected status 401 Unauthorized: Missing bearer',
                 'Falling back from WebSockets to HTTPS transport. unexpected '
                 'status 401 Unauthorized: Missing bearer'):
        out = ev('{"type":"error","message":%s}' % json.dumps(wire))
        assert out[0]["kind"] == "progress", wire
        assert out[0]["label"] == codex.SIGNED_OUT, wire


def test_the_turn_that_died_signed_out_says_what_to_do_and_keeps_the_rest():
    """The red line at the end was the raw 401: a URL, a cf-ray and a request
    id, and nothing the reader could act on. The CLI's own words are still
    there, folded away under Details."""
    raw = ('unexpected status 401 Unauthorized: Missing bearer or basic '
           'authentication in header, url: https://api.openai.com/v1/responses, '
           'cf-ray: 0123456789abcdef-ICN, request id: req_0123456')
    out = ev('{"type":"turn.failed","error":{"message":%s}}' % json.dumps(raw))
    assert out == [{"kind": "error", "message": codex.SIGNED_OUT,
                    "detail": raw, "signed_out": True}]


def test_a_turn_that_failed_for_any_other_reason_is_one_plain_sentence():
    """The screen shows a sentence; the CLI's own words go to the log (user,
    2026-09-28: a URL, a cf-ray and a request id were not for the reader)."""
    out = ev('{"type":"turn.failed","error":{"message":"model overloaded"}}')
    assert out == [{"kind": "error", "message": "The assistant stopped partway. Please try again.",
                    "detail": "model overloaded"}]


def test_a_model_the_account_cannot_use_is_said_plainly_and_dropped_from_the_list(monkeypatch, tmp_path):
    from app.agents import codex
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    codex.forget_models()
    out = ev('{"type":"turn.failed","error":{"message":"unexpected status 404 Not Found: The model '
             '`gpt-5.5` does not exist or you do not have access to it., url: https://chatgpt.com/x"}}')
    assert out[0]["message"] == "This model isn't available on your plan. Pick another one."
    assert out[0]["models_changed"] is True
    assert "gpt-5.5" in codex._checked["no"]
    codex.forget_models()


def test_codex_offers_only_the_models_the_account_answered_with(monkeypatch, tmp_path):
    """The list Codex gives carries no plan: each model is tried once, and
    only the ones that answer are offered (Mac tester, 2026-09-28)."""
    from app.agents import codex
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    codex.forget_models()
    tried = []
    monkeypatch.setattr(codex.base, "find_cli", lambda name: "/usr/bin/codex")
    monkeypatch.setattr(codex, "_listed", lambda binary: ["gpt-6-luna", "gpt-5.5", "gpt-5.6-luna"])
    monkeypatch.setattr(codex, "_answers", lambda binary, m: tried.append(m) or m != "gpt-5.5")

    class Now:   # the background check, run on the spot
        def __init__(self, target, args=(), **k): self.run = lambda: target(*args)
        def start(self): self.run()
    monkeypatch.setattr(codex.threading, "Thread", Now)

    assert codex.models() == ["gpt-6-luna", "gpt-5.6-luna"]
    assert codex.models() == ["gpt-6-luna", "gpt-5.6-luna"]
    assert tried == ["gpt-6-luna", "gpt-5.5", "gpt-5.6-luna"], "each model is tried once"
    # A later refusal still takes one off.
    codex.refused("gpt-6-luna")
    assert codex.models() == ["gpt-5.6-luna"]
    # Kept beside the sign-in: the next launch does not ask again.
    codex._loaded["done"] = False
    for k in codex._checked:
        codex._checked[k] = []
    assert codex.models() == ["gpt-5.6-luna"]
    assert len(tried) == 3
    codex.forget_models()

def test_a_connection_complaint_with_nothing_in_it_still_says_something():
    """The one branch of _transport_error with no recorded line behind it: a
    chip with a blank label would be a tick beside nothing at all."""
    out = ev('{"type":"error"}')
    assert out[0]["kind"] == "progress"
    assert out[0]["label"] == "Reconnecting…"
    assert ev('{"type":"error","message":""}')[0]["label"] == out[0]["label"]


def test_a_transport_error_wrapped_as_an_item_is_shown_once():
    line = ('{"type":"%s","item":{"id":"item_0","type":"error","message":'
            '"Falling back from WebSockets to HTTPS transport."}}')
    out = ev(line % "item.completed")
    assert out[0]["kind"] == "progress"
    # Every connection complaint reads the same, so they fold into one step.
    assert out[0]["label"] == "Reconnecting…"
    # item.started for the same item would say it twice.
    assert ev(line % "item.started") == []


def test_the_red_line_is_kept_for_how_the_turn_actually_ended():
    """The only error a failing Codex run shows is turn.failed -- which carries
    the same message the last connection complaint did, in full."""
    chatter = ev('{"type":"error","message":"unexpected status 401 Unauthorized"}')
    ending = ev('{"type":"turn.failed","error":{"message":"unexpected status 401 '
                'Unauthorized"}}')
    assert chatter[0]["kind"] == "progress"
    assert ending[0]["kind"] == "error"


def test_a_failed_turn_is_how_a_turn_ends():
    """turn.failed carries the same message the last transport line did, and
    this one IS the ending -- nothing else should be waited for."""
    out = ev('{"type":"turn.failed","error":{"message":"unexpected status 401"}}')
    assert out[0]["kind"] == "error"
    assert out[0].get("ends_turn", True) is True


def test_a_mid_turn_error_leaves_the_exit_code_its_say(monkeypatch):
    """The point of ends_turn: a tool refusing the agent must not swallow the
    message base.run writes when the CLI then dies."""
    import sys

    from app.agents import base

    monkeypatch.setattr(base, "TIMEOUT_SECONDS", 10.0)
    events = iter([[{"kind": "error", "message": "tool refused", "ends_turn": False}]])
    out = list(base.run(sys.executable, ["-c", "print('{}'); import sys; sys.exit(3)"],
                        lambda e: next(events, [])))
    assert [e["kind"] for e in out] == ["error", "error"]
    # The exit still gets its say -- as a sentence the user can act on, not as
    # the number 3 (see tests/test_agents_base.py for the whole mapping).
    assert out[1]["message"].endswith("Please try again.")
    assert "3" not in out[1]["message"]


def test_an_error_that_ends_the_turn_is_the_last_word(monkeypatch):
    from app.agents import base

    monkeypatch.setattr(base, "TIMEOUT_SECONDS", 10.0)
    events = iter([[{"kind": "error", "message": "gave up"}]])
    out = list(base.run("/bin/sh", ["-c", "echo {}; exit 3"],
                        lambda e: next(events, [])))
    assert [e["kind"] for e in out] == ["error"]


def test_a_download_offer_names_its_model_for_the_button():
    out = ev('{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call",'
             '"server":"persodub","tool":"download_model","arguments":{"model_id":"hunyuan"},'
             '"result":null,"error":null,"status":"in_progress"}}')
    assert out[0]["tool"] == "download_model" and out[0]["model"] == "hunyuan"


def test_a_dub_only_priced_is_not_called_queueing():
    def label(args):
        return ev('{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call",'
                  '"server":"persodub","tool":"queue_dub","arguments":%s,'
                  '"result":null,"error":null,"status":"in_progress"}}' % json.dumps(args))[0]["label"]
    assert label({"video_path": "a.mp4", "target_language": "ko"}) == "Checking the estimate"
    assert label({"video_path": "a.mp4", "target_language": "ko", "confirm": True}) == "Queueing dubbing"


def test_a_plan_only_asked_says_checking_as_claudes_does():
    # The same labels whichever CLI is behind the panel (F-1, 2026-11-29).
    out = ev('{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call",'
             '"server":"persodub","tool":"erase_subtitles","arguments":{"video_path":"a.mp4"},'
             '"result":null,"error":null,"status":"in_progress"}}')
    assert out[0]["label"] == "Checking…"


def test_models_that_cannot_be_judged_are_not_asked_on_every_look(monkeypatch, tmp_path):
    # Offline or at the usage limit the answer is "cannot tell", and every look
    # at the list started another round of real requests (review, 2026-09-29).
    from app.agents import codex as c
    monkeypatch.setattr(c.base, "chatgpt_env", lambda: {"CODEX_HOME": str(tmp_path)})
    monkeypatch.setattr(c.base, "find_cli", lambda name: "/bin/codex")
    monkeypatch.setattr(c, "_listed", lambda binary: ["m1"])
    asked = []
    monkeypatch.setattr(c, "_answers", lambda binary, model: asked.append(model))
    c.forget_models()

    for _ in range(5):
        c.models()
        for t in list(c.threading.enumerate()):
            if t.name == "codex-models":
                t.join(5)

    assert asked == ["m1"]
    c.forget_models()


def test_a_usage_limit_in_a_connection_complaint_ends_the_turn_instead_of_reconnecting():
    # The CLI retried five times over minutes while the panel said
    # "Reconnecting…" (Windows H18, 2026-10-07): a limit is not a connection to retry.
    out = ev('{"type":"error","message":"Reconnecting... 2/5 (usage limit reached, try again later)"}')
    assert out[0]["kind"] == "error" and out[0]["stop"] is True
    assert "Usage limit" in out[0]["message"]


def test_codex_lists_every_model_with_where_its_check_stands(monkeypatch, tmp_path):
    """The picker shows Codex's whole list at once, each model with its check:
    answered, refused, or still being asked. Only the answered ones could be
    seen before, so the list sat empty for half a minute after a sign-in
    (owner, 2026-10-18)."""
    from app.agents import codex
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    codex.forget_models()
    monkeypatch.setattr(codex.base, "find_cli", lambda name: "/usr/bin/codex")
    started = []

    class Later:   # the background check, started but not run here
        def __init__(self, target, args=(), **k): started.append(target)
        def start(self): pass
    monkeypatch.setattr(codex.threading, "Thread", Later)
    codex._checked.update(listed=["gpt-6-astra", "gpt-5.5", "gpt-6-luna"], ok=["gpt-6-astra"], no=["gpt-5.5"])
    assert codex.model_states() == [
        {"id": "gpt-6-astra", "state": "ok"},
        {"id": "gpt-5.5", "state": "no"},
        {"id": "gpt-6-luna", "state": "checking"},
    ]
    assert started, "a model not yet answered keeps the background check going"
    assert codex.models() == ["gpt-6-astra"], "only an answered model can be picked"
    codex.forget_models()
