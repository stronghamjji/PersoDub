"""The Claude Code translator turns that CLI's stream-json into our five events.

The samples below are real lines recorded from `claude -p --output-format
stream-json --verbose` on 2026-08-24. Recording them means this test runs on a
machine with no CLI installed, and a format change shows up here first rather
than as a blank chat panel.
"""
import hashlib
import json

from app.agents import base
from app.agents.claude import translate


def ev(line: str):
    return translate(json.loads(line))


def test_init_line_starts_the_turn():
    out = ev('{"type":"system","subtype":"init","model":"claude-opus-5"}')
    assert [e["kind"] for e in out] == ["start"]
    assert out[0]["model"] == "claude-opus-5"


def test_a_finished_assistant_text_block_is_dropped():
    """We always run with --include-partial-messages, so the completed text
    block repeats what the deltas already streamed. Measured 2026-08-24: without
    this the answer appeared three times."""
    out = ev('{"type":"assistant","message":{"content":[{"type":"text","text":"3번 줄을 고쳤습니다."}]}}')
    assert out == []


def test_tool_use_becomes_progress_with_a_korean_label():
    out = ev('{"type":"assistant","message":{"content":['
             '{"type":"tool_use","name":"mcp__persodub__get_script","input":{}}]}}')
    assert out == [{"kind": "progress", "tool": "get_script", "label": "Reading the script"}]


def test_an_unknown_tool_still_reports_progress():
    out = ev('{"type":"assistant","message":{"content":['
             '{"type":"tool_use","name":"Read","input":{}}]}}')
    assert out[0]["kind"] == "progress"
    assert out[0]["tool"] == "Read"


def test_a_tool_result_says_only_that_one_call_landed():
    """Its content is bookkeeping -- showing it would dump raw JSON at the user.
    That a call came back is not: the panel counts a run of calls to the same
    tool ("Rewriting lines 1, 3 · 1 of 2") and ticks the chip when the last one
    is in."""
    out = ev('{"type":"user","message":{"content":[{"type":"tool_result",'
             '"tool_use_id":"toolu_01","content":"{\\"line\\":3}"}]}}')
    assert out == [{"kind": "progress", "done": True}]
    # Nothing the tool said comes along.
    assert "line" not in out[0] and "content" not in out[0]


def test_a_line_the_tool_names_rides_with_the_step():
    """One chip per run of calls to the same tool, listing the lines -- so the
    line number has to reach the panel. Twenty edits used to make twenty chips
    all reading 'Rewriting a line'."""
    out = ev('{"type":"assistant","message":{"content":['
             '{"type":"tool_use","name":"mcp__persodub__edit_script_line",'
             '"input":{"job_id":"04caffe7","line":3,"text":"고친 말"}}]}}')
    assert out == [{"kind": "progress", "tool": "edit_script_line",
                    "label": "Rewriting a line", "line": 3}]


def test_remaking_one_line_names_it_too():
    out = ev('{"type":"assistant","message":{"content":['
             '{"type":"tool_use","name":"mcp__persodub__remake_line_voice",'
             '"input":{"job_id":"04caffe7","line":12}}]}}')
    assert out[0]["line"] == 12


def test_a_tool_that_names_no_line_carries_none():
    """The chip for these says what it is doing and no numbers at all."""
    for tool in ("get_script", "remake_voices"):
        out = ev('{"type":"assistant","message":{"content":['
                 '{"type":"tool_use","name":"mcp__persodub__%s","input":{"job_id":"a"}}]}}'
                 % tool)
        assert "line" not in out[0]


def test_result_line_ends_the_turn():
    out = ev('{"type":"result","subtype":"success","result":"끝냈습니다."}')
    assert out == [{"kind": "done", "text": "끝냈습니다."}]


def test_a_failed_result_is_an_error():
    out = ev('{"type":"result","subtype":"error_during_execution","is_error":true,'
             '"result":"rate limit"}')
    assert out[0]["kind"] == "error"
    assert "rate limit" in out[0]["message"]


def test_partial_deltas_stream_text():
    out = ev('{"type":"stream_event","event":{"type":"content_block_delta",'
             '"delta":{"type":"text_delta","text":"이 "}}}')
    assert out == [{"kind": "text", "text": "이 "}]


def test_a_message_holding_text_and_a_tool_call_reports_only_the_tool():
    out = ev('{"type":"assistant","message":{"content":['
             '{"type":"text","text":"확인해볼게요."},'
             '{"type":"tool_use","name":"mcp__persodub__check_fit","input":{}}]}}')
    assert [e["kind"] for e in out] == ["progress"]
    assert out[0]["label"] == "Checking the timing"


def test_lines_we_do_not_recognise_are_ignored():
    """Unknown lines must not raise: a new event type should not break the panel."""
    assert ev('{"type":"something_new","whatever":1}') == []
    assert ev('{}') == []


def test_the_command_fences_the_assistant_in():
    from app.agents.claude import command

    args = command("/tmp/mcp.json", resume=False)
    # Only our own MCP server: without this the user's personal MCP servers
    # would come along and hand the assistant tools this app never offered.
    assert "--strict-mcp-config" in args
    allowed = args[args.index("--allowedTools") + 1]
    assert allowed.count("mcp__persodub__") == 27
    assert "mcp__persodub__cancel_dub" in allowed
    assert "mcp__persodub__burn_subtitles" in allowed
    denied = args[args.index("--disallowedTools") + 1]
    for tool in ("Bash", "Write", "WebFetch"):
        assert tool in denied
    assert "-c" not in args
    # None of the user's own settings files: their hooks, plugins and private
    # CLAUDE.md rode into every turn, and a plugin's start-up text made the
    # assistant refuse to stop a running dub (Windows test F22, 2026-10-10).
    assert args[args.index("--setting-sources") + 1] == ""


def test_resuming_continues_the_same_conversation():
    from app.agents.claude import command

    assert "-c" in command("/tmp/mcp.json", resume=True)


def test_the_question_never_rides_the_command_line():
    """cmd.exe cuts a .cmd shim's command line at the first newline, and the
    prompt always has one (job context + question). Passed as an argument on
    Windows it lost the question AND every flag after it -- the panel answered
    "(empty answer)" with the tool fences gone (2026-08-27). The prompt goes
    over stdin instead, so nothing in argv can carry a newline."""
    from app.agents.claude import command, stdin_text

    args = command("/tmp/mcp.json", resume=False)
    assert "-p" in args                       # print mode; the prompt arrives on stdin
    assert all("\n" not in a for a in args)
    assert stdin_text("첫 줄\n\n둘째 줄") == "첫 줄\n\n둘째 줄"


def test_the_job_on_screen_is_handed_to_the_assistant():
    """The user cannot know a job id -- the panel reads it off the page and the
    server puts it in front of the question."""
    from app.api.agent import _with_job

    out = _with_job("대본 읽어줘", "abc123")
    assert "abc123" in out
    assert out.endswith("대본 읽어줘")
    # No job open (the home screen): said outright, question kept whole.
    home = _with_job("안녕", None)
    assert "No job is open" in home
    assert home.endswith("안녕")


def test_remaking_the_voices_is_a_handle_the_assistant_has():
    """2026-08-24 reversal: an assistant that rewrites a line and then asks the
    user to press a button is doing nothing the user could not do alone."""
    out = ev('{"type":"assistant","message":{"content":['
             '{"type":"tool_use","name":"mcp__persodub__remake_voices","input":{}}]}}')
    assert out == [{"kind": "progress", "tool": "remake_voices",
                    "label": "Remaking the changed voices"}]


def test_a_job_is_refused_when_the_disk_is_nearly_full(monkeypatch):
    """Failing here beats failing three stages in with a half-written folder."""
    from fastapi import HTTPException

    from app.api import _launch as m

    monkeypatch.setattr(m, "free_bytes", lambda p: 100 * 1024 ** 2)  # 100 MB
    try:
        m.check_space("/tmp")
    except HTTPException as e:
        assert e.status_code == 507
        assert e.detail == "Not enough space. Needs 3.0 GB, 0.1 GB free."
    else:
        raise AssertionError("a nearly full disk should have been refused")


def test_plenty_of_room_starts_the_job():
    from app.api import _launch as m
    m.check_space("/tmp")  # must not raise on a normal disk


def test_a_chosen_model_is_passed_as_an_alias():
    """Aliases, not version numbers: 'fable' keeps pointing at the current model,
    so the picker does not rot the way a hardcoded 'claude-fable-5' would."""
    from app.agents.claude import MODELS, command

    assert "fable" in MODELS
    args = command("/tmp/mcp.json", resume=False, model="fable")
    assert args[args.index("--model") + 1] == "fable"


def test_an_unknown_model_is_ignored_rather_than_passed_on():
    from app.agents.claude import command
    assert "--model" not in command("/tmp/mcp.json", resume=False, model="wat")
    assert "--model" not in command("/tmp/mcp.json", resume=False)


def test_the_prompt_says_todays_tools_beat_yesterdays_no():
    # A resumed conversation carries the assistant's own old "I cannot cancel"
    # -- said before cancel_dub existed -- and it repeated that instead of
    # reading its current tool list (user report, 2026-09-01). The prompt has
    # to say outright that the list is now, and old refusals prove nothing.
    from app.agents.claude import SYSTEM_PROMPT
    assert "earlier in this conversation" in SYSTEM_PROMPT
    assert "current tool list" in SYSTEM_PROMPT


def test_a_signed_out_claude_says_what_to_do_rather_than_quoting_its_repl():
    """The CLI answers "Not logged in · Please run /login". /login is a command
    inside its own REPL and means nothing to someone looking at the panel --
    the user signed out to see this screen and got exactly that (2026-09-11).
    The CLI's words stay, folded under Details, and the flag is what tells the
    screen to ask again who is signed in."""
    out = translate({"type": "result", "is_error": True,
                     "result": "Not logged in · Please run /login"})
    assert out == [{"kind": "error",
                    "message": base.signed_out_line("claude"),
                    "detail": "Not logged in · Please run /login",
                    "signed_out": True}]


def test_any_other_failure_is_still_the_cli_own_words():
    """Only the signed-out one is translated. Everything else is the CLI's
    account of what happened, which beats anything invented here."""
    out = translate({"type": "result", "is_error": True, "result": "rate limit reached"})
    assert out == [{"kind": "error", "message": "rate limit reached"}]


def test_the_two_clis_say_being_signed_out_in_quite_different_words():
    """Which is why the reader knows each one's way of saying it rather than
    looking for one phrase. Neither CLI's wording matches the other's."""
    assert base.is_signed_out("claude", "Not logged in · Please run /login")
    assert not base.is_signed_out("codex", "Not logged in · Please run /login")
    assert base.is_signed_out("codex", "unexpected status 401 Unauthorized")
    assert not base.is_signed_out("claude", "unexpected status 401 Unauthorized")
    # An assistant this file has never heard of gets a sentence, not a crash.
    assert not base.is_signed_out("nobody", "401")
    assert base.signed_out_line("nobody") == "The assistant is not signed in."
    # No terminal command: the panel has the Sign in button for both (A43).
    assert base.signed_out_line("claude") == "Claude is not signed in. Press Sign in above."
    assert base.signed_out_line("codex") == "Codex is not signed in. Press Sign in above."


def test_the_instructions_say_the_assistant_cannot_wait_or_notify():
    # The Codex-driven assistant promised to report when a queued job finished
    # and to start the next dub by itself; it is gone the moment its answer
    # ends, so the user waited for nothing (0.6.2 full test, F27/F32,
    # 2026-09-16). Both agents read this prompt (app/agents/codex.py).
    from app.agents.claude import SYSTEM_PROMPT
    assert "cannot wait" in SYSTEM_PROMPT
    assert "Never promise" in SYSTEM_PROMPT
    # The card's name on the screen now: both assistants said the old one,
    # "Up next 카드" and "대기 중 카드", on a screen that says 진행 중 (checklist F57, 2026-12-20).
    assert "In progress card" in SYSTEM_PROMPT and "Up next" not in SYSTEM_PROMPT
    assert "by the name the first line of the user's message gives it" in SYSTEM_PROMPT


def test_the_first_line_names_homes_card_as_the_users_screen_does(monkeypatch):
    # The screen's language, not the message's: the engine's own table has the page's word.
    from app import i18n
    from app.api.agent import _with_job
    monkeypatch.setattr(i18n, "_language", "ko")
    for out in (_with_job("where is it?", None), _with_job("where is it?", "abc123"), _with_job("where is it?", None, "ko")):
        assert 'is named "진행 중" on the user\'s screen' in out and out.endswith("where is it?")
    monkeypatch.setattr(i18n, "_language", "en")
    assert 'is named "In progress"' in _with_job("진행 상황은 어디서 봐?", None)


def test_homes_card_is_the_pages_word_in_every_language():
    import pathlib
    root = pathlib.Path(__file__).resolve().parent.parent
    from app import i18n
    for code in i18n.LANGUAGES:
        page = json.loads((root / "static" / "i18n" / f"ui.{code}.json").read_text(encoding="utf-8"))
        assert i18n._table(code)["In progress"] == page["In progress"], code


def test_the_instructions_say_every_word_written_is_a_bubble():
    # Claude wrote notes to itself in English before a tool call ("Listing first.",
    # "Cut clip is free, quick, local; no confirmation needed."), and each was a bubble
    # to a Korean question: 5 of 99 (checklist F43, 2026-12-20). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "Every word you write is shown to the user as a chat bubble" in SYSTEM_PROMPT
    assert "or write nothing before the tool" in SYSTEM_PROMPT
    assert "Never write notes to yourself" in SYSTEM_PROMPT


def test_the_instructions_say_that_earlier_one_is_not_whatever_is_running():
    # A new conversation cancelled another assistant's erase for "아까 그거 취소하고" (checklist F55, 2026-12-19).
    from app.agents.claude import SYSTEM_PROMPT
    assert '"아까 그거" points back into this conversation' in SYSTEM_PROMPT
    assert "cancel nothing and ask which one they mean" in SYSTEM_PROMPT


def test_the_instructions_say_to_keep_the_balance_when_asking_about_credits():
    # The tool's question names the credits and the balance; the Codex-driven
    # assistant passed on the credits and dropped the balance (0.6.2 retest,
    # F35, 2026-09-17). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "AND the balance" in SYSTEM_PROMPT


def test_the_instructions_say_to_ask_before_starting_free_work_too():
    # "Method: you decide" started a free local dubbing unasked (night test
    # 2026-10-01). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "ASK BEFORE STARTING WORK" in SYSTEM_PROMPT
    assert "when it is free" in SYSTEM_PROMPT and "you decide" in SYSTEM_PROMPT
    assert "said to go, start without asking" in SYSTEM_PROMPT


def test_a_download_offer_names_its_model_for_the_button():
    from app.agents.claude import translate
    ev = {"type": "assistant", "message": {"content": [
        {"type": "tool_use", "name": "mcp__persodub__download_model", "input": {"model_id": "gemma"}}]}}
    step = translate(ev)[0]
    assert step["tool"] == "download_model" and step["model"] == "gemma"


def test_a_dub_only_priced_is_not_called_queueing():
    # queue_dub without confirm starts nothing; the chip said "Queueing dubbing"
    # for a question about credits (2026-11-23).
    def label(args):
        return translate({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "name": "mcp__persodub__queue_dub", "input": args}]}})[0]["label"]
    assert label({"video_path": "a.mp4", "target_language": "ko"}) == "Checking the estimate"
    assert label({"video_path": "a.mp4", "target_language": "ko", "confirm": True}) == "Queueing dubbing"


def test_a_plan_only_asked_and_a_cancel_say_what_they_do():
    # A plan said "Erasing subtitles", a price "Extracting subtitles", an
    # erase's cancel "Cancelling dubbing" (F-1, F-3, P-7, 2026-11-29).
    def label(tool, args):
        return translate({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "name": "mcp__persodub__" + tool, "input": args}]}})[0]["label"]
    assert label("erase_subtitles", {"video_path": "a.mp4"}) == "Checking…"
    assert label("erase_subtitles", {"video_path": "a.mp4", "confirm": True}) == "Erasing subtitles"
    assert label("extract_subtitles", {"video_path": "a.mp4", "engine": "perso"}) == "Checking the estimate"
    assert label("extract_subtitles", {"video_path": "a.mp4", "engine": "local"}) == "Extracting subtitles"
    assert label("cancel_dub", {"job_id": "j"}) == "Cancelling…"


def test_the_instructions_do_not_let_the_assistant_choose_the_engine_on_you_decide():
    # "You decide" used to let it pick this machine and quote only that;
    # on a kit whose default is Perso that is the user's money (Windows F36, 2026-10-07).
    from app.agents.claude import SYSTEM_PROMPT
    assert "do not choose where it runs" in SYSTEM_PROMPT
    assert "you may choose for them" not in SYSTEM_PROMPT


def test_the_instructions_name_the_two_ways_as_the_screen_does():
    # Asked to "just dub it", both agents asked back with "이 컴퓨터 / Perso",
    # names the screen never shows (Dub Agent test F36, 2026-11-18).
    from app.agents.claude import SYSTEM_PROMPT
    for name in ("Free (on your PC)", "High quality (credits)", "설치형 무료 모델", "고퀄리티 유료 모델"):
        assert name in SYSTEM_PROMPT
    assert "this machine (free, slower)" not in SYSTEM_PROMPT


def test_the_instructions_keep_the_users_account_details_private():
    # Asked "Who am I signed in as?", the assistant read out the account's
    # email address (Windows test F1, 2026-10-10). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "Never say the user's email address" in SYSTEM_PROMPT
    assert "who is signed in" in SYSTEM_PROMPT


def test_the_instructions_answer_in_the_language_of_the_users_message():
    # An English request was answered in Japanese (Windows test F10,
    # 2026-10-10): "the user's language" was read off something other than
    # the message. Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "the language the user's own message is written in" in SYSTEM_PROMPT
    assert "not the language of the video" in SYSTEM_PROMPT


def test_the_instructions_ask_about_a_dubbing_with_the_tools_own_plan():
    # The assistant wrote its own question before calling queue_dub, and left
    # out the video's length the tool would have given (Windows test F10,
    # 2026-10-10). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "call queue_dub without confirm first" in SYSTEM_PROMPT


def test_the_instructions_say_a_dubbing_takes_audio_files_too():
    # A dubbing takes WAV, FLAC, MP3 and M4A audio. An assistant told that
    # queue_dub is for a video file would turn a song away. Both agents read
    # this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "a whole new dub of a video or an audio file" in SYSTEM_PROMPT
    assert "a folder's videos and audio files" in SYSTEM_PROMPT


def test_the_instructions_take_read_it_again_as_the_voices():
    # "Read all the lines again" was taken for a new translation, and the
    # video was not made again (Windows test F18, 2026-10-10). Both agents
    # read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "read the lines again" in SYSTEM_PROMPT and "not a new translation" in SYSTEM_PROMPT


def test_the_instructions_do_not_take_a_request_or_an_answer_for_a_go():
    # Five videos started at once after the user only answered which
    # language (Windows test F26), and a request naming two dubs and an
    # erase started all three unasked (F28), both on 2026-10-10. Both agents
    # read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "is not a go" in SYSTEM_PROMPT
    assert "each video's length and the total" in SYSTEM_PROMPT


def test_the_instructions_remake_every_voice_for_read_it_all_again():
    # "Read all the lines again" with no line changed remade nothing: only
    # the changed lines could be remade (Windows test F18, 2026-10-11).
    from app.agents.claude import SYSTEM_PROMPT
    assert "every_line=true" in SYSTEM_PROMPT


def test_the_instructions_take_a_short_stop_for_the_running_work():
    # Asked "Stop that." after an earlier question in the same chat, the
    # assistant took it for that question and left the dub running (Windows
    # test F41, 2026-10-11). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "whatever the talk was about before" in SYSTEM_PROMPT
    assert "call list_jobs and cancel the running job straight away" in SYSTEM_PROMPT


def test_the_instructions_keep_tables_out_of_the_reply():
    # The panel draws bold, italics and code and nothing else of markdown
    # (ui/src/agentStrip.mjs replyHtml): a table of the script's lines came
    # out as rows of raw pipes (Mac, 2026-11-13). Both agents read this prompt.
    from app.agents.claude import SYSTEM_PROMPT
    assert "Never write a table" in SYSTEM_PROMPT
    assert "one short line each" in SYSTEM_PROMPT


def test_the_dub_agents_instructions_did_not_change_by_a_letter():
    from app.agents import claude
    assert len(claude.SYSTEM_PROMPT) == 5918
    assert hashlib.sha256(claude.SYSTEM_PROMPT.encode("utf-8")).hexdigest() == \
        "92cc6e004dd1a17557b0100903f180bacc7236e319f56b2827ed172e6ea83efc"


def test_outside_rules_fit_what_claude_code_shows_of_server_instructions():
    # Claude Code shows only the first 4,096 characters of a server's instructions
    # (2,048 before v2.1.296) and cuts the rest; the money rule and the language
    # rule must sit before the older cut.
    from app.agents import claude
    rules = claude.OUTSIDE_RULES
    assert len(rules) <= 4096
    for must_come_early in ("a yes in this chat is not approval", "never ask and confirm in one reply",
                            "ASK BEFORE SPENDING", "FREE WORK STARTS AT ONCE", "Answer in the language"):
        assert 0 <= rules.index(must_come_early) < 2048
    assert "When the tool's answer says the user answers in this chat" in rules and "nothing is shown in the window" in rules
    assert "download_model's answer says where it is approved, the same way" in rules
    for gone in ("may answer in this chat", "puts its Download", "never approval", "panel", "Make-it-editable button"):
        assert gone not in rules
    for inside_only in ("Use only the persodub tools", "You exist only while", "script assistant"):
        assert inside_only not in rules


def test_outside_rules_say_the_tools_open_a_closed_app_themselves():
    # The tool server opens the app (app/mcp_server.py _open_app): asking the user to open it is the old way.
    from app.agents import claude
    rules = claude.OUTSIDE_RULES
    assert "The tools open PersoDub when it is closed." in rules
    assert "If one says it is starting, call it again once; if again, ask the user to look at the PersoDub window." in rules
    assert "ask the user to open it" not in rules and "work only while" not in rules
    assert len(rules) <= 4096


def test_outside_rules_no_longer_send_a_perso_dub_to_a_button_in_the_window():
    # edit_script_line fetches the dub itself on the first edit.
    from app.agents import claude
    rules = claude.OUTSIDE_RULES
    assert "Make it editable" not in rules and "read-only" not in rules
    assert "edit_script_line fetches the dub" in rules
    assert len(rules) <= 4096


def test_outside_rules_leave_a_problem_report_to_the_user():
    # Nothing an assistant writes is sent anywhere: the user writes it, in Send feedback.
    from app.agents import claude
    rules = claude.OUTSIDE_RULES
    assert "report_problem" not in rules
    for said in ("PROBLEMS.", "the user can report it with Send feedback"):
        assert said in rules
    assert len(rules) <= 4096
