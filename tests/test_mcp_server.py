"""The handles the assistant reaches PersoDub through.

The tools are thin: they call the app's own HTTP API and hand the answer back.
What is worth pinning down is WHICH call each one makes -- remake_voices used to
start a whole new job from the script, which is not what "remake the voices"
means to the person asking for it.
"""
import json
import os
import subprocess
import sys

import httpx
import pytest

import app.mcp_server as mcp_server


class _Response:
    def __init__(self, status_code=200, body=None):
        self.status_code = status_code
        self._body = body if body is not None else {}

    def json(self):
        return self._body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise httpx.HTTPStatusError("boom", request=None, response=None)


@pytest.fixture(autouse=True)
def _new_reply(tmp_path, monkeypatch, request):
    """Each test is a reply of its own: the server lives one message long,
    and the asks it keeps on disk go to a folder of this test's own. Unless a
    test is about the asking itself (marked `guard`), the user is taken to
    have had every plan in an earlier reply, so confirm=true goes through."""
    mcp_server._asked.clear()
    mcp_server._outside_put.clear()
    mcp_server._mine.clear()
    monkeypatch.delenv("PERSODUB_APP_PATH", raising=False)   # a closed app in a test is never really opened
    monkeypatch.delenv("CLAUDE_CODE_ENTRYPOINT", raising=False)   # the shell running the tests may be Claude's own
    monkeypatch.setattr(mcp_server, "_ASK_FILE", str(tmp_path / "asked.json"))
    monkeypatch.setattr(mcp_server, "_REPLY", 5)
    if "note_in_the_jobs_file" not in request.node.name:   # no test but that one knocks on a real port
        monkeypatch.setattr(mcp_server, "_note_line_edit", lambda job_id, line: None)
    if not request.node.get_closest_marker("guard"):
        mcp_server._write_asks({t: {"plan": "*", "reply": 4} for t in (
            "queue_dub", "erase_subtitles", "remake_voices", "remake_line_voice",
            "proofread_dub", "change_speaker", "extract_subtitles", "set_default")})
        monkeypatch.setattr(mcp_server, "_forget_ask", lambda tool, plan: None)   # the yes stands all test long
    # queue_dub reads the saved defaults before it starts (which stages are
    # paid). A test that stubs nothing gets an empty one there and the closed
    # app everywhere else, as the real network would answer.
    def default_get(url, **kw):
        if str(url).endswith("/api/setup"):
            return _Response(200, {"defaults": {}})
        raise httpx.ConnectError("connection refused")
    monkeypatch.setattr(mcp_server.httpx, "get", default_get)


def _next_reply():
    """The user's message in between: a fresh server process, one reply on
    (app/api/agent.py numbers them), with the asks of the reply before still on file."""
    mcp_server._asked.clear()
    mcp_server._REPLY += 1


def _as_earlier():
    """Every ask on file, as put in the reply before this one."""
    asks = mcp_server._asks_on_file()
    for tool, value in asks.items():
        asks[tool] = [{**e, "reply": mcp_server._REPLY - 1} for e in mcp_server._ask_entries(value)]
    mcp_server._write_asks(asks)


class _Calls(list):
    """The URLs posted so far, plus the answer the next post is given."""
    answer = _Response(200, {})


@pytest.fixture
def posted(monkeypatch):
    """Record every POST the tools make, and answer with whatever is queued."""
    calls = _Calls()
    calls.answer = _Response(200, {"remade": [2, 5], "skipped": 3})

    def fake_post(url, **kw):
        calls.append(url)
        return calls.answer

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    # The remakes read the job first, to tell a Perso dub from a local one.
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, **kw: _Response(200, {"id": "job7", "dub_mode": "local"}))
    return calls


def test_make_voice_does_not_start_persos_paid_model_from_outside_the_app(posted):
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server.make_voice("Hello.", "en", " Perso ", "1:Mark")
    assert "credits" in str(e.value) and posted == []   # nothing was asked of the app: no credits can have gone


def test_remake_voices_asks_for_the_stale_lines_not_a_whole_new_job(posted):
    assert mcp_server.remake_voices("job7") == {"remade": [2, 5], "skipped": 3}
    # /redub starts a second job in a second folder and respeaks every line.
    assert posted == ["%s/api/dub/jobs/job7/voices/stale" % mcp_server.API]
    assert "redub" not in posted[0]


def test_remake_voices_says_so_plainly_when_the_job_cannot_be_remade(posted):
    posted.answer = _Response(409, {"detail": "This job is still running."})
    with pytest.raises(ValueError, match="still running"):
        mcp_server.remake_voices("job7")


def test_remake_voices_names_a_job_that_is_not_there(posted):
    posted.answer = _Response(404, {"detail": "Unknown job"})
    with pytest.raises(ValueError, match="no such job: job7"):
        mcp_server.remake_voices("job7")


def test_remake_line_voice_asks_for_that_one_line(posted):
    posted.answer = _Response(200, {"line": 3, "ok": True})
    assert mcp_server.remake_line_voice("job7", 3) == {"line": 3, "ok": True}
    assert posted == ["%s/api/dub/jobs/job7/script/3/voice" % mcp_server.API]


# --- change_speaker: the Perso-dub tool with the pay-gate -------------------

@pytest.fixture
def a_perso_job(monkeypatch):
    """change_speaker reads the job first; these tests are about a Perso dub."""
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, **kw: _Response(200, {"id": "job7", "dub_mode": "perso"}))


def test_change_speaker_on_a_local_dub_says_so_before_any_credit_question(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, **kw: _Response(200, {"id": "job7", "dub_mode": "local"}))
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append(a))
    with pytest.raises(ValueError, match="Perso dubbing only"):
        mcp_server.change_speaker("job7", 3)
    assert posted == []

def test_change_speaker_asks_before_spending(monkeypatch, a_perso_job):
    # Without confirm=True nothing may be posted -- the agent must relay the
    # question and only proceed once the user agrees (money rule A).
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append(a))
    out = mcp_server.change_speaker("job7", 3)
    assert out.get("needs_confirmation") is True
    assert "credit" in out.get("message", "").lower()
    assert posted == []


def test_change_speaker_posts_once_confirmed(monkeypatch, a_perso_job):
    calls = []

    def fake_post(url, json=None, timeout=None):
        calls.append((url, json))
        return _Response(200, {"line": 3, "new_speaker": 6})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.change_speaker("job7", 3, confirm=True)
    assert out == {"line": 3, "new_speaker": 6}
    url, body = calls[0]
    assert url == "%s/api/dub/jobs/job7/perso/speaker" % mcp_server.API
    assert body == {"line": 3}


def test_change_speaker_relays_a_refusal(monkeypatch, a_perso_job):
    def fake_post(url, json=None, timeout=None):
        return _Response(409, {"detail": "Only Perso dubbing has server-side speakers."})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    with pytest.raises(ValueError, match="Only Perso dubbing"):
        mcp_server.change_speaker("job7", 3, confirm=True)


def test_get_script_serves_a_perso_dub_through_the_api(monkeypatch):
    # A Perso dub's lines live on Perso's side -- the tool must read them from
    # the app's script endpoint instead of the local files it uses otherwise.
    def fake_get(url, **kw):
        if url.endswith("/api/dub/jobs/jobP"):
            return _Response(200, {"id": "jobP", "status": "done", "dub_mode": "perso"})
        if url.endswith("/api/dub/jobs/jobP/script"):
            return _Response(200, {"lines": [{"line": 1, "text": "Hi", "source": "안녕"}],
                                   "readonly": True})
        raise AssertionError("unexpected GET %s" % url)

    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    lines = mcp_server.get_script("jobP")
    assert lines == [{"line": 1, "text": "Hi", "source": "안녕"}]


def test_a_line_the_assembly_cut_is_over_by_the_cut_as_on_screen(monkeypatch, tmp_path):
    # The agent said 3.01 s (the voice past its slot) where the screen said
    # +1.6 s (what was cut off): checklist F9, 2026-11-29.
    (tmp_path / "clipped_lines.json").write_text(
        '{"clipped": [{"line": 1, "cut_s": 1.6}, {"line": 2, "cut_s": 0.04}]}', encoding="utf-8")
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: {
        "id": "j", "dub_mode": "local", "result": {"out_path": str(tmp_path / "dubbed.mp4")}})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [
        {"line": 1, "over": 3.01, "fits": False}, {"line": 2, "over": 0.3, "fits": False},
        {"line": 3, "over": 0.0, "fits": True}])
    assert [(ln["over"], ln["fits"]) for ln in mcp_server.get_script("j")] == [
        (1.6, False), (0.3, False), (0.0, True)]   # a cut under 0.1 s is no cut, as on screen
    assert [ln["line"] for ln in mcp_server.check_fit("j")] == [1, 2]


def test_check_fit_names_the_lines_that_fall_short_too(monkeypatch, tmp_path):
    # As the screen marks them, too long or too short (checklist F9, 2026-12-19).
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: {
        "id": "j", "dub_mode": "local", "result": {"out_path": str(tmp_path / "dubbed.mp4")}})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [
        {"line": 1, "over": 0.99, "short": 0.0, "fits": False}, {"line": 2, "over": 0.0, "short": 1.9, "fits": True},
        {"line": 3, "over": 0.0, "short": 0.0, "fits": True}])
    assert [ln["line"] for ln in mcp_server.check_fit("j")] == [1, 2]


def test_extract_subtitles_names_the_price_before_spending(monkeypatch):
    # Without confirm=True the tool may only ask /estimate (free) -- never
    # /extract, which is the paid call (money rule A, like change_speaker).
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append(a))
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, params=None, timeout=None: _Response(
            200, {"seconds": 47.0, "credits_estimate": 10, "credits_balance": 120}))
    out = mcp_server.extract_subtitles("/tmp/영상.mp4", engine="perso")
    assert out.get("needs_confirmation") is True
    assert "10" in out.get("message", "")
    assert "120" in out.get("message", "")
    assert posted == []


def test_extract_subtitles_posts_once_confirmed(monkeypatch):
    calls = []

    def fake_post(url, json=None, timeout=None):
        calls.append((url, json, timeout))
        return _Response(200, {"srt_path": "/tmp/영상.srt", "lines": 4})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.extract_subtitles("/tmp/영상.mp4", engine="perso", confirm=True)
    assert out == {"srt_path": "/tmp/영상.srt", "lines": 4}
    url, body, timeout = calls[0]
    assert url == "%s/api/subtitles/extract" % mcp_server.API
    assert body == {"video_path": "/tmp/영상.mp4", "engine": "perso"}
    # Transcription takes minutes -- the ten-second default would cut it off.
    assert timeout >= 600


def test_extract_subtitles_relays_a_refusal(monkeypatch):
    def fake_get(url, params=None, timeout=None):
        return _Response(404, {"detail": "No such video: /tmp/x.mp4"})

    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    with pytest.raises(ValueError, match="No such video"):
        mcp_server.extract_subtitles("/tmp/x.mp4", engine="perso")


def test_cut_clip_posts_the_range_and_needs_no_confirmation(monkeypatch):
    # Free and local: unlike the Perso-paid tools there is no confirm gate.
    calls = []

    def fake_post(url, json=None, timeout=None):
        calls.append((url, json))
        return _Response(200, {"clip_path": "/tmp/영상-clip-10s-25s.mp4",
                               "seconds": 15.0})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.cut_clip("/tmp/영상.mp4", "10", "25")
    assert out["clip_path"].endswith("-clip-10s-25s.mp4")
    url, body = calls[0]
    assert url == "%s/api/clips/cut" % mcp_server.API
    assert body == {"video_path": "/tmp/영상.mp4", "start": "10", "end": "25"}


def test_cut_clip_relays_a_refusal(monkeypatch):
    def fake_post(url, json=None, timeout=None):
        return _Response(422, {"detail": "The clip must start before it ends."})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    with pytest.raises(ValueError, match="start before it ends"):
        mcp_server.cut_clip("/tmp/영상.mp4", "25", "10")


def test_extract_subtitles_asks_which_engine_when_none_is_named(monkeypatch):
    # Free or paid is the user's call -- the tool refuses to pick for them.
    called = []
    monkeypatch.setattr(mcp_server.httpx, "get", lambda *a, **kw: called.append(a))
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: called.append(a))
    with pytest.raises(ValueError, match="local.*perso|perso.*local"):
        mcp_server.extract_subtitles("/tmp/영상.mp4")
    assert called == []


def test_extract_subtitles_local_runs_at_once_for_free(monkeypatch):
    calls = []

    def fake_post(url, json=None, timeout=None):
        calls.append((url, json))
        return _Response(200, {"srt_path": "/tmp/영상.srt", "lines": 2})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.extract_subtitles("/tmp/영상.mp4", engine="local")
    assert out["lines"] == 2
    assert calls[0][1] == {"video_path": "/tmp/영상.mp4", "engine": "local"}


def test_list_videos_shows_only_videos_newest_first(tmp_path):
    import time as _time
    old = tmp_path / "옛날영상.mp4"
    old.write_bytes(b"a" * 1000)
    _time.sleep(0.01)
    new = tmp_path / "새영상.mov"
    new.write_bytes(b"b" * 2000)
    (tmp_path / "문서.pdf").write_bytes(b"x")
    (tmp_path / "._새영상.mov").write_bytes(b"x")     # macOS metadata litter
    (tmp_path / ".숨김.mp4").write_bytes(b"x")
    out = mcp_server.list_videos(str(tmp_path))
    assert [v["name"] for v in out["videos"]] == ["새영상.mov", "옛날영상.mp4"]
    assert out["videos"][0]["path"] == str(new)
    assert out["videos"][0]["size_mb"] >= 0


def test_list_videos_lists_the_audio_a_dubbing_takes_and_no_other(tmp_path, monkeypatch):
    # A dubbing takes WAV, FLAC, MP3 and M4A audio as well as video, so the
    # folder's list is where "the interview in Downloads" becomes a path.
    for name in ("talk.wav", "talk.flac", "TALK.MP3", "talk.m4a", "talk.ogg", "clip.mp4"):
        (tmp_path / name).write_bytes(b"x")
    names = sorted(v["name"] for v in mcp_server.list_videos(str(tmp_path))["videos"])
    assert names == ["TALK.MP3", "clip.mp4", "talk.flac", "talk.m4a", "talk.wav"]
    # The four are the backend's own list (app/media.py), not a copy kept here.
    monkeypatch.setitem(mcp_server.media.AUDIO_CODECS, "ogg", [])
    assert "talk.ogg" in [v["name"] for v in mcp_server.list_videos(str(tmp_path))["videos"]]


def test_the_tools_that_take_audio_say_so_and_name_each_format():
    # The assistant knows a tool by its description alone: one that says
    # "video" only is not offered a song.
    for tool in (mcp_server.list_videos, mcp_server.queue_dub):
        assert "audio" in tool.__doc__
        for fmt in mcp_server.media.AUDIO_CODECS:
            assert fmt.upper() in tool.__doc__, "%s does not name %s" % (tool.__name__, fmt)


def test_list_videos_names_a_folder_that_is_not_there(tmp_path):
    with pytest.raises(ValueError, match="폴더|folder|No such"):
        mcp_server.list_videos(str(tmp_path / "없는폴더"))


def _tmp_video(tmp_path):
    v = tmp_path / "영상.mp4"
    v.write_bytes(b"video-bytes")
    return v


def test_queue_dub_asks_with_the_credit_price_for_perso(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append(a))
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, params=None, timeout=None: _Response(
            200, {"seconds": 47.0, "credits_estimate": 10, "credits_balance": 500}))
    out = mcp_server.queue_dub(str(video), "en", dub_mode="perso")
    assert out.get("needs_confirmation") is True
    # The default model's credits a second (Linnet 4 Lite, 0.24) -- not
    # STT's 1-per-20s, and not the 1 a second every model once cost.
    assert "about 11.3 credits" in out["message"]
    assert "500" in out["message"]
    assert posted == []


def _perso_question(monkeypatch, tmp_path, **kw):
    video = _tmp_video(tmp_path)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **k: pytest.fail("posted"))
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, params=None, timeout=None: _Response(
            200, {"seconds": 47.0, "credits_estimate": 10, "credits_balance": 500}))
    return mcp_server.queue_dub(str(video), "en", dub_mode="perso", **kw)["message"]


def test_queue_dub_quotes_the_default_models_price(monkeypatch, tmp_path):
    # Linnet 4 Lite, what a dubbing nobody chose a model for is made with,
    # costs 0.24 credits a second: 47 s is 11.3, rounded as the page's cost
    # pill rounds (ui/src/draftSetup.mjs persoCost), not 47.
    message = _perso_question(monkeypatch, tmp_path)
    assert "about 11.3 credits" in message
    assert "about 47 credits" not in message


def test_queue_dub_quotes_a_free_plans_default_at_its_price(monkeypatch, tmp_path):
    # A Free plan dubs with Linnet 4 (Lite is refused there, VT40314), at 1
    # credit a second: the workspace's plan comes with the estimate.
    video = _tmp_video(tmp_path)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **k: pytest.fail("posted"))
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, params=None, timeout=None: _Response(
            200, {"seconds": 47.0, "credits_estimate": 10, "credits_balance": 60, "tier": "Free"}))
    message = mcp_server.queue_dub(str(video), "en", dub_mode="perso")["message"]
    assert "about 47 credits" in message
    # The plan names its model, and Lite is said to be refused there, not the
    # default: Claude Code offered "linnet_4_lite (the default model)" to a
    # Free plan (Dub Agent test F35/F45, 2026-11-18).
    assert "with Linnet 4, the Free plan's default" in message
    assert "Perso refuses Linnet 4 Lite on a Free plan" in message


def test_queue_dub_names_the_model_it_priced(monkeypatch, tmp_path):
    assert "with Linnet 4 Lite, the default," in _perso_question(monkeypatch, tmp_path)
    message = _perso_question(monkeypatch, tmp_path, perso_model="wren")
    assert "with Wren will spend" in message and "default" not in message


def test_queue_dubs_text_names_the_ways_as_the_screen_does_and_the_default_by_plan():
    doc = mcp_server.queue_dub.__doc__
    for name in ("Free (on your PC)", "High quality (credits)", "설치형 무료 모델", "고퀄리티 유료 모델"):
        assert name in doc
    # The default follows the plan, and Lite is never offered on a Free plan.
    assert '"linnet_4_lite" (the default' not in doc and "0.24 for the default" not in doc
    assert 'on a Free plan "linnet_4"' in doc and "never offer" in doc


def test_queue_dub_quotes_the_named_models_price(monkeypatch, tmp_path):
    assert "about 282 credits" in _perso_question(monkeypatch, tmp_path, perso_model="nightingale")
    assert "about 9.4 credits" in _perso_question(monkeypatch, tmp_path, perso_model="finch")
    assert "about 47 credits" in _perso_question(monkeypatch, tmp_path, perso_model="wren")


def test_a_model_without_a_known_price_is_quoted_at_one_credit_a_second():
    assert mcp_server._dub_credits(47.0, "SOME_NEW_MODEL") == 47


def test_the_model_prices_are_the_pages_numbers():
    # The page prices a Perso dubbing from its own table (ui/src/persoModels.mjs
    # KNOWN): the agent's question and the cost pill move together or not at all.
    import re
    from pathlib import Path

    from app.perso_client import TTS_MODEL_RATES
    src = (Path(__file__).resolve().parent.parent / "ui" / "src" / "persoModels.mjs").read_text(encoding="utf-8")
    page = {m.group(1): float(m.group(2))
            for m in re.finditer(r'\{ id: "([A-Z0-9_]+)",[^}]*\brate: ([0-9.]+)', src)}
    assert page, "ui/src/persoModels.mjs no longer has rates in KNOWN"
    assert page == TTS_MODEL_RATES


def test_queue_dub_asks_even_for_a_free_local_dub(monkeypatch, tmp_path):
    # Free, but hours of this machine's time -- never started unasked.
    video = _tmp_video(tmp_path)
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append(a))
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, params=None, timeout=None: _Response(
            200, {"seconds": 47.0, "credits_estimate": 0, "credits_balance": None}))
    out = mcp_server.queue_dub(str(video), "en")
    assert out.get("needs_confirmation") is True
    assert posted == []


def test_queue_dub_will_not_take_a_yes_in_the_reply_that_asked(monkeypatch, tmp_path):
    # Claude asked "Proceed?" and answered it itself in the same reply,
    # starting a dubbing the user never agreed to (night test 2026-10-01).
    video = _tmp_video(tmp_path)
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(
        200, {"job_id": "j1", "status": "queued"}))
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, params=None, timeout=None: _Response(
            200, {"seconds": 10.0, "credits_estimate": 0, "credits_balance": None,
                  "defaults": {}}))
    out = mcp_server.queue_dub(str(video), "ja")
    # The plan names the file and the language, not only "Proceed?".
    assert "영상.mp4 into Japanese." in out["message"]
    with pytest.raises(ValueError, match="has not answered yet"):
        mcp_server.queue_dub(str(video), "ja", confirm=True)
    assert posted == []

    _next_reply()   # the user's yes arrives as the next message
    assert mcp_server.queue_dub(str(video), "ja", confirm=True)["job_id"] == "j1"


def test_erase_subtitles_puts_the_plan_first_and_starts_on_the_yes(monkeypatch, tmp_path):
    # Free, but it holds this machine for minutes: "2 dubbing, 1 erase"
    # started the erase without saying which file (night test 2026-10-01).
    video = _tmp_video(tmp_path)
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(
        200, {"job_id": "e1", "status": "queued"}))
    out = mcp_server.erase_subtitles(str(video), area="whole", start=20, end=30)
    assert out["needs_confirmation"] is True
    assert "영상.mp4 from 20s to 30s, anywhere in the frame" in out["message"]
    with pytest.raises(ValueError, match="has not answered yet"):
        mcp_server.erase_subtitles(str(video), area="whole", start=20, end=30, confirm=True)
    assert posted == []

    _next_reply()
    assert mcp_server.erase_subtitles(str(video), area="whole", confirm=True)["job_id"] == "e1"


def test_queue_dub_starts_the_job_once_confirmed(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["url"] = url
        calls["data"] = data
        calls["file_name"] = files["video"][0]
        return _Response(200, {"job_id": "j1", "status": "running"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.queue_dub(str(video), "en", dub_mode="perso",
                               source_language="ko", confirm=True)
    assert out == {"job_id": "j1", "status": "running"}
    assert calls["url"] == "%s/api/dub/start" % mcp_server.API
    # Perso's own name for the language on the Perso path (app/languages.py).
    assert calls["data"]["language"] == "English (US)"
    assert calls["data"]["language_code"] == "en"
    assert calls["data"]["dub_mode"] == "perso"
    assert calls["data"]["source_language_code"] == "ko"
    assert calls["file_name"] == "영상.mp4"
    assert "project" not in calls["data"]   # a file of the user's own: named after itself


def test_queue_dub_of_a_video_in_a_job_folder_keeps_that_jobs_project(monkeypatch, tmp_path):
    # The app's own input.mp4 was handed over and the dub was named "input" (F52, 2026-11-29).
    video = tmp_path / "input.mp4"
    video.write_bytes(b"video-bytes")
    (tmp_path / "job.json").write_text('{"id": "0a1b2c3d", "project": "봄-소풍-60"}', encoding="utf-8")
    calls = {}
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, data=None, files=None, timeout=None: (
        calls.update(data=data) or _Response(200, {"job_id": "j1", "status": "running"})))
    mcp_server.queue_dub(str(video), "en", dub_mode="perso", confirm=True)
    assert calls["data"]["project"] == "봄-소풍-60"
    # And it joins that job's Home card, as Add language does: by name alone it
    # made a second card, which the agent then cancelled (Codex, 2026-11-30).
    assert calls["data"]["project_id"] == "0a1b2c3d"
    (tmp_path / "job.json").write_text('{"id": "9z", "project_id": "1b2c3d4e", "project": "p"}', encoding="utf-8")
    mcp_server.queue_dub(str(video), "en", dub_mode="perso", confirm=True)
    assert calls["data"]["project_id"] == "1b2c3d4e"


def test_queue_dub_takes_a_jobs_id_for_that_jobs_own_video(monkeypatch, tmp_path):
    # The app names the open job by id; the agent guessed its file and took
    # another project's copy of the same name (Mac, Claude, 2026-11-30).
    (tmp_path / "input.mp4").write_bytes(b"video-bytes")
    (tmp_path / "job.json").write_text('{"id": "3c4d5e6f", "project": "garden-tour", "title": "my card"}', encoding="utf-8")
    asked = {}

    def get(url, params=None, **kw):
        if str(url).endswith("/api/dub/jobs/3c4d5e6f"):
            return _Response(200, {"id": "3c4d5e6f", "work_dir": str(tmp_path)})
        if str(url).endswith("/api/subtitles/estimate"):
            asked.update(params)
            return _Response(200, {"seconds": 10})
        return _Response(200, {"defaults": {}})
    monkeypatch.setattr(mcp_server.httpx, "get", get)
    plan = mcp_server.queue_dub("3c4d5e6f", "it")
    assert asked["video_path"] == str(tmp_path / "input.mp4")
    assert plan["message"].startswith("my card into Italian.")
    monkeypatch.setattr(mcp_server, "_REPLY", 6)   # the user's yes comes in the next reply
    calls = {}
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, data=None, files=None, timeout=None: (
        calls.update(data=data) or _Response(200, {"job_id": "j1", "status": "running"})))
    mcp_server.queue_dub("3c4d5e6f", "it", confirm=True)
    assert (calls["data"]["project"], calls["data"]["project_id"]) == ("my card", "3c4d5e6f")


def test_queue_dub_of_a_video_the_app_is_holding_joins_the_job_made_from_it(monkeypatch, tmp_path):
    # list_videos offers the held copy (downloads/<id>/source.mp4) first, and the
    # agent's dub of it was named "source" on a card of its own (Mac, 2026-11-30).
    video = tmp_path / "downloads" / "5e6f7a8b" / "source.mp4"
    video.parent.mkdir(parents=True)
    video.write_bytes(b"video-bytes")
    # "my nasa" is the name the user gave the card: it stays on it.
    jobs = [{"id": "4d5e6f70", "download_id": "5e6f7a8b", "project": "nasa", "title": "my nasa", "project_id": "6f7a8b9c"},
            {"id": "6f7a8b9c", "download_id": "5e6f7a8b", "project": "nasa"},
            {"id": "0000aaaa", "download_id": "other", "project": "x"}]
    answers = {"/api/setup": {"defaults": {}}, "/api/dub/jobs": {"jobs": jobs},
               "/api/downloads": {"downloads": [{"id": "5e6f7a8b", "title": "nasa"}]}}
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, next(v for k, v in answers.items() if str(url).endswith(k))))
    calls = {}
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, data=None, files=None, timeout=None: (
        calls.update(data=data) or _Response(200, {"job_id": "j1", "status": "running"})))
    mcp_server.queue_dub(str(video), "ja", confirm=True)
    assert (calls["data"]["project"], calls["data"]["project_id"]) == ("my nasa", "6f7a8b9c")
    # Held and never dubbed: its own title, on a card of its own.
    jobs.clear()
    mcp_server.queue_dub(str(video), "ja", confirm=True)
    assert calls["data"]["project"] == "nasa" and "project_id" not in calls["data"]


def test_queue_dub_says_local_out_loud_so_the_servers_perso_default_cannot_take_it(monkeypatch, tmp_path):
    # Left unsaid, a local dub went to Perso and cost 10 credits the agent had
    # promised were not needed (Windows F10, 2026-10-07).
    video = _tmp_video(tmp_path)
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["data"] = data
        return _Response(200, {"job_id": "j2", "status": "running", "dub_mode": "local"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "ko", dub_mode="local", confirm=True)
    assert calls["data"]["dub_mode"] == "local"
    assert "perso_model" not in calls["data"]


def test_queue_dub_refuses_a_language_the_voices_cannot_speak(tmp_path):
    video = _tmp_video(tmp_path)
    with pytest.raises(ValueError, match="target_language"):
        mcp_server.queue_dub(str(video), "xx", confirm=True)


def test_queue_dub_takes_omnivoices_languages_when_omnivoice_speaks(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["data"] = data
        return _Response(200, {"job_id": "j3", "status": "running"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "yue", voice="omnivoice", confirm=True)
    assert calls["data"]["language"] == "Cantonese" and calls["data"]["language_code"] == "yue"
    assert calls["data"]["tts_engine"] == "omnivoice"
    with pytest.raises(ValueError, match='voice "qwen3" cannot speak yue: use "omnivoice" for it'):
        mcp_server.queue_dub(str(video), "yue", voice="qwen3", confirm=True)
    # A refusal does not spell out every local code: the count, and the codes
    # of the languages named like what was given.
    with pytest.raises(ValueError) as refused:
        mcp_server.queue_dub(str(video), "Cantonese", voice="omnivoice", confirm=True)
    assert "647 language codes" in str(refused.value) and "yue (Cantonese)" in str(refused.value)
    assert len(str(refused.value)) < 300


def test_queue_dub_without_a_voice_takes_a_language_only_omnivoice_speaks(monkeypatch, tmp_path):
    # No voice named: the app picks the one that speaks it when the dub starts (app/api/dub.py _voice_for).
    video = _tmp_video(tmp_path)
    calls = {}
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda url, data=None, files=None, timeout=None:
                        calls.update(data=data) or _Response(200, {"job_id": "j4", "status": "running"}))
    mcp_server.queue_dub(str(video), "yue", confirm=True)
    assert calls["data"]["language"] == "Cantonese"
    assert "tts_engine" not in calls["data"]     # not named for this dub, so the app chooses


def test_queue_dub_takes_a_moss_language_with_moss_and_refuses_it_with_qwen(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    with pytest.raises(ValueError, match='use "moss" or "omnivoice" for it'):
        mcp_server.queue_dub(str(video), "el", voice="qwen3", confirm=True)
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["data"] = data
        return _Response(200, {"job_id": "j3", "status": "queued"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "el", voice="moss", confirm=True)
    assert calls["data"]["language"] == "Greek" and calls["data"]["language_code"] == "el"


def test_queue_dub_refuses_hunyuan_for_a_language_it_cannot_translate(tmp_path):
    video = _tmp_video(tmp_path)
    with pytest.raises(ValueError, match='translator "hunyuan" cannot translate into el'):
        mcp_server.queue_dub(str(video), "el", voice="moss", translator="hunyuan", confirm=True)


def test_queue_dub_names_every_separation_it_takes_and_passes_the_roformer_through(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    with pytest.raises(ValueError, match='separation must be "local", "roformer", "perso" or empty'):
        mcp_server.queue_dub(str(video), "en", separation="mdx", confirm=True)
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["data"] = data
        return _Response(200, {"job_id": "j2", "status": "queued"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "en", separation="roformer", confirm=True)
    assert calls["data"]["sep_engine"] == "roformer"


def test_queue_dub_passes_the_named_translator_through(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["data"] = data
        return _Response(200, {"job_id": "j2", "status": "queued"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "en", translator="gemini", confirm=True)
    assert calls["data"]["translate_engine"] == "gemini"


def _job_answer(monkeypatch, status, project="회사소개"):
    monkeypatch.setattr(
        mcp_server.httpx, "get",
        lambda url, **kw: _Response(200, {"id": "j1", "status": status,
                                          "project": project}))


def test_cancel_dub_takes_a_waiting_job_out_at_once(monkeypatch):
    # Leaving the line loses nothing, so the user's ask is confirmation enough.
    _job_answer(monkeypatch, "queued")
    calls = []

    def fake_post(url, **kw):
        calls.append(url)
        return _Response(200, {"job_id": "j1", "status": "cancelled"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.cancel_dub("j1", "running")
    assert out == {"job_id": "j1", "status": "cancelled"}
    assert calls == ["%s/api/dub/jobs/j1/cancel" % mcp_server.API]


def test_cancel_dub_stops_a_running_job_at_once(monkeypatch):
    # No second question: a cancel is urgent, and asking again meant the job
    # was sometimes finished before the user could answer (user, 2026-09-01).
    # "Cancel it" IS the confirmation.
    _job_answer(monkeypatch, "running")
    calls = []

    def fake_post(url, **kw):
        calls.append(url)
        return _Response(200, {"job_id": "j1", "status": "cancelling"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.cancel_dub("j1", "running")
    assert out == {"job_id": "j1", "status": "cancelling"}
    assert calls == ["%s/api/dub/jobs/j1/cancel" % mcp_server.API]


def test_cancel_dub_says_so_when_the_job_is_already_finished(monkeypatch):
    _job_answer(monkeypatch, "done")
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append(a))
    with pytest.raises(ValueError, match="done"):
        mcp_server.cancel_dub("j1", "running")
    assert posted == []


def test_that_earlier_one_cancels_nothing_in_a_conversation_that_started_no_job(monkeypatch):
    # A new conversation, "아까 그거 취소하고 대신 이거 해줘": both assistants cancelled the erase
    # another conversation had running (checklist F55, 2026-12-19). 0 cancels, and the line to ask with.
    def fake_get(url, **kw):
        if url.endswith("/api/dub/jobs"):
            return _Response(200, {"jobs": [{"id": "e9", "kind": "erase", "status": "running", "project": "city-walk"}]})
        return _Response(200, {"id": "e9", "kind": "erase", "status": "running", "project": "city-walk"})

    posted = []
    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(200, {"job_id": "e9", "status": "cancelling"}))
    with pytest.raises(mcp_server.Refusal, match=r"Nothing was cancelled.*Ask the user which.*city-walk \(erase, running, id e9\)"):
        mcp_server.cancel_dub("e9", "earlier")
    assert posted == []
    # The user then names it, or says to stop what is running: that goes at once, as before.
    assert mcp_server.cancel_dub("e9", "named")["status"] == "cancelling"
    with pytest.raises(mcp_server.Refusal, match='refers_to must be "running", "named" or "earlier"'):
        mcp_server.cancel_dub("e9", "")


def test_that_earlier_one_is_a_job_this_conversation_started_replies_ago(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: _Response(200, {"job_id": "e1", "status": "queued"}))
    mcp_server.erase_subtitles(str(video), area="whole", confirm=True)
    # Inside the app the next reply is a new process: only the file beside the asks remembers.
    mcp_server._mine.clear()
    _job_answer(monkeypatch, "running")
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(200, {"job_id": "e1", "status": "cancelling"}))
    assert mcp_server.cancel_dub("e1", "earlier") == {"job_id": "e1", "status": "cancelling"}
    assert posted == ["%s/api/dub/jobs/e1/cancel" % mcp_server.API]


def test_the_tools_words_say_what_the_checklist_found_missing():
    def doc(tool):
        return " ".join(tool.__doc__.split())
    # F8 (2026-12-20): Codex showed the script without each line's time.
    assert "show every line as the screen's table does: its number, its time (start-end), the source words and the translation" in doc(mcp_server.get_script)
    # F57: the card was "Up next" (대기 중) before, and both assistants still said so.
    assert "In progress card" in doc(mcp_server.queue_dub) and "진행 중 on a Korean one" in doc(mcp_server.queue_dub)
    assert "Up next" not in doc(mcp_server.queue_dub) and "대기 중" not in doc(mcp_server.queue_dub)
    # F55: how the user pointed at the job is part of the call.
    assert '"earlier" cancels only a job this conversation itself started' in doc(mcp_server.cancel_dub)
    # K15: nothing sends the assistant to get_job_status between the voice tools.
    assert "put_voice_on_video and save_voice wait for it themselves" in doc(mcp_server.make_voice)
    assert "call save_voice in this same reply" in doc(mcp_server.put_voice_on_video)
    assert "Check get_job_status says done first" not in doc(mcp_server.save_voice)


def test_cancel_dub_names_a_job_that_is_not_there(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, **kw: _Response(404, {}))
    with pytest.raises(ValueError, match="no such job"):
        mcp_server.cancel_dub("ghost", "running")


def test_the_stdio_server_actually_serves_every_tool():
    # Registration alone is not delivery: `python -m app.mcp_server` stops at
    # the __main__ run block, so a tool defined below it imports fine (and
    # passes every test above) yet never reaches the assistant. cancel_dub
    # shipped exactly that way on 2026-09-01. This speaks to the server the
    # one way the CLIs do -- over stdio -- and reads the list it hands out.
    import json
    import os
    import subprocess
    import sys
    # A real handshake, one message at a time: piling all three lines in and
    # closing stdin raced the server's own shutdown-on-EOF, which sometimes ate
    # the answer (flaky 2026-09-01).
    proc = subprocess.Popen(
        [sys.executable, "-m", "app.mcp_server"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        # The server speaks UTF-8 whatever the machine's own code page is: a
        # Korean Windows reads a pipe as cp949 unless told, and stopped at the
        # first Korean name in a tool description (2026-11-19).
        text=True, encoding="utf-8", env={**os.environ, "PERSODUB_API": "http://127.0.0.1:1"},
        cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

    def say(msg):
        proc.stdin.write(json.dumps(msg) + "\n")
        proc.stdin.flush()

    def hear(want_id):
        while True:
            line = proc.stdout.readline()
            if not line:
                raise AssertionError("the server hung up before answering")
            try:
                m = json.loads(line)
            except ValueError:
                continue
            if m.get("id") == want_id:
                return m

    try:
        say({"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                        "clientInfo": {"name": "probe", "version": "0"}}})
        hear(1)
        say({"jsonrpc": "2.0", "method": "notifications/initialized"})
        say({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        served = {t["name"] for t in hear(2)["result"]["tools"]}
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
    from app.agents.claude import TOOL_LABELS
    missing = set(TOOL_LABELS) - served
    assert not missing, "promised to the assistant but never served: %s" % sorted(missing)
    # The other way round is the 0.6.5 bug: the table is the allow list, so a
    # served tool it lacks makes Claude ask a permission nobody can grant.
    # sign_in_chatgpt and the two Perso workspace tools are for a user's own Claude only: inside the app they are refused, so they are not allowed there.
    unallowed = served - set(TOOL_LABELS) - {"sign_in_chatgpt", "list_perso_workspaces", "set_perso_workspace"}
    assert not unallowed, "served but never allowed: %s" % sorted(unallowed)


def test_the_stdio_server_hands_a_users_claude_the_working_rules():
    # `instructions` is what a client shows its model at connect time, so it is
    # read the way a client reads it: started for real, over stdio. Inside the
    # app it stays the one sentence it always was; started by a user's own
    # Claude (PERSODUB_OUTSIDE=1) it is the rules for working the app's window.
    import json
    import os
    import subprocess
    import sys

    def instructions(extra_env):
        env = {k: v for k, v in os.environ.items() if k != "PERSODUB_OUTSIDE"}
        proc = subprocess.Popen(
            [sys.executable, "-m", "app.mcp_server"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, encoding="utf-8",
            env={**env, "PERSODUB_API": "http://127.0.0.1:1", **extra_env},
            cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        try:
            proc.stdin.write(json.dumps(
                {"jsonrpc": "2.0", "id": 1, "method": "initialize",
                 "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                            "clientInfo": {"name": "probe", "version": "0"}}}) + "\n")
            proc.stdin.flush()
            while True:
                line = proc.stdout.readline()
                if not line:
                    raise AssertionError("the server hung up before answering")
                try:
                    m = json.loads(line)
                except ValueError:
                    continue
                if m.get("id") == 1:
                    return m["result"]["instructions"]
        finally:
            proc.stdin.close()
            proc.wait(timeout=10)

    assert "PersoDub window" in instructions({"PERSODUB_OUTSIDE": "1"})
    assert instructions({}) == (
        "Tools for reading and rewriting a PersoDub dubbing script. In PersoDub a "
        "script is not on-screen subtitles -- it is what a voice actor reads, so "
        "changing the words changes the audio. Every line has a fixed slot of time, "
        "and a line too long to be spoken inside it has fits=false.")


def test_burn_subtitles_posts_the_preset_and_needs_no_confirmation(monkeypatch):
    calls = {}

    def fake_post(url, json=None, timeout=None):
        calls["url"] = url
        calls["json"] = json
        return _Response(200, {"out_path": "/v/쇼츠-sub-variety.mp4",
                               "preset": "variety"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.burn_subtitles("/v/쇼츠.mp4", preset="variety")
    assert out["out_path"].endswith("-sub-variety.mp4")
    assert calls["url"] == "%s/api/subtitles/burn" % mcp_server.API
    assert calls["json"] == {"video_path": "/v/쇼츠.mp4", "srt_path": "",
                             "preset": "variety"}


def test_burn_subtitles_relays_a_refusal(monkeypatch):
    def fake_post(url, json=None, timeout=None):
        return _Response(404, {"detail": "No subtitle file to lay on."})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    with pytest.raises(ValueError, match="No subtitle file"):
        mcp_server.burn_subtitles("/v/쇼츠.mp4")


def test_queue_dub_names_the_missing_model_instead_of_a_raw_error(monkeypatch, tmp_path):
    # The app refuses with 409 {"missing": [...]} when a chosen engine's model is not
    # downloaded. Relayed raw, the agent could only tell the user "an error" (2026-09-04).
    video = _tmp_video(tmp_path)
    detail = {"missing": [{"id": "gemma", "name": "Gemma 3", "bytes": 7600000000}],
              "total_bytes": 7600000000, "free_bytes": 10**11}
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda *a, **kw: _Response(409, {"detail": detail}))
    with pytest.raises(ValueError) as e:
        mcp_server.queue_dub(str(video), "en", translator="gemma", confirm=True)
    msg = str(e.value)
    assert "Gemma 3" in msg and "7.6 GB" in msg
    assert "Settings" in msg and "hunyuan" in msg
    assert "{" not in msg, "no raw dict for the agent to parrot"


def test_queue_dub_keeps_a_plain_string_refusal_as_is(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda *a, **kw: _Response(409, {"detail": "A dub is already running"}))
    with pytest.raises(ValueError, match="A dub is already running"):
        mcp_server.queue_dub(str(video), "en", confirm=True)


def test_queue_dub_relays_what_this_computer_cannot_do(monkeypatch, tmp_path):
    # app/room.py's refusals: too little memory (422), too little room (507).
    video = _tmp_video(tmp_path)
    for status, detail in ((422, "Dubbing needs 8 GB of memory on this computer."),
                           (507, "Not enough space. Needs 8.2 GB, 1.1 GB free.")):
        monkeypatch.setattr(mcp_server.httpx, "post",
                            lambda *a, _r=_Response(status, {"detail": detail}), **kw: _r)
        with pytest.raises(ValueError) as e:
            mcp_server.queue_dub(str(video), "en", confirm=True)
        assert str(e.value) == detail


def test_remaking_voices_relays_a_full_disk(monkeypatch):
    detail = "Not enough space. Needs 3.0 GB, 0.5 GB free."
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda *a, **kw: _Response(507, {"detail": detail}))
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, **kw: _Response(200, {"id": "j1", "dub_mode": "local"}))
    with pytest.raises(ValueError, match="Not enough space"):
        mcp_server.remake_line_voice("j1", 1)
    with pytest.raises(ValueError, match="Not enough space"):
        mcp_server.remake_voices("j1")


# ---- setup tools (2026-09-04): the agent can see, change and complete the setup

def test_get_setup_reports_stages_models_and_keys(monkeypatch):
    payload = {"defaults": {"translator": "hunyuan", "stt": "local"},
               "choices": {"translator": ["hunyuan", "gemma", "gemini"]},
               "models": [{"id": "gemma", "name": "Gemma 3", "bytes": 7600000000,
                           "state": "downloading", "progress": 41}],
               "keys": {"perso": True, "gemini": False}}
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, params=None, timeout=None: _Response(200, payload))
    out = mcp_server.get_setup()
    assert out["defaults"]["translator"] == "hunyuan"
    assert out["models"][0]["gb"] == 7.6
    # state keeps the app's own word -- the same one download_model answers
    # with -- and the percentage rides beside it. Rewriting state to
    # "downloading 41%" left the two tools speaking different languages about
    # the same model.
    assert out["models"][0]["state"] == "downloading"
    assert out["models"][0]["progress_text"] == "downloading 41%"
    assert out["keys"] == {"perso": True, "gemini": False}


def test_get_setup_prices_every_model_from_the_estimates_table(monkeypatch):
    # Asked what Nightingale costs with no video, the agent knew only the two
    # prices queue_dub's text named (2026-11-23).
    from app.perso_client import TTS_MODEL_RATES
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, params=None, timeout=None: _Response(200, {}))
    rates = mcp_server.get_setup()["perso_rates"]
    assert set(rates) == {m.lower() for m in TTS_MODEL_RATES}
    assert rates["nightingale"] == TTS_MODEL_RATES["NIGHTINGALE"]


def test_get_setup_leaves_a_state_without_progress_alone(monkeypatch):
    payload = {"models": [{"id": "whisper", "name": "Whisper", "bytes": 3000000000,
                           "state": "not_downloaded"}]}
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, params=None, timeout=None: _Response(200, payload))
    out = mcp_server.get_setup()
    assert out["models"][0]["state"] == "not_downloaded"
    assert "progress_text" not in out["models"][0]


class _Unreadable(_Response):
    def json(self):
        raise ValueError("not json")


class _SetupApp:
    """get_setup's app: the catalog rows it answers, the ledger's word per pack id, and what was asked of the ledger."""
    def __init__(self, monkeypatch, rows, ledger=None, outside=True):
        self.rows = rows
        self.ledger = ledger or {}
        self.asked = []   # (path, params) of every ledger read
        monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
        monkeypatch.setattr(mcp_server.runtime, "url", lambda name: "http://127.0.0.1:53124")
        monkeypatch.setattr(mcp_server.httpx, "get", self.get)

    def get(self, url, params=None, **kw):
        path = url[url.index("/api/"):]
        if path == "/api/setup":
            return _Response(200, {"models": [dict(r) for r in self.rows]})
        self.asked.append((path, params))
        said = self.ledger[path.rsplit("/", 1)[1]]
        if isinstance(said, Exception):
            raise said
        return said if isinstance(said, _Response) else _Response(200, {"state": said, "reason": ""})

    def states(self):
        return {m["id"]: m["state"] for m in mcp_server.get_setup()["models"]}


def _row(id, state, role="pack"):
    return {"id": id, "role": role, "name": id, "bytes": 1, "state": state}


def test_get_setup_outside_calls_a_pack_the_ledger_has_waiting_downloading(monkeypatch):
    # The window's shell writes its stamp ~3 s after the ledger takes the yes; the catalog says not_downloaded until then.
    app = _SetupApp(monkeypatch, [_row("engine", "not_downloaded")], {"engine": "waiting"})
    assert app.states() == {"engine": "downloading"}
    assert app.asked == [("/api/outside/packs/engine", {"peek": "true"})]


def test_get_setup_outside_agrees_with_download_model_that_installing_on_a_row_not_downloading_is_a_lost_install(monkeypatch):
    app = _SetupApp(monkeypatch, [_row("engine", "not_downloaded")], {"engine": "installing"})
    assert app.states() == {"engine": "not_downloaded"}


@pytest.mark.parametrize("said", ["none", "failed"])
def test_get_setup_outside_leaves_a_pack_as_the_catalog_said_when_the_ledger_has_nothing_going(monkeypatch, said):
    app = _SetupApp(monkeypatch, [_row("engine", "not_downloaded")], {"engine": said})
    assert app.states() == {"engine": "not_downloaded"}


def test_get_setup_outside_asks_the_ledger_only_about_a_pack_not_ready_or_downloading(monkeypatch):
    app = _SetupApp(monkeypatch, [_row("a", "ready"), _row("b", "downloading"), _row("c", "paused"),
                                  _row("m1", "not_downloaded", role="tts"), _row("d", "not_downloaded")],
                    {"c": "waiting", "d": "none", "m1": "waiting"})
    assert app.states() == {"a": "ready", "b": "downloading", "c": "downloading", "m1": "not_downloaded", "d": "not_downloaded"}
    assert [p for p, _ in app.asked] == ["/api/outside/packs/c", "/api/outside/packs/d"]


@pytest.mark.parametrize("said", [_Response(500, {}), httpx.ReadTimeout("slow"), _Unreadable()])
def test_get_setup_outside_still_answers_when_the_ledger_cannot(monkeypatch, said):
    app = _SetupApp(monkeypatch, [_row("engine", "not_downloaded")], {"engine": said})
    assert app.states() == {"engine": "not_downloaded"}


def test_get_setup_outside_stops_asking_after_the_first_ledger_read_that_fails(monkeypatch):
    app = _SetupApp(monkeypatch, [_row("a", "not_downloaded"), _row("b", "not_downloaded")],
                    {"a": httpx.ReadTimeout("slow"), "b": "waiting"})
    assert app.states() == {"a": "not_downloaded", "b": "not_downloaded"}
    assert [p for p, _ in app.asked] == ["/api/outside/packs/a"]


def test_get_setup_inside_the_app_asks_the_ledger_nothing(monkeypatch):
    app = _SetupApp(monkeypatch, [_row("engine", "not_downloaded")], {"engine": "waiting"}, outside=False)
    assert app.states() == {"engine": "not_downloaded"} and app.asked == []


@pytest.mark.parametrize("tool", [
    lambda: mcp_server.get_setup(),
    lambda: mcp_server.set_default("translator", "gemma"),
    lambda: mcp_server.download_model("gemma"),
])
def test_the_setup_tools_say_the_app_is_closed(monkeypatch, tool):
    # The tools reach the app over HTTP on this machine, so a refused
    # connection means PersoDub itself is not open. Saying that beats handing
    # the assistant a raw httpx error to guess at.
    def refuse(*a, **kw):
        raise httpx.ConnectError("connection refused")

    monkeypatch.setattr(mcp_server.httpx, "get", refuse)
    monkeypatch.setattr(mcp_server.httpx, "post", refuse)
    with pytest.raises(ValueError, match="PersoDub is not running"):
        tool()


def test_outside_the_closed_app_is_called_by_the_name_the_user_knows(monkeypatch):
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    assert str(mcp_server._offline()) == "PersoDub is not running. Ask the user to open it."


def test_outside_the_app_is_found_through_runtime_json(tmp_path, monkeypatch):
    (tmp_path / "runtime.json").write_text('{"backend_url": "http://127.0.0.1:53124"}', encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    assert mcp_server._api() == "http://127.0.0.1:53124"


def test_inside_the_app_the_address_it_was_given_stands(tmp_path, monkeypatch):
    (tmp_path / "runtime.json").write_text('{"backend_url": "http://127.0.0.1:53124"}', encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    assert mcp_server._api() == mcp_server.API


def test_outside_a_closed_app_says_so_even_with_last_launchs_address(tmp_path, monkeypatch):
    # runtime.json still holds the last launch's address after the app closes;
    # knocking there is refused, and that must read as "not running".
    (tmp_path / "runtime.json").write_text('{"backend_url": "http://127.0.0.1:53124"}', encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)

    def refuse(*a, **kw):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(mcp_server.httpx, "get", refuse)
    with pytest.raises(ValueError, match="PersoDub is not running"):
        mcp_server.get_setup()


class _ClosedApp:
    """Outside, PersoDub closed: its backend answers at `url` from `up_at`
    seconds on the tool server's clock (never, when None). Starting it only
    records the argument list; nothing runs and nothing sleeps."""
    url = "http://127.0.0.1:53124"

    def __init__(self, monkeypatch, tmp_path, up_at=None, platform="darwin", stale=False,
                 exe=os.path.join("PersoDub.app", "Contents", "MacOS", "PersoDub")):
        self.up_at, self.stale = up_at, stale
        self.exe = tmp_path / exe
        self.exe.parent.mkdir(parents=True, exist_ok=True)
        self.exe.write_text("")
        self.started = []   # (argv, keyword arguments) of every start
        self.clock = _Clock()
        monkeypatch.setattr(mcp_server, "OUTSIDE", True)
        monkeypatch.setattr(mcp_server, "time", self.clock)
        monkeypatch.setattr(mcp_server, "_app_started", None, raising=False)
        monkeypatch.setattr(sys, "platform", platform)
        # A pretend Mac hands the path over the way a Mac writes it, whatever machine runs this.
        monkeypatch.setenv("PERSODUB_APP_PATH", self.exe.as_posix() if platform == "darwin" else str(self.exe))
        monkeypatch.setattr(subprocess, "Popen", lambda argv, **kw: self.started.append((argv, kw)))
        monkeypatch.setattr(mcp_server.runtime, "url", lambda name: self.url if self.stale or self.up() else "")
        monkeypatch.setattr(mcp_server.httpx, "get", self.get)
        monkeypatch.setattr(mcp_server.httpx, "post", self.get)

    def up(self):
        return self.up_at is not None and self.clock.now >= self.up_at

    def get(self, url, **kw):
        if not self.up():
            raise httpx.ConnectError("refused")
        return _Response(200, {"asked": url})


def test_outside_a_running_app_is_not_started_again(tmp_path, monkeypatch):
    app = _ClosedApp(monkeypatch, tmp_path, up_at=0)
    assert mcp_server._api() == _ClosedApp.url
    assert app.started == [] and app.clock.slept_at == []


def test_outside_a_closed_app_is_opened_once_and_the_call_carries_on(tmp_path, monkeypatch):
    app = _ClosedApp(monkeypatch, tmp_path, up_at=2)
    assert mcp_server._api() == _ClosedApp.url
    # The bundle, not the binary inside it: a binary started directly cannot hand over to the updater.
    [(argv, kw)] = app.started
    # By its full path: the kit's bin folder comes first on this program's PATH.
    assert argv == ["/usr/bin/open", "-a", (tmp_path / "PersoDub.app").as_posix()]
    assert kw["stdout"] == subprocess.DEVNULL   # stdout is Claude's channel to this tool server
    assert app.clock.slept_at == [0, 0.5, 1.0, 1.5]


def test_outside_an_app_that_does_not_come_up_is_called_starting_and_not_started_twice(tmp_path, monkeypatch):
    app = _ClosedApp(monkeypatch, tmp_path)
    with pytest.raises(mcp_server.Refusal, match=r"^PersoDub is starting but is not ready yet\. Try again in a moment\.$"):
        mcp_server._api()
    assert app.clock.now == 40 and len(app.started) == 1
    with pytest.raises(mcp_server.Refusal, match="is starting"):   # within the minute: the wait alone
        mcp_server._api()
    assert len(app.started) == 1
    app.clock.now = 200
    with pytest.raises(mcp_server.Refusal, match="is starting"):
        mcp_server._api()
    assert len(app.started) == 2


def test_outside_last_launchs_address_refused_opens_the_app_and_the_call_goes_through(tmp_path, monkeypatch):
    # runtime.json keeps the last launch's address after the app closes, so a
    # closed app is mostly an address that refuses, not a missing one.
    app = _ClosedApp(monkeypatch, tmp_path, up_at=3, stale=True)
    assert mcp_server._api_get("/api/setup", timeout=10.0).json() == {"asked": _ClosedApp.url + "/api/setup"}
    assert mcp_server._api_post("/api/dub", timeout=10.0).json() == {"asked": _ClosedApp.url + "/api/dub"}
    assert len(app.started) == 1


@pytest.mark.parametrize("app_path", [None, "gone"])
def test_outside_with_nothing_to_open_the_closed_app_is_refused_as_before(tmp_path, monkeypatch, app_path):
    app = _ClosedApp(monkeypatch, tmp_path)
    if app_path is None:
        monkeypatch.delenv("PERSODUB_APP_PATH")
    else:
        monkeypatch.setenv("PERSODUB_APP_PATH", str(tmp_path / app_path))
    with pytest.raises(mcp_server.Refusal, match=r"^PersoDub is not running\. Ask the user to open it\.$"):
        mcp_server._api()
    app.stale = True   # last launch's address, refused
    with pytest.raises(mcp_server.Refusal, match=r"^PersoDub is not running\. Ask the user to open it\.$"):
        mcp_server._api_post("/api/dub", timeout=10.0)
    assert app.started == [] and app.clock.slept_at == []


def test_inside_the_app_nothing_is_started(tmp_path, monkeypatch):
    app = _ClosedApp(monkeypatch, tmp_path)
    monkeypatch.setattr(mcp_server, "OUTSIDE", False)
    assert mcp_server._api() == mcp_server.API
    with pytest.raises(mcp_server.Refusal, match="^PersoDub is not running$"):
        mcp_server._api_get("/api/setup")
    assert app.started == []


def test_on_windows_the_apps_exe_itself_is_started_detached(tmp_path, monkeypatch):
    app = _ClosedApp(monkeypatch, tmp_path, up_at=1, platform="win32", exe="PersoDub.exe")
    assert mcp_server._api() == _ClosedApp.url
    [(argv, kw)] = app.started
    assert argv == [str(tmp_path / "PersoDub.exe")]
    assert kw["creationflags"] == 0x00000008   # DETACHED_PROCESS: no console, not tied to the tool server's
    assert kw["stdout"] == subprocess.DEVNULL


def test_on_windows_the_app_gets_claudes_environment_without_this_tool_servers_own(tmp_path, monkeypatch):
    # The app hands its environment on to its backend and its own assistant's tool server:
    # PERSODUB_OUTSIDE there would make that one "outside", ELECTRON_RUN_AS_NODE would run
    # the exe as plain Node, and the kit's bin folder put first is this program's alone.
    given = {"Path": r"C:\Windows\system32", "PERSODUB_OUTSIDE": "1", "PYTHONPATH": r"C:\repo",
             "PERSODUB_KIT_DIR": r"C:\kit", "PERSODUB_BIN_DIR": r"C:\kit\bin", "PERSODUB_APP_PATH": r"C:\app\P.exe",
             "ELECTRON_RUN_AS_NODE": "1", "LOCALAPPDATA": r"C:\local",
             # Claude Code's own session: its token must not reach the app, and the in-app assistant's
             # claude command refuses to start inside another session when CLAUDECODE is set.
             "CLAUDECODE": "1", "claude_code_something": "x", "CLAUDE_CODE_MESSAGING_TOKEN": "t"}
    monkeypatch.setattr(mcp_server, "_ENV_AS_GIVEN", given, raising=False)
    monkeypatch.setenv("PATH", r"C:\kit\bin" + os.pathsep + r"C:\Windows\system32")
    app = _ClosedApp(monkeypatch, tmp_path, up_at=1, platform="win32", exe=os.path.join("PersoDub", "PersoDub.exe"))
    mcp_server._api()
    [(argv, kw)] = app.started
    assert kw["env"] == {"Path": r"C:\Windows\system32", "LOCALAPPDATA": r"C:\local"}
    # Claude's working folder (the user's project) would stay locked while the app runs.
    assert kw["cwd"] == str(tmp_path / "PersoDub")


def test_a_refused_post_is_sent_twice_at_most_with_one_start(tmp_path, monkeypatch):
    # A refused connection sent nothing: once more after the app is up, never a third time.
    app = _ClosedApp(monkeypatch, tmp_path, up_at=3, stale=True)
    sent = []

    def refuse(url, **kw):
        sent.append(url)
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(mcp_server.httpx, "post", refuse)
    with pytest.raises(mcp_server.Refusal, match=r"^PersoDub is not running\. Ask the user to open it\.$"):
        mcp_server._api_post("/api/dub", timeout=10.0)
    assert len(sent) == 2 and len(app.started) == 1


@pytest.mark.parametrize("error", [httpx.ReadTimeout, httpx.ConnectTimeout, httpx.ReadError])
def test_a_post_that_may_have_arrived_is_never_sent_again(tmp_path, monkeypatch, error):
    # A timeout or a broken answer may follow work the app already started: it is not
    # a closed app, so nothing is opened, nothing is sent again and the error stays as it was.
    app = _ClosedApp(monkeypatch, tmp_path, up_at=0)
    sent = []

    def fail(url, **kw):
        sent.append(url)
        raise error("no answer")

    monkeypatch.setattr(mcp_server.httpx, "post", fail)
    with pytest.raises(error):
        mcp_server._api_post("/api/dub", timeout=10.0)
    assert len(sent) == 1 and app.started == []


def test_an_app_that_could_not_be_started_is_not_waited_for(tmp_path, monkeypatch):
    app = _ClosedApp(monkeypatch, tmp_path, up_at=1)

    def cannot(argv, **kw):
        raise OSError("not a program")

    monkeypatch.setattr(subprocess, "Popen", cannot)
    with pytest.raises(mcp_server.Refusal, match=r"^PersoDub is not running\. Ask the user to open it\.$"):
        mcp_server._api()
    assert app.clock.slept_at == []
    # Nothing was started, so the next call starts it rather than waiting on nothing.
    monkeypatch.setattr(subprocess, "Popen", lambda argv, **kw: app.started.append((argv, kw)))
    assert mcp_server._api() == _ClosedApp.url and len(app.started) == 1


@pytest.mark.parametrize("minutes_ago, opened", [(1, False), (11, True), (None, True)])
def test_an_app_updating_itself_is_not_opened(tmp_path, monkeypatch, minutes_ago, opened):
    # The shell marks runtime.json just before it quits to install an update; opening the
    # app then would race the installer. A mark over 10 minutes old is a failed update.
    app = _ClosedApp(monkeypatch, tmp_path, up_at=10_001)
    app.clock.now = 10_000
    kit = tmp_path / "kit"
    kit.mkdir()
    marked = {} if minutes_ago is None else {"app_updating_at": (10_000 - minutes_ago * 60) * 1000}
    (kit / "runtime.json").write_text(json.dumps(marked), encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(kit))
    if opened:
        assert mcp_server._api() == _ClosedApp.url and len(app.started) == 1
    else:
        with pytest.raises(mcp_server.Refusal, match=r"^PersoDub is updating itself\. Try again in a few minutes\.$"):
            mcp_server._api()
        assert app.started == [] and app.clock.slept_at == []


def test_queue_dub_says_the_app_is_closed_too(monkeypatch, tmp_path):
    # Not only the setup tools: every call in mcp_server goes through
    # _api_get/_api_post, so the POST that actually starts a dub answers with
    # the same sentence instead of a raw ConnectError (2026-09-06).
    video = _tmp_video(tmp_path)

    def refuse(*a, **kw):
        raise httpx.ConnectError("connection refused")

    monkeypatch.setattr(mcp_server.httpx, "post", refuse)
    with pytest.raises(ValueError, match="PersoDub is not running"):
        mcp_server.queue_dub(str(video), "en", confirm=True)


def test_set_default_posts_one_stage_and_relays_a_refusal(monkeypatch):
    posted = {}

    def fake_post(url, json=None, data=None, files=None, timeout=None):
        posted["url"] = url
        posted["json"] = json
        if json.get("translator") == "hunyuan":
            return _Response(503, {"detail": "Settings need a desktop install (no kit.env found)"})
        return _Response(200, {"defaults": {"translator": "gemma"}})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.set_default("translator", "gemma")
    assert posted["url"].endswith("/api/setup") and posted["json"] == {"translator": "gemma"}
    assert out["defaults"]["translator"] == "gemma"
    with pytest.raises(ValueError, match="desktop install"):
        mcp_server.set_default("translator", "hunyuan")


def test_download_model_never_downloads_it_only_offers_the_button(monkeypatch):
    # Codex once sent confirm=true itself and started 7.6 GB before asking
    # (Windows full test, 2026-09-25). Inside the app only the user's press on the chat's
    # button starts a download: this tool posts nothing, whatever it is given.
    rows = {"models": [{"id": "gemma", "name": "Gemma 3", "bytes": 7600000000, "state": "not_downloaded"}]}
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, params=None, timeout=None: _Response(200, rows))
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url))
    out = mcp_server.download_model("gemma")
    assert out["button_shown"] is True and out["gb"] == 7.6 and out["id"] == "gemma"
    assert "only when the user presses" in out["message"]
    assert posted == []
    assert mcp_server.download_model("gemma", confirm=True) == out
    assert posted == []


def test_download_models_description_is_true_wherever_it_is_read():
    # Claude desktop reads no server instructions: this text and the tool's answers are its whole guide,
    # and a download can be approved by a button (inside the app, or outside with chat off) or a yes in the chat.
    import asyncio
    tool = next(t for t in asyncio.run(mcp_server.mcp.list_tools()) if t.name == "download_model")
    text = " ".join(tool.description.split())
    assert "only when the user presses" not in text
    assert "confirm=true starts only what the user approved" in text
    assert "Never say a download has started unless this tool's answer says so" in text
    assert "sizes come from get_setup" in text


def test_download_model_says_when_it_is_already_there_or_unknown(monkeypatch):
    rows = {"models": [{"id": "hunyuan", "name": "Hunyuan", "bytes": 1100000000, "state": "ready"}]}
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, params=None, timeout=None: _Response(200, rows))
    assert mcp_server.download_model("hunyuan")["state"] == "ready"
    with pytest.raises(ValueError, match="No such model"):
        mcp_server.download_model("llama")


def test_queue_dub_knows_persos_languages_on_the_perso_path_only(monkeypatch, tmp_path):
    from app import languages
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    video = _tmp_video(tmp_path)
    with pytest.raises(ValueError, match="target_language"):
        mcp_server.queue_dub(str(video), "ne", confirm=True)          # Perso's code for Nepali: no local voice has it
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["data"] = data
        return _Response(200, {"job_id": "j1", "status": "running"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.queue_dub(str(video), "hi", dub_mode="perso", confirm=True)
    assert out["job_id"] == "j1"
    assert calls["data"]["language"] == "Hindi" and calls["data"]["language_code"] == "hi"


def test_queue_dub_passes_the_perso_voice_model_and_refuses_one_the_language_lacks(monkeypatch, tmp_path):
    from app import languages
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    video = _tmp_video(tmp_path)
    # Refused before anything is asked or started, naming the model and the language.
    with pytest.raises(ValueError, match="Wren.*English \\(Australia\\)"):
        mcp_server.queue_dub(str(video), "en-AU", dub_mode="perso", perso_model="wren")
    calls = []

    def fake_post(url, data=None, files=None, timeout=None):
        calls.append(data)
        return _Response(200, {"job_id": "j1", "status": "running"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "ko", dub_mode="perso", perso_model="wren", confirm=True)
    assert calls[-1]["perso_model"] == "WREN"
    # Not named: the app picks. Named for a local dubbing: it does not apply.
    mcp_server.queue_dub(str(video), "ko", dub_mode="perso", confirm=True)
    mcp_server.queue_dub(str(video), "ko", perso_model="wren", confirm=True)
    assert "perso_model" not in calls[-2] and "perso_model" not in calls[-1]


# --- fetching a link, and rubbing out subtitles ------------------------------

def test_download_video_waits_until_the_file_is_really_there(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda url, **kw: _Response(200, {"id": "d1"}))
    answers = [
        _Response(200, {"status": "downloading", "percent": 40}),
        _Response(200, {"status": "ready", "path": "/w/downloads/d1/source.mp4",
                        "title": "a clip", "duration_sec": 61.0}),
    ]
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: answers.pop(0))
    monkeypatch.setattr(mcp_server.time, "sleep", lambda _s: None)
    assert mcp_server.download_video("https://example.com/v") == {
        "path": "/w/downloads/d1/source.mp4", "title": "a clip",
        "duration_sec": 61.0, "download_id": "d1",
    }


def test_download_video_repeats_the_reason_a_link_failed(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda url, **kw: _Response(200, {"id": "d1"}))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, {"status": "failed", "error": "This video is private."}))
    with pytest.raises(ValueError, match="private"):
        mcp_server.download_video("https://example.com/v")


def test_erase_subtitles_turns_bottom_into_the_bottom_quarter(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    monkeypatch.setattr(mcp_server.media, "video_size", lambda p: (608, 1080))
    calls = {}

    def fake_post(url, data=None, files=None, timeout=None):
        calls["url"], calls["data"] = url, data
        return _Response(200, {"job_id": "e1", "status": "running"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.erase_subtitles(str(video), area="bottom", start=20, end=30, confirm=True)
    # The id is in a sentence to pass on: neither assistant said it, of one job
    # or of a folder's two (checklist F11 and F27, 2026-12-20).
    assert out == {"job_id": "e1", "status": "running",
                   "area_used": "the bottom quarter of the frame",
                   "message": "It is in the queue. Tell the user so and say its job id to them, written out: e1."}
    assert calls["url"] == "%s/api/erase" % mcp_server.API
    assert calls["data"]["area"] == "[810, 1080, 0, 608]"
    # One call does the cut and the erase -- not cut_clip and then this.
    assert calls["data"]["trim_start"] == "20" and calls["data"]["trim_end"] == "30"


def test_erase_subtitles_asks_the_app_where_the_subtitles_are_first(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    posted = []

    def fake_post(url, data=None, files=None, timeout=None):
        posted.append(url)
        if url.endswith("/suggest"):
            return _Response(200, {"found": True, "area": [614, 847, 23, 571],
                                   "width": 608, "height": 1080})
        return _Response(200, {"job_id": "e1", "status": "queued"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.erase_subtitles(str(video), confirm=True)
    assert posted == ["%s/api/erase/suggest" % mcp_server.API,
                      "%s/api/erase" % mcp_server.API]
    assert out["area_used"] == "where the subtitles were found"


def test_erase_subtitles_passes_a_box_through_and_names_the_whole_frame(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    calls = []

    def fake_post(url, data=None, files=None, timeout=None):
        calls.append(data["area"])
        return _Response(200, {"job_id": "e1", "status": "running"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.erase_subtitles(str(video), area=[660, 800, 0, 608], confirm=True)
    mcp_server.erase_subtitles(str(video), area="whole", confirm=True)
    assert calls == ["[660, 800, 0, 608]", "whole"]


def test_erase_subtitles_says_plainly_that_the_eraser_is_not_installed(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: _Response(
        409, {"detail": {"reason": "pack_missing", "pack": "subtitle-eraser"}}))
    with pytest.raises(ValueError, match="not installed on this computer"):
        mcp_server.erase_subtitles(str(video), area="whole", confirm=True)


def test_erase_subtitles_refuses_a_video_that_is_not_there(tmp_path):
    with pytest.raises(ValueError, match="No such video"):
        mcp_server.erase_subtitles(str(tmp_path / "nope.mp4"), area="whole")


def test_save_erased_returns_where_the_file_went(monkeypatch):
    posted = {}

    def fake_post(url, json=None, timeout=None):
        posted["url"], posted["json"] = url, json
        return _Response(200, {"path": "/Users/x/Downloads/clip (no subtitles).mp4"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    out = mcp_server.save_erased("e1")
    assert out["path"].endswith("(no subtitles).mp4")
    assert posted["url"] == "%s/api/erase/e1/save" % mcp_server.API
    assert posted["json"] == {}


def test_get_job_status_of_an_erase_carries_the_percent_and_the_file(monkeypatch):
    def fake_get(url, **kw):
        if url.endswith("/api/dub/jobs/e1"):
            return _Response(200, {"status": "done", "kind": "erase", "logs": []})
        return _Response(200, {"percent": 100, "done": True,
                               "result": {"out_path": "/w/day/clip_erase/erased.mp4"},
                               "check": {"frames_checked": 114, "frames_with_text": 0,
                                         "sample_times": []}})

    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    out = mcp_server.get_job_status("e1")
    assert out["percent"] == 100 and out["done"] is True
    assert out["result_path"].endswith("erased.mp4")
    # "Is it really gone?" -- the agent can answer it without opening the video.
    assert out["check"]["frames_with_text"] == 0


def test_make_voice_starts_a_job_and_save_voice_says_where_it_went(monkeypatch):
    posted = []

    def fake_post(url, json=None, timeout=None):
        posted.append((url, json))
        return _Response(200, {"path": "/d/One.mp3"} if url.endswith("/save") else {"job_id": "v1", "status": "queued"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    _job_answer(monkeypatch, "done")
    assert mcp_server.make_voice("One. Two.", language="ko")["job_id"] == "v1"
    assert mcp_server.save_voice("v1")["path"] == "/d/One.mp3"
    # No voice named: the app takes the model's first.
    assert posted == [("%s/api/voice" % mcp_server.API, {"text": "One. Two.", "language": "ko", "model": "supertonic"}),
                      ("%s/api/voice/v1/save" % mcp_server.API, {"audio": "mp3"})]


def test_put_voice_on_video_places_lines_and_save_voice_writes_the_video(monkeypatch):
    posted = []

    def fake_post(url, json=None, timeout=None):
        posted.append((url, json))
        return _Response(200, {"path": "/d/One.mp4"} if url.endswith("/save") else {"video_seconds": 10.0, "status": "running", "lines": [
            {"n": 1, "text": "One.", "start": 0.5, "seconds": 1.2, "made": True, "placed": True}]})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    _job_answer(monkeypatch, "done")
    # A video is not put on before the user said what stays of its own sound (owner, 2026-12-21): nothing is sent.
    with pytest.raises(mcp_server.Refusal, match="Ask the user first what to keep"):
        mcp_server.put_voice_on_video("v1", video_path="~/clip.mp4", starts={"1": 0.5})
    assert posted == []
    out = mcp_server.put_voice_on_video("v1", video_path="~/clip.mp4", starts={"1": 0.5}, sound="background")
    # status: "running" while the video's speech is being taken out (the tool's words say to follow it).
    assert out == {"video_seconds": 10.0, "status": "running", "lines": [{"line": 1, "start": 0.5, "seconds": 1.2, "text": "One."}]}
    mcp_server.put_voice_on_video("v1", sound="none")
    assert mcp_server.save_voice("v1", format="mp4", sound="none")["path"] == "/d/One.mp4"
    assert mcp_server.save_voice("v1", format="mp3", sound="none")["path"] == "/d/One.mp4"   # sound is the video's: not sent for a voice alone
    assert posted == [("%s/api/voice/v1/place" % mcp_server.API, {"video_path": "~/clip.mp4", "starts": {"1": 0.5}, "sound": "background"}),
                      ("%s/api/voice/v1/place" % mcp_server.API, {"starts": {}, "sound": "none"}),
                      ("%s/api/voice/v1/save" % mcp_server.API, {"audio": "mp4", "sound": "none"}),
                      ("%s/api/voice/v1/save" % mcp_server.API, {"audio": "mp3"})]


def test_placing_and_saving_wait_for_a_voice_job_that_is_still_working(monkeypatch):
    # "Make a voice, put it on this video, move sentence 2 to 5 s and save": the place answered
    # "running" (the speech being taken out), the routes refuse a running job, and the assistant
    # ended its reply with nothing saved (checklist K15, 2026-12-20). The tools wait instead.
    statuses = ["queued", "running", "running", "done", "running", "done"]
    order = []

    def fake_get(url, **kw):
        order.append("get")
        return _Response(200, {"id": "v1", "kind": "voice", "status": statuses.pop(0)})

    def fake_post(url, json=None, timeout=None):
        order.append(url.rsplit("/", 1)[-1])
        return _Response(200, {"path": "/d/One.mp4"} if url.endswith("/save") else {"video_seconds": 10.0, "status": "running", "lines": []})

    slept = []
    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    monkeypatch.setattr(mcp_server.time, "sleep", slept.append)
    assert mcp_server.put_voice_on_video("v1", video_path="~/clip.mp4", starts={"2": 5}, sound="none")["status"] == "running"
    assert mcp_server.save_voice("v1", format="mp4") == {"path": "/d/One.mp4"}
    assert order == ["get", "get", "get", "get", "place", "get", "get", "save"]
    assert slept == [mcp_server.VOICE_POLL] * 4


def test_a_voice_job_still_working_after_the_wait_says_to_call_again_and_saves_nothing(monkeypatch):
    posted = []
    now = [0.0]
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url))
    monkeypatch.setattr(mcp_server.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(mcp_server.time, "sleep", lambda s: now.__setitem__(0, now[0] + s))
    _job_answer(monkeypatch, "running")
    with pytest.raises(mcp_server.Refusal, match="still working.*call this tool again now"):
        mcp_server.save_voice("v1", format="mp4")
    assert now[0] == mcp_server.VOICE_WAIT < 60   # under a minute a call: a CLI may cut a longer one off
    # Behind other work in the queue it will not be done by calling again: said to the user instead.
    _job_answer(monkeypatch, "queued")
    with pytest.raises(mcp_server.Refusal, match="waiting in the queue behind other work"):
        mcp_server.put_voice_on_video("v1", starts={"2": 5})
    assert posted == []


def test_make_voice_names_the_model_that_is_not_downloaded(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: _Response(409, {"detail": {
        "missing": [{"id": "supertonic-3", "name": "Supertonic 3", "bytes": 401000000}], "purpose": "making a voice"}}))
    with pytest.raises(mcp_server.Refusal, match=r"Supertonic 3 \(0\.4 GB\)"):
        mcp_server.make_voice("One.")


def test_get_job_status_of_a_voice_counts_its_lines(monkeypatch):
    def fake_get(url, **kw):
        if url.endswith("/api/dub/jobs/v1"):
            return _Response(200, {"status": "running", "kind": "voice", "logs": ["line 1/2"]})
        return _Response(200, {"seconds": None, "lines": [{"made": True}, {"made": False}]})

    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    out = mcp_server.get_job_status("v1")
    assert (out["lines"], out["lines_made"], out["seconds"]) == (2, 1, None)
    assert "percent" not in out   # the dub's stages are not this job's


JOBS = {"jobs": [
    {"id": "e1", "kind": "erase", "status": "running", "project": "clip8"},
    {"id": "d2", "kind": "dub", "status": "queued", "project": "clip9"},
    {"id": "d3", "kind": "dub", "status": "done", "project": "clip7"},
]}


def test_list_jobs_names_what_is_running_so_stop_it_can_find_a_job(monkeypatch):
    # "Stop the subtitle erase" -- work started on the screen has an id nobody
    # has seen, and without this the assistant had nothing to cancel by
    # (user, 2026-09-09).
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, JOBS))
    out = mcp_server.list_jobs()
    assert [j["id"] for j in out] == ["e1", "d2"]
    assert out[0] == {"id": "e1", "kind": "erase", "title": "clip8", "status": "running",
                      "language_code": None, "project_id": "e1"}


def test_list_jobs_says_which_dubbings_are_languages_of_one_video(monkeypatch):
    # Add language: the second dubbing names the first as its project; a job
    # saved before that field existed is a project of its own.
    jobs = {"jobs": [
        {"id": "d5", "kind": "dub", "status": "done", "project": "cats", "language_code": "en",
         "project_id": "d4"},
        {"id": "d4", "kind": "dub", "status": "done", "project": "cats", "language_code": "ko"},
    ]}
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, jobs))
    out = mcp_server.list_jobs(active_only=False)
    assert [(j["project_id"], j["language_code"]) for j in out] == [("d4", "en"), ("d4", "ko")]


def test_list_jobs_can_list_the_finished_ones_too(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, JOBS))
    assert [j["id"] for j in mcp_server.list_jobs(active_only=False)] == ["e1", "d2", "d3"]


def test_list_videos_names_the_videos_the_app_is_holding(monkeypatch, tmp_path):
    held = tmp_path / "source.mp4"
    held.write_bytes(b"video-bytes")
    (tmp_path / "in the folder.mp4").write_bytes(b"video-bytes")
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, {"downloads": [{"status": "ready", "path": str(held), "title": "a fetched link"},
                            {"status": "downloading", "path": "", "title": "not yet"}]}))
    out = mcp_server.list_videos(str(tmp_path))
    assert out["videos"][0]["name"] == "a fetched link"
    assert out["videos"][0]["held"] is True
    assert "not yet" not in [v["name"] for v in out["videos"]]
    # The order alone was not enough: one assistant left the held ones out and one put them
    # after the folder's (checklist F5, 2026-12-20). The answer says it, before the list.
    assert (out["held"], out["in_folder"], out["total"]) == (1, 2, 3)
    assert out["note"].startswith("The first 1 videos (held=true) are not files of this folder")
    assert "or put into the app" in out["note"]   # a dropped file is held too (downloads_upload): Windows heard it called a link, 2026-12-21
    assert "Show them to the user FIRST, at the top of your list" in out["note"]
    assert list(out).index("note") < list(out).index("videos")


def test_list_videos_still_lists_the_folder_when_the_app_is_closed(monkeypatch, tmp_path):
    (tmp_path / "clip.mp4").write_bytes(b"video-bytes")

    def closed(url, **kw):
        raise httpx.ConnectError("nope")

    monkeypatch.setattr(mcp_server.httpx, "get", closed)
    out = mcp_server.list_videos(str(tmp_path))
    assert [v["name"] for v in out["videos"]] == ["clip.mp4"]
    assert "note" not in out and "held" not in out   # nothing held: nothing to say about it


# --- what the agent is told when a tool says no --------------------------

def test_a_refusal_keeps_its_reason_for_the_agent():
    # mcp >= 2.2 hands the agent "Error executing tool X" and nothing else for
    # any exception that is not a ToolError: the kit shipped 2.2.0 while the
    # dev venv had 2.0.0, and eleven refused dubs in the 0.6.2 full test came
    # back as "등록 오류" with no reason (2026-09-16).
    from mcp.server.mcpserver.exceptions import ToolError
    with pytest.raises(ToolError, match="dub_mode"):
        mcp_server.queue_dub("x.mp4", "en", dub_mode="cloud")


def test_queue_dub_names_the_perso_credits_a_local_dub_will_spend(monkeypatch, tmp_path):
    # "Local" dub, but the saved defaults send transcription through Perso:
    # the agent told the user it was free (0.6.2 full test, F30) and never
    # said the balance (F35).
    video = _tmp_video(tmp_path)
    asked = []

    def fake_get(url, params=None, timeout=None):
        asked.append((url, params))
        if url.endswith("/api/setup"):
            return _Response(200, {"defaults": {"stt": "perso", "separation": "local"}})
        return _Response(200, {"seconds": 10.0, "credits_estimate": 1, "credits_balance": 500})

    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: pytest.fail("posted"))
    out = mcp_server.queue_dub(str(video), "en")
    assert out["needs_confirmation"] is True
    assert "free" not in out["message"]
    assert "Perso" in out["message"] and "about 0.5 credits" in out["message"] and "500" in out["message"]
    # Separation is 0.05 a second as speech-to-text is (perso.ai/pricing, 2026-11-29): 5 was said for 10 s, 0.5 taken.
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, params=None, timeout=None, headers=None: _Response(
        200, {"defaults": {"stt": "perso", "separation": "perso"}} if url.endswith("/api/setup")
        else {"seconds": 10.0, "credits_estimate": 1, "credits_balance": 500}))
    assert "about 1 credits" in mcp_server.queue_dub(str(video), "en")["message"]   # two stages, 10 s
    # The balance comes from the perso estimate, not the local one.
    assert any(p and p.get("engine") == "perso" for _u, p in asked)


# --- a paid choice is asked about before it becomes the default ---------------

def test_set_default_asks_before_a_choice_that_spends_credits(monkeypatch):
    # "음성 인식만 페르소로" -- the assistant switched STT_ENGINE to perso before
    # asking anything. The user said no to the dub and the default stayed paid,
    # so every later dub would have spent credits (Windows full test, F35).
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append((a, kw)) or _Response(200, {}))
    for stage, choice in (("stt", "perso"), ("separation", "perso"), ("dub_mode", "perso"), ("translator", "gemini"),
                          # Spelled any other way too: the app saves a choice trimmed and
                          # lowercased, and "Gemini" became the default unasked (2026-10-10).
                          ("translator", "Gemini"), ("dub_mode", "PERSO"), ("stt", " perso")):
        out = mcp_server.set_default(stage, choice)
        assert out["needs_confirmation"] is True and "every" in out["message"]
    assert posted == []


def test_set_default_changes_a_paid_choice_once_confirmed_and_a_free_one_at_once(monkeypatch):
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda url, json=None, timeout=None: posted.append(json) or _Response(200, {"defaults": {}}))
    mcp_server.set_default("stt", "perso", confirm=True)
    mcp_server.set_default("stt", "local")
    mcp_server.set_default("translator", "gemma")
    mcp_server.set_default("translator", "Gemini", confirm=True)
    assert posted == [{"stt": "perso"}, {"stt": "local"}, {"translator": "gemma"}, {"translator": "gemini"}]


def test_set_default_refuses_a_stage_or_choice_it_does_not_have_before_posting(monkeypatch):
    # The app passes over a stage it does not know, so "Translator" changed
    # nothing and said nothing (2026-10-10).
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: posted.append((a, kw)) or _Response(200, {}))
    with pytest.raises(ValueError, match="Unknown stage: Translator"):
        mcp_server.set_default("Translator", "hunyuan")
    with pytest.raises(ValueError, match="translator must be one of"):
        mcp_server.set_default("translator", "nope")
    assert posted == []


@pytest.mark.guard
def test_set_default_will_not_save_a_paid_default_on_a_yes_nobody_was_asked_for(monkeypatch):
    # confirm=true on the first call saved a paid default straight away: like
    # every paid tool, the plan with its cost reaches the user first.
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda url, json=None, timeout=None: posted.append(json) or _Response(200, {"defaults": {}}))
    with pytest.raises(ValueError, match="spends credits"):
        mcp_server.set_default("translator", "gemini", confirm=True)
    mcp_server.set_default("translator", "Gemini")
    with pytest.raises(ValueError, match="has not answered yet"):
        mcp_server.set_default("translator", "gemini", confirm=True)
    assert posted == []

    _next_reply()   # the user's yes arrives as the next message
    mcp_server.set_default("translator", "gemini", confirm=True)
    assert posted == [{"translator": "gemini"}]


def test_queue_dub_takes_the_engines_for_this_dub_only(monkeypatch, tmp_path):
    # One dub through Perso transcription is a choice about that dub: it must
    # not take changing the default for every dub to get it.
    video = _tmp_video(tmp_path)
    sent = {}

    def fake_post(url, data=None, files=None, timeout=None, **kw):
        sent.update(data or {})
        return _Response(200, {"job_id": "j1", "status": "queued"})

    monkeypatch.setattr(mcp_server.httpx, "post", fake_post)
    mcp_server.queue_dub(str(video), "en", stt="perso", separation="local", confirm=True)
    assert sent["stt_engine"] == "perso" and sent["sep_engine"] == "local"


def test_queue_dub_prices_the_engines_named_for_this_dub(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)

    def fake_get(url, params=None, timeout=None):
        if url.endswith("/api/setup"):
            return _Response(200, {"defaults": {"stt": "local", "separation": "local"}})
        return _Response(200, {"seconds": 10.0, "credits_estimate": 2, "credits_balance": 500})

    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: pytest.fail("posted"))
    out = mcp_server.queue_dub(str(video), "en", stt="perso")
    assert "about 0.5 credits" in out["message"] and "500" in out["message"] and "free" not in out["message"]
    with pytest.raises(ValueError, match="stt"):
        mcp_server.queue_dub(str(video), "en", stt="whisper")


def _gemini_default(monkeypatch):
    def fake_get(url, params=None, timeout=None):
        if url.endswith("/api/setup"):
            return _Response(200, {"defaults": {"stt": "local", "separation": "local", "translator": "gemini"}})
        return _Response(200, {"seconds": 30.0, "credits_estimate": 0, "credits_balance": None})
    monkeypatch.setattr(mcp_server.httpx, "get", fake_get)


def test_queue_dub_says_a_gemini_translation_spends_the_users_quota(monkeypatch, tmp_path):
    # set_default asks before Gemini becomes the default because it spends the
    # user's Gemini API quota, yet a Gemini dub's plan said it "runs free on
    # this machine" (2026-10-10).
    video = _tmp_video(tmp_path)
    _gemini_default(monkeypatch)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: pytest.fail("posted"))
    for translator in ("gemini", ""):   # named for this dub, or the saved default
        message = mcp_server.queue_dub(str(video), "ko", translator=translator)["message"]
        assert "free" not in message and "Gemini API quota" in message
    message = mcp_server.queue_dub(str(video), "ko", translator="hunyuan")["message"]
    assert "runs free on this machine" in message and "quota" not in message


@pytest.mark.guard
def test_queue_dub_will_not_start_a_gemini_dub_on_a_yes_nobody_was_asked_for(monkeypatch, tmp_path):
    video = _tmp_video(tmp_path)
    _gemini_default(monkeypatch)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: pytest.fail("posted"))
    with pytest.raises(ValueError, match="spends credits"):
        mcp_server.queue_dub(str(video), "ko", confirm=True)


# --- a Perso dub's voices are remade by Perso, and that is asked first -------

class _PersoApp:
    """The app's side of one Perso dub: what it answers, and what was posted."""

    def __init__(self, monkeypatch, edit=None, lines=None):
        self.edit = {"available": True, "reason": "", "nightingale": False,
                     "retranslate_available": True, "working": None,
                     "unfetched": False, "error": None, **(edit or {})}
        self.lines = lines or []
        self.posted = []
        self.answer = _Response(200, {"line": 3, "ok": True, "credits": 2})
        monkeypatch.setattr(mcp_server.httpx, "get", self.get)
        monkeypatch.setattr(mcp_server.httpx, "post", self.post)

    def get(self, url, **kw):
        if url.endswith("/perso/edit"):
            return _Response(200, self.edit)
        if url.endswith("/script"):
            return _Response(200, {"lines": self.lines})
        return _Response(200, {"id": "job7", "status": "done", "dub_mode": "perso",
                               "result": {"out_path": "/nowhere/dubbed.mp4"}})

    def post(self, url, json=None, timeout=None, **kw):
        self.posted.append((url.replace(mcp_server.API, ""), json))
        return self.answer


def test_remaking_a_perso_line_asks_before_spending(monkeypatch):
    app = _PersoApp(monkeypatch)
    out = mcp_server.remake_line_voice("job7", 3)
    assert out["needs_confirmation"] is True and "credit" not in out["message"].lower()
    assert app.posted == []


def test_remaking_a_perso_line_goes_to_perso_once_confirmed(monkeypatch):
    app = _PersoApp(monkeypatch)
    assert mcp_server.remake_line_voice("job7", 3, confirm=True)["credits"] == 2
    assert app.posted == [("/api/dub/jobs/job7/perso/script/3/voice", {"confirm": True})]


def test_a_nightingale_dub_is_sent_to_proofread_instead(monkeypatch):
    app = _PersoApp(monkeypatch, edit={"nightingale": True})
    with pytest.raises(ValueError, match="proofread_dub"):
        mcp_server.remake_line_voice("job7", 3, confirm=True)
    assert app.posted == []


def test_a_perso_dub_voiced_on_this_computer_stays_on_this_computer(monkeypatch):
    from app.perso_edit import LOCAL_VOICE
    app = _PersoApp(monkeypatch, edit={"available": False, "reason": LOCAL_VOICE})
    mcp_server.remake_line_voice("job7", 3)
    assert app.posted == [("/api/dub/jobs/job7/script/3/voice", None)]


def test_a_perso_dub_that_cannot_be_edited_now_is_not_voiced_here_instead(monkeypatch):
    app = _PersoApp(monkeypatch, edit={"available": False, "reason": "This job is still running."})
    with pytest.raises(ValueError, match="still running"):
        mcp_server.remake_line_voice("job7", 3, confirm=True)
    assert app.posted == []


def test_perso_refusals_reach_the_agent_with_their_reason(monkeypatch):
    app = _PersoApp(monkeypatch)
    app.answer = _Response(402, {"detail": "Perso credits are used up. Recharge to continue."})
    with pytest.raises(ValueError, match="credits are used up"):
        mcp_server.remake_line_voice("job7", 3, confirm=True)


def test_remake_voices_on_a_perso_dub_sends_each_changed_line_to_perso(monkeypatch):
    lines = [{"line": 1, "voice_stale": False}, {"line": 2, "voice_stale": True},
             {"line": 3, "voice_stale": True}]
    app = _PersoApp(monkeypatch, lines=lines)
    out = mcp_server.remake_voices("job7")
    assert out["needs_confirmation"] is True and "2 voices" in out["message"]
    assert "credit" not in out["message"].lower()
    assert app.posted == []

    _next_reply()   # the user's yes is the next message
    out = mcp_server.remake_voices("job7", confirm=True)
    assert out == {"remade": [2, 3], "skipped": 1, "credits": 4}
    assert [p[0] for p in app.posted] == ["/api/dub/jobs/job7/perso/script/2/voice",
                                          "/api/dub/jobs/job7/perso/script/3/voice"]


# The screen remakes a Perso dub's line voices in one press with no word of
# credits (owner, 2026-11-19 and 2026-12-01); the tool server asks first, and
# is not stricter than that: a yes the user gave is a yes, the tool is not "paid".
@pytest.mark.guard
def test_a_perso_line_voice_confirm_is_not_refused_as_paid(monkeypatch):
    app = _PersoApp(monkeypatch)
    assert mcp_server.remake_line_voice("job7", 3, confirm=True)["credits"] == 2
    assert app.posted == [("/api/dub/jobs/job7/perso/script/3/voice", {"confirm": True})]


@pytest.mark.guard
def test_remake_voices_confirm_on_a_perso_dub_is_not_refused_as_paid(monkeypatch):
    app = _PersoApp(monkeypatch, lines=[{"line": 2, "voice_stale": True}])
    assert mcp_server.remake_voices("job7", confirm=True)["remade"] == [2]
    assert [p[0] for p in app.posted] == ["/api/dub/jobs/job7/perso/script/2/voice"]


def test_remake_voices_totals_the_credits_to_2_decimals(monkeypatch):
    lines = [{"line": n, "voice_stale": True} for n in (1, 2, 3)]
    _PersoApp(monkeypatch, lines=lines)
    costs = iter([0.48, 0.48, 0.36])   # 0.48 + 0.48 + 0.36 is 1.3199999999999998 as floats
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, json=None, timeout=None, **kw:
                        _Response(200, {"line": 1, "ok": True, "credits": next(costs)}))
    mcp_server.remake_voices("job7")
    _next_reply()
    assert mcp_server.remake_voices("job7", confirm=True)["credits"] == 1.32


def test_remake_voices_on_a_perso_dub_with_nothing_changed_asks_nothing(monkeypatch):
    app = _PersoApp(monkeypatch, lines=[{"line": 1, "voice_stale": False}])
    assert mcp_server.remake_voices("job7") == {"remade": [], "skipped": 1}
    assert app.posted == []


def test_translating_a_perso_dub_again_changes_words_only_and_asks_nothing(monkeypatch):
    app = _PersoApp(monkeypatch)
    app.answer = _Response(200, {"changed": []})
    assert mcp_server.retranslate_lines("job7", [2]) == {"changed": []}
    assert app.posted == [("/api/dub/jobs/job7/retranslate", {"lines": [2]})]


def test_translating_again_with_a_translator_not_downloaded_names_it(monkeypatch):
    # A Hunyuan project whose model is gone: the app's 409 download dialog
    # payload, said as a sentence rather than relayed raw.
    app = _PersoApp(monkeypatch)
    app.answer = _Response(409, {"detail": {"missing": [
        {"id": "hunyuan", "name": "Hunyuan 1.8B", "bytes": 1100000000}]}})
    with pytest.raises(ValueError, match=r"Hunyuan 1\.8B \(1\.1 GB\)"):
        mcp_server.retranslate_lines("job7", [2])


def test_proofread_asks_then_starts(monkeypatch):
    app = _PersoApp(monkeypatch)
    out = mcp_server.proofread_dub("job7")
    assert out["needs_confirmation"] is True and "credits" in out["message"]
    assert "free" not in out["message"]
    assert app.posted == []
    app.answer = _Response(200, {"started": True, "fetch_only": False})
    _next_reply()   # the user's yes is the next message
    assert mcp_server.proofread_dub("job7", confirm=True)["started"] is True
    assert app.posted == [("/api/dub/jobs/job7/perso/proofread", {"confirm": True})]


def test_proofread_names_the_free_first_one_on_nightingale(monkeypatch):
    _PersoApp(monkeypatch, edit={"nightingale": True})
    assert "first time on this dubbing is free" in mcp_server.proofread_dub("job7")["message"]


def test_proofread_is_refused_when_perso_has_nothing_to_go_over(monkeypatch):
    app = _PersoApp(monkeypatch, edit={"retranslate_available": False})
    with pytest.raises(ValueError, match="nothing to redo"):
        mcp_server.proofread_dub("job7", confirm=True)
    assert app.posted == []


def test_a_proofread_never_fetched_is_fetched_without_asking(monkeypatch):
    app = _PersoApp(monkeypatch, edit={"available": False, "unfetched": True,
                                       "retranslate_available": False})
    app.answer = _Response(200, {"started": True, "fetch_only": True})
    assert mcp_server.proofread_dub("job7")["fetch_only"] is True


def test_proofread_is_for_perso_dubs_only(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "get",
                        lambda url, **kw: _Response(200, {"id": "job7", "dub_mode": "local"}))
    with pytest.raises(ValueError, match="Perso dubbing only"):
        mcp_server.proofread_dub("job7", confirm=True)


def test_job_status_of_a_perso_dub_says_what_perso_is_doing(monkeypatch):
    _PersoApp(monkeypatch, edit={"working": "proofread"})
    assert mcp_server.get_job_status("job7")["perso_edit"]["working"] == "proofread"


def test_editing_a_perso_dub_nobody_opened_fetches_it_first(monkeypatch, tmp_path):
    app = _PersoApp(monkeypatch)
    job = {"id": "job7", "dub_mode": "perso", "language_code": "en",
           "result": {"out_path": str(tmp_path / "dubbed.mp4")}}
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: job)
    edited = []
    monkeypatch.setattr(mcp_server, "edit_line", lambda *a: edited.append(a) or {"line": 1})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [{"line": 1}])
    mcp_server.edit_script_line("job7", 1, "Hello")
    assert app.posted == [("/api/dub/jobs/job7/perso/materialize", None)]
    assert edited == [(str(tmp_path), 1, "Hello", "en")]


# export_script and edit_script_line said no with a plain ValueError, which
# mcp >= 2.2 hands the agent as "Error executing tool X" with no reason
# (0.9.2 agent tool run, 2026-10-28).
def test_export_and_edit_refusals_reach_the_agent_with_their_reason(monkeypatch, tmp_path):
    from mcp.server.mcpserver.exceptions import ToolError
    job = {"id": "job7", "dub_mode": "local", "language_code": "ko",
           "result": {"out_path": str(tmp_path / "dubbed.mp4")}}
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: job)

    def no(*a):
        raise ValueError("only inside its own job folder")
    monkeypatch.setattr(mcp_server, "export_srt", no)
    monkeypatch.setattr(mcp_server, "edit_line", no)
    with pytest.raises(ToolError, match="only inside its own job folder"):
        mcp_server.export_script("job7", "../outside.srt")
    with pytest.raises(ToolError, match="only inside its own job folder"):
        mcp_server.edit_script_line("job7", 9, "Hello")


def test_editing_a_job_with_no_script_says_so_without_its_folder(monkeypatch, tmp_path):
    from mcp.server.mcpserver.exceptions import ToolError
    job = {"id": "job7", "dub_mode": "local", "language_code": "ko",
           "result": {"out_path": str(tmp_path / "dubbed.mp4")}}
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: job)
    with pytest.raises(ToolError, match="no script yet") as e:
        mcp_server.edit_script_line("job7", 1, "Hello")
    assert str(tmp_path) not in str(e.value)



def test_editing_a_line_answers_it_as_get_script_does(monkeypatch, tmp_path):
    # Windows test 2026-12-06: edit_script_line said speaker "S0" and its own over, get_script said 1.
    (tmp_path / "clipped_lines.json").write_text('{"clipped": [{"line": 2, "cut_s": 1.2}]}', encoding="utf-8")
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: {
        "id": "j", "dub_mode": "local", "result": {"out_path": str(tmp_path / "dubbed.mp4")}})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [
        {"line": 1, "speaker": "S0", "over": 0.0, "fits": True},
        {"line": 2, "speaker": "S1", "over": 3.0, "fits": False}])
    monkeypatch.setattr(mcp_server, "edit_line", lambda *a: {"line": 2, "speaker": "S1", "over": 3.0, "fits": False})
    edited = mcp_server.edit_script_line("j", 2, "Hello")
    assert edited == mcp_server.get_script("j")[1]
    assert (edited["speaker"], edited["over"], edited["fits"]) == (2, 1.2, False)


def test_a_line_an_assistant_rewrites_leaves_its_note_in_the_jobs_file(monkeypatch, tmp_path):
    # Windows 2026-12-21 (G46): a line rewritten on screen left "SCRIPT EDIT line n" in the job's file, one the Dub Agent
    # or a user's Claude rewrote left nothing.
    sent = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: sent.append((url, kw.get("timeout"))))
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: {
        "id": "j", "dub_mode": "local", "result": {"out_path": str(tmp_path / "dubbed.mp4")}})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [{"line": 1, "speaker": "S0", "over": 0.0, "fits": True}])
    monkeypatch.setattr(mcp_server, "edit_line", lambda *a: {"line": 1})
    mcp_server.edit_script_line("j", 1, "Hello")
    assert sent == [(mcp_server.API + "/api/dub/jobs/j/script/1/noted", 3.0)]


APP_URL = "http://127.0.0.1:53124"


def _changes_without_asking(monkeypatch, tmp_path, outside, fail=None, url=APP_URL):
    """A local job whose script edit and export succeed; returns what was posted to the app's ledger.
    Opening the app is a failure here: the note never does."""
    posted = []

    def post(address, **kw):
        posted.append((address, kw.get("json"), kw.get("headers")))
        if fail:
            raise fail
    def no_opening():
        raise AssertionError("the note opened the app")
    monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
    monkeypatch.setattr(mcp_server.httpx, "post", post)
    monkeypatch.setattr(mcp_server.runtime, "url", lambda name: url)
    monkeypatch.setattr(mcp_server, "_open_app", no_opening)
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: {
        "id": "j", "dub_mode": "local", "language_code": "en", "result": {"out_path": str(tmp_path / "dubbed.mp4")}})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [{"line": 1, "speaker": 0, "over": 0.0, "fits": True}])
    monkeypatch.setattr(mcp_server, "edit_line", lambda *a: {"line": 1})
    monkeypatch.setattr(mcp_server, "export_srt", lambda work, out: str(tmp_path / out))
    return posted


@pytest.mark.parametrize("tool, call", [
    ("edit_script_line", lambda: mcp_server.edit_script_line("j", 1, "Hello")),
    ("export_script", lambda: mcp_server.export_script("j", "script.srt")),
])
def test_a_change_made_without_asking_the_app_is_noted_to_it_once_outside(monkeypatch, tmp_path, tool, call):
    posted = _changes_without_asking(monkeypatch, tmp_path, True)
    answer = call()
    assert posted == [(APP_URL + "/api/outside/did", {"tool": tool}, {"X-PersoDub-Outside": "1", "X-PersoDub-Client": "other"})]
    assert answer == (str(tmp_path / "script.srt") if tool == "export_script" else mcp_server.get_script("j")[0])


@pytest.mark.parametrize("call", [
    lambda: mcp_server.edit_script_line("j", 1, "Hello"),
    lambda: mcp_server.export_script("j", "script.srt"),
])
def test_inside_the_app_nothing_is_noted(monkeypatch, tmp_path, call):
    posted = _changes_without_asking(monkeypatch, tmp_path, False)
    call()
    assert posted == []


@pytest.mark.parametrize("fail", [httpx.ReadTimeout("slow"), httpx.ConnectError("closed")])
def test_a_note_that_fails_does_not_fail_the_tool_or_open_the_app(monkeypatch, tmp_path, fail):
    _changes_without_asking(monkeypatch, tmp_path, True, fail=fail)
    assert mcp_server.edit_script_line("j", 1, "Hello")["line"] == 1
    assert mcp_server.export_script("j", "script.srt") == str(tmp_path / "script.srt")


def test_with_no_address_for_the_app_the_note_is_skipped_and_the_app_not_opened(monkeypatch, tmp_path):
    posted = _changes_without_asking(monkeypatch, tmp_path, True, url="")
    assert mcp_server.edit_script_line("j", 1, "Hello")["line"] == 1
    assert mcp_server.export_script("j", "script.srt") == str(tmp_path / "script.srt")
    assert posted == []


def test_a_refused_change_is_not_noted(monkeypatch, tmp_path):
    from mcp.server.mcpserver.exceptions import ToolError
    posted = _changes_without_asking(monkeypatch, tmp_path, True)

    def no(*a):
        raise FileNotFoundError
    monkeypatch.setattr(mcp_server, "edit_line", no)
    monkeypatch.setattr(mcp_server, "export_srt", lambda *a: (_ for _ in ()).throw(ValueError("only inside its own job folder")))
    with pytest.raises(ToolError, match="no script yet"):
        mcp_server.edit_script_line("j", 1, "Hello")
    with pytest.raises(ToolError, match="own job folder"):
        mcp_server.export_script("j", "../x.srt")
    assert posted == []


def test_speakers_are_numbered_from_the_order_they_first_speak_whatever_their_label():
    lines = [{"speaker": s} for s in (0, 1, 0, None, "")]
    assert [ln["speaker"] for ln in mcp_server._number_speakers(lines)] == [1, 2, 1, None, ""]


def test_checking_the_fit_of_a_job_with_no_script_files_says_so_without_its_folder(monkeypatch, tmp_path):
    from mcp.server.mcpserver.exceptions import ToolError
    monkeypatch.setattr(mcp_server, "_job", lambda job_id: {
        "id": "j", "dub_mode": "perso", "language_code": "en", "result": {"out_path": str(tmp_path / "dubbed.mp4")}})
    with pytest.raises(ToolError, match="no script yet. Finish dubbing first, then edit its lines") as e:
        mcp_server.check_fit("j")
    assert str(tmp_path) not in str(e.value)


# Several plans put in one reply ("Shall I start all three?") are all the
# user's to say yes to in the next. Only the last was kept on file, so a batch
# that spends credits started one video per answer (final review, 2026-10-12).
@pytest.mark.guard
def test_every_plan_put_in_one_reply_can_be_confirmed_in_the_next():
    for plan in ("a.mp4|ko|local|stt", "b.mp4|ko|local|stt"):
        mcp_server._ask("queue_dub", {}, plan=plan)
    _next_reply()
    mcp_server._answered("queue_dub", "a.mp4|ko|local|stt", paid=True)
    mcp_server._answered("queue_dub", "b.mp4|ko|local|stt", paid=True)
    # Each yes is used once, and a plan nobody was asked about still waits.
    for plan in ("a.mp4|ko|local|stt", "c.mp4|ko|local|stt"):
        with pytest.raises(ValueError, match="spends credits"):
            mcp_server._answered("queue_dub", plan, paid=True)


# A new question replaces the plans of the reply before: a plan from an older
# reply, which the user may have turned down, is not started on a later yes.
@pytest.mark.guard
def test_a_new_question_replaces_the_plans_of_an_older_reply():
    mcp_server._ask("queue_dub", {}, plan="a")
    _next_reply()
    mcp_server._ask("queue_dub", {}, plan="b")
    _next_reply()
    with pytest.raises(ValueError, match="spends credits"):
        mcp_server._answered("queue_dub", "a", paid=True)
    mcp_server._answered("queue_dub", "b", paid=True)


# A plan turned down ("no") stayed on file, and a later confirm of the same
# plan, even in a new conversation, went through on it (paid test P-6, 2026-11-29).
@pytest.mark.guard
def test_a_plan_not_confirmed_in_the_next_reply_is_no_yes_later():
    mcp_server._ask("queue_dub", {}, plan="a.mp4|ko|perso|")     # reply N asks
    _next_reply()                                                # reply N+1: "no", nothing confirmed
    _next_reply()                                                # reply N+2
    with pytest.raises(ValueError, match="spends credits"):
        mcp_server._answered("queue_dub", "a.mp4|ko|perso|", paid=True)
    # Put again in N+2 and confirmed in the same reply: still the user's turn to answer.
    mcp_server._ask("queue_dub", {}, plan="a.mp4|ko|perso|")
    with pytest.raises(ValueError, match="has not answered yet"):
        mcp_server._answered("queue_dub", "a.mp4|ko|perso|", paid=True)
    _next_reply()                                                # N+3: the user's yes
    mcp_server._answered("queue_dub", "a.mp4|ko|perso|", paid=True)


@pytest.mark.guard
def test_a_paid_plan_never_goes_through_unasked_whatever_is_on_file():
    # An ask from before 2026-11-29 (by pid) or from this same reply is no yes.
    mcp_server._write_asks({"queue_dub": [{"plan": "a", "pid": 0}, {"plan": "a", "reply": mcp_server._REPLY}]})
    with pytest.raises(ValueError, match="spends credits"):
        mcp_server._answered("queue_dub", "a", paid=True)


@pytest.mark.guard
def test_a_plan_put_again_in_the_reply_that_confirms_it_is_not_a_new_question(monkeypatch, tmp_path):
    # The agent put the plan, the user said yes, and in the next reply the
    # agent put the same plan once more before confirming: every consent had
    # to be given twice (Windows F41, 2026-10-07).
    monkeypatch.setattr(mcp_server, "_ASK_FILE", str(tmp_path / "asked.json"))
    video = _tmp_video(tmp_path)
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(
        200, {"job_id": "j1", "status": "queued"}))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, params=None, timeout=None, headers=None: _Response(
        200, {"seconds": 10.0, "credits_estimate": 0, "credits_balance": None, "defaults": {}}))

    # Reply 1: the plan is put. (A fresh server process next time: _asked is empty again.)
    first = mcp_server.queue_dub(str(video), "ja")
    _next_reply()
    # Reply 2, after the user's yes: the same plan put again, then confirmed.
    again = mcp_server.queue_dub(str(video), "ja")
    assert again["message"] == first["message"]
    # The file still holds reply 1's ask, so this confirm is the user's answer.
    assert mcp_server._asks_on_file()["queue_dub"][0]["reply"] == mcp_server._REPLY - 1
    assert mcp_server.queue_dub(str(video), "ja", confirm=True)["job_id"] == "j1"
    assert posted == ["%s/api/dub/start" % mcp_server.API]
    # ...and is used up: the next same plan has to be asked afresh.
    assert "queue_dub" not in mcp_server._asks_on_file()

    # A different plan in that reply (another language) is a new question.
    _next_reply()
    mcp_server.queue_dub(str(video), "ja")
    _as_earlier()
    mcp_server.queue_dub(str(video), "ko")
    with pytest.raises(ValueError, match="has not answered yet"):
        mcp_server.queue_dub(str(video), "ko", confirm=True)


@pytest.mark.guard
def test_a_dub_that_spends_credits_is_not_started_on_the_users_word_alone(monkeypatch, tmp_path):
    # "Dub test90.mp4 into English, on this computer" started a dub whose
    # transcription ran on Perso, with no quote (Mac F10, 2026-10-08).
    video = _tmp_video(tmp_path)
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(
        200, {"job_id": "j1", "status": "queued"}))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, params=None, timeout=None, headers=None: _Response(
        200, {"seconds": 10.0, "credits_estimate": 2, "credits_balance": 100,
              "defaults": {"stt": "perso", "separation": "local", "voice": "qwen3"}}))
    with pytest.raises(ValueError, match="spends credits"):
        mcp_server.queue_dub(str(video), "en", confirm=True)
    assert posted == []
    # Named free, it may start on the user's word: the message said which file and to go.
    assert mcp_server.queue_dub(str(video), "en", stt="local", confirm=True)["job_id"] == "j1"
    # Asked first, the user's yes in the next reply starts the paid one.
    mcp_server.queue_dub(str(video), "en")
    _next_reply()
    assert mcp_server.queue_dub(str(video), "en", confirm=True)["job_id"] == "j1"


def test_get_job_status_of_a_running_dub_carries_the_screens_percent(monkeypatch):
    # The agent used to answer "no percent given" (Windows F6, 2026-10-07).
    logs = ["1/6 a", "2/6 b", "3/6 c", "2 dialogue lines prepared", "4/6 d", "   line 0: chose take 2"]
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, {"status": "running", "kind": "dub", "logs": logs}))
    out = mcp_server.get_job_status("d1")
    assert out["stage"] == 4 and out["label"] == "Dubbing" and out["percent"] == 75


# "Read it all again" (Windows test F18, 2026-10-11): every line, changed or
# not. It takes a while, so the number of lines goes to the user first.
def test_remake_every_voice_asks_with_the_line_count_then_remakes_them_all(posted, monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {
        "id": "job7", "dub_mode": "local", "language_code": "ko",
        "result": {"out_path": "/w/dubbed/dubbed.mp4"}}))
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [
        {"line": 1, "text": "one"}, {"line": 2, "text": ""}, {"line": 3, "text": "three"}])
    asked = mcp_server.remake_voices("job7", every_line=True)
    assert asked["needs_confirmation"] is True and "all 2 lines" in asked["message"]
    assert posted == []
    _next_reply()
    posted.answer = _Response(200, {"remade": [1, 3], "skipped": 1})
    assert mcp_server.remake_voices("job7", confirm=True, every_line=True) == {"remade": [1, 3], "skipped": 1}
    assert posted == ["%s/api/dub/jobs/job7/voices/all" % mcp_server.API]


# A busy or failing voice engine reached the agent as a bare HTTP error, with
# nothing to tell the user (final review, 2026-10-12).
def test_a_busy_voice_engine_reaches_the_agent_with_its_sentence(posted, monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {
        "id": "job7", "dub_mode": "local", "result": {"out_path": "/w/dubbed/dubbed.mp4"}}))
    posted.answer = _Response(503, {"detail": "The voice engine is busy. Wait for the running dubbing to finish."})
    with pytest.raises(ValueError, match="voice engine is busy"):
        mcp_server.remake_voices("job7")


def test_remake_every_voice_on_a_perso_dub_points_to_proofread(monkeypatch):
    app = _PersoApp(monkeypatch)
    with pytest.raises(ValueError, match="proofread_dub"):
        mcp_server.remake_voices("job7", every_line=True)
    assert app.posted == []


# A Perso dub whose voices are made here now (a line was remade on this
# computer) is read again here, as its changed lines already are: refused, the
# agent had no way to do it (final review, 2026-10-12).
def test_remake_every_voice_on_a_perso_dub_voiced_here_stays_here(monkeypatch):
    from app.perso_edit import LOCAL_VOICE
    app = _PersoApp(monkeypatch, edit={"available": False, "reason": LOCAL_VOICE})
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [
        {"line": 1, "text": "one"}, {"line": 2, "text": "two"}])
    asked = mcp_server.remake_voices("job7", every_line=True)
    assert asked["needs_confirmation"] is True and "all 2 lines" in asked["message"]
    assert app.posted == []
    _next_reply()
    app.answer = _Response(200, {"remade": [1, 2], "skipped": 0})
    assert mcp_server.remake_voices("job7", confirm=True, every_line=True) == {"remade": [1, 2], "skipped": 0}
    assert [url for url, _ in app.posted] == ["/api/dub/jobs/job7/voices/all"]


# A user's own Claude reaches these tools from outside the app (OUTSIDE).
# There is no numbered reply to count: work that spends credits is approved by a
# press in the app's window, and the tool server asks the app's ledger whether
# that press came (app/api/outside.py).
class _Clock:
    """time.monotonic and time.sleep of the tool server, made by hand."""
    def __init__(self):
        self.now = 0.0
        self.slept_at = []

    def monotonic(self):
        return self.now

    def time(self):   # the wall clock, the same hand-made one
        return self.now

    def sleep(self, seconds):
        self.slept_at.append(self.now)
        self.now += seconds


class _Window:
    """The app as the tool server sees it from outside: the ledger, the routes
    that start work, and what the page is showing."""
    def __init__(self, monkeypatch, takes=("none",), screen=None, models=None, jobs=None, approved_plan=None):
        self.asks = []      # bodies posted to /api/outside/asks
        self.takes = []     # bodies posted to /api/outside/asks/take
        self.withdrawn = [] # bodies posted to /api/outside/asks/withdraw
        self.withdraw_answer = _Response(200, {"withdrawn": 1})   # or an exception to raise
        self.started = []   # every other POST: the routes that start work
        self.states = list(takes)
        self.approved_plan = approved_plan   # when set, the ledger approves this plan only
        self.ask_answer = _Response(200, {"id": "x"})
        self.screen = screen if screen is not None else _Response(200, {"job_id": None})
        self.models = models or []
        self.jobs = jobs or []
        self.defaults = {}  # the saved dubbing choices /api/setup answers
        self.clock = _Clock()
        monkeypatch.setattr(mcp_server, "OUTSIDE", True)
        monkeypatch.setattr(mcp_server.runtime, "url", lambda name: "http://127.0.0.1:53124")   # outside, the app's address is read, never defaulted
        monkeypatch.setattr(mcp_server, "time", self.clock)
        monkeypatch.setattr(mcp_server.httpx, "get", self.get)
        monkeypatch.setattr(mcp_server.httpx, "post", self.post)

    def get(self, url, params=None, timeout=None, headers=None):
        path = url[url.index("/api/"):]
        if path == "/api/setup":
            return _Response(200, {"defaults": self.defaults})
        if path == "/api/subtitles/estimate":
            return _Response(200, {"seconds": 47.0, "credits_estimate": 10, "credits_balance": 100})
        if path == "/api/outside/screen":
            return self.screen
        if path == "/api/models":
            return _Response(200, {"models": self.models})
        if path == "/api/dub/jobs":
            return _Response(200, {"jobs": self.jobs})
        if path.endswith("/perso/edit"):
            return _Response(200, {"available": True, "retranslate_available": True})
        return _Response(200, {"id": "job7", "dub_mode": "perso", "project": "My film"})

    def post(self, url, json=None, data=None, files=None, timeout=None, headers=None):
        path = url[url.index("/api/"):]
        if path == "/api/outside/asks":
            self.asks.append(json)
            return self.ask_answer
        if path == "/api/outside/asks/take":
            self.takes.append(json)
            if self.approved_plan is not None:
                return _Response(200, {"state": "approved" if json["plan"] == self.approved_plan else "none"})
            state = self.states.pop(0) if len(self.states) > 1 else self.states[0]
            return _Response(200, {"state": state})
        if path == "/api/outside/asks/withdraw":
            self.withdrawn.append(json)
            self.started.append(path)     # in order with the start, so a test can see it came after
            if isinstance(self.withdraw_answer, Exception):
                raise self.withdraw_answer
            return self.withdraw_answer
        self.started.append(path)
        return _Response(200, {"job_id": "j1", "status": "queued", "started": True})


def _a_video(tmp_path):
    v = tmp_path / "a.mp4"
    v.write_bytes(b"video-bytes")
    return v


# The five calls that spend credits: each with the tool it asks as and its plan.
def _paid_calls(tmp_path):
    video = str(_a_video(tmp_path))
    return [
        ("proofread_dub", "job7", lambda **kw: mcp_server.proofread_dub("job7", **kw)),
        ("change_speaker", "job7:2", lambda **kw: mcp_server.change_speaker("job7", 2, **kw)),
        ("extract_subtitles", mcp_server._video_plan(video), lambda **kw: mcp_server.extract_subtitles(video, "perso", **kw)),
        ("queue_dub", mcp_server._video_plan(video) + "|ko|perso|", lambda **kw: mcp_server.queue_dub(video, "ko", dub_mode="perso", **kw)),
        ("set_default", "stt:perso", lambda **kw: mcp_server.set_default("stt", "perso", **kw)),
    ]


@pytest.mark.guard
@pytest.mark.parametrize("which", range(5))
def test_outside_every_paid_tool_puts_itself_in_the_window_without_confirm(monkeypatch, tmp_path, which):
    tool, plan, call = _paid_calls(tmp_path)[which]
    window = _Window(monkeypatch)
    out = call()
    assert out["needs_confirmation"] is True
    assert [(a["tool"], a["plan"]) for a in window.asks] == [(tool, plan)]
    assert out["message"].endswith(mcp_server.OUTSIDE_NOTE % "Approve")
    assert window.started == [] and window.takes == []


@pytest.mark.guard
@pytest.mark.parametrize("which", range(5))
def test_outside_every_paid_tool_is_refused_when_nobody_was_asked(monkeypatch, tmp_path, which):
    tool, plan, call = _paid_calls(tmp_path)[which]
    window = _Window(monkeypatch, takes=["none"])
    with pytest.raises(mcp_server.Refusal, match="call without confirm first"):
        call(confirm=True)
    assert window.takes == [{"tool": tool, "plan": plan}]
    assert window.started == []


@pytest.mark.guard
def test_outside_a_paid_confirm_nobody_was_asked_about_is_refused(monkeypatch, tmp_path):      # Review Focus 2
    window = _Window(monkeypatch, takes=["none"])
    with pytest.raises(mcp_server.Refusal, match="This spends credits and nothing has been put to the user"):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert window.started == []


@pytest.mark.guard
def test_outside_a_paid_ask_goes_to_the_app_with_its_cost(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    video = str(_a_video(tmp_path))
    out = mcp_server.queue_dub(video, "ko", dub_mode="perso")
    assert window.asks == [{"tool": "queue_dub", "plan": mcp_server._video_plan(video) + "|ko|perso|", "name": "a.mp4",
                            "language": "ko", "credits": 11.3, "balance": 100}]
    assert out["message"].endswith(mcp_server.OUTSIDE_NOTE % "Approve")
    assert "11.3 credits" in out["message"]


@pytest.mark.guard
def test_outside_the_ask_cards_of_the_other_paid_tools(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    for _tool, _plan, call in _paid_calls(tmp_path)[:3] + _paid_calls(tmp_path)[4:]:
        call()
    assert [(a["tool"], a["name"]) for a in window.asks] == [
        ("proofread_dub", "My film"), ("change_speaker", "My film"),
        ("extract_subtitles", "a.mp4"), ("set_default", "perso")]
    assert window.asks[2]["credits"] == 10 and window.asks[2]["balance"] == 100


def test_outside_an_ask_does_not_change_the_answer_it_was_given(monkeypatch):
    _Window(monkeypatch)
    answer = {"needs_confirmation": True, "message": "Proceed?"}
    out = mcp_server._ask("queue_dub", answer, "p", card={"name": "a.mp4"})
    assert answer == {"needs_confirmation": True, "message": "Proceed?"}
    assert out["message"] == "Proceed?" + (mcp_server.OUTSIDE_NOTE % "Approve") and out["needs_confirmation"] is True


@pytest.mark.guard
def test_outside_a_paid_confirm_starts_once_the_window_says_yes(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["waiting", "waiting", "approved"])
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert out["job_id"] == "j1"
    assert window.started == ["/api/dub/start"]
    assert len(window.takes) == 3 and window.clock.slept_at == [0.0, 2.0]


# With "Approve in the Claude chat" on in Settings, the ledger may answer a take with "approved"
# for a yes passed on from the chat, and "early" for one that came too soon after the question.
# The tool server only reads what the ledger says; it never reads or writes the setting.
@pytest.mark.guard
def test_outside_the_note_names_the_chat_only_when_the_ledger_says_so(monkeypatch):
    window = _Window(monkeypatch)
    answer = {"needs_confirmation": True, "message": "Proceed?"}
    assert mcp_server._ask("queue_dub", answer, "p", card={"name": "a.mp4"})["message"] == "Proceed?" + (mcp_server.OUTSIDE_NOTE % "Approve")
    window.ask_answer = _Response(200, {"id": "x", "chat": False})
    assert mcp_server._ask("queue_dub", answer, "p", card={"name": "a.mp4"})["message"] == "Proceed?" + (mcp_server.OUTSIDE_NOTE % "Approve")
    window.ask_answer = _Response(200, {"id": "x", "chat": True})
    out = mcp_server._ask("queue_dub", answer, "p", card={"name": "a.mp4"})
    assert out["message"] == "Proceed?" + mcp_server.OUTSIDE_CHAT_NOTE
    assert "call again with confirm=true only after their next message says yes" in mcp_server.OUTSIDE_CHAT_NOTE
    assert "answers this here in the chat and nothing is shown in the PersoDub window" in mcp_server.OUTSIDE_CHAT_NOTE


@pytest.mark.guard
@pytest.mark.parametrize("which", range(5))
def test_outside_an_early_yes_is_refused_and_nothing_starts(monkeypatch, tmp_path, which):
    tool, plan, call = _paid_calls(tmp_path)[which]
    window = _Window(monkeypatch, takes=["early"])
    with pytest.raises(mcp_server.Refusal, match="The user has not answered yet"):
        call(confirm=True)
    assert window.takes == [{"tool": tool, "plan": plan}] and window.clock.slept_at == []
    assert window.started == []


@pytest.mark.guard
def test_outside_chat_approved_work_starts(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["approved"])
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert out["job_id"] == "j1"
    assert window.started == ["/api/dub/start"] and len(window.takes) == 1


@pytest.mark.guard
def test_no_tool_can_turn_chat_approval_on(monkeypatch):
    window = _Window(monkeypatch, takes=["approved"])
    mcp_server.set_default("stt", "perso", confirm=True)
    assert window.started == ["/api/setup"]            # the one door set_default has, and it is not the setting's
    assert not any("settings" in p or "outside" in p for p in window.started)
    import asyncio
    tools = asyncio.run(mcp_server.mcp.list_tools())
    assert len(tools) > 20
    assert not [(t.name, k) for t in tools for k in t.input_schema.get("properties", {})
                if "chat" in k.lower() or "setting" in k.lower()]


@pytest.mark.guard
def test_outside_a_declined_ask_is_refused_and_nothing_starts(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["declined"])
    with pytest.raises(mcp_server.Refusal, match="declined this in the PersoDub window"):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert window.started == [] and window.clock.slept_at == []


@pytest.mark.guard
def test_outside_the_wait_gives_up_under_a_minute_and_says_what_to_do(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["waiting"])
    with pytest.raises(mcp_server.Refusal, match='Not approved yet. Ask the user to press "Approve"'):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert window.started == []
    assert window.clock.now < 60 and len(window.takes) >= 2
    assert all(at < mcp_server.OUTSIDE_WAIT for at in window.clock.slept_at)   # no sleep once the time is up


# The card's button reads in the app's language ("승인" in Korean), and the tool says that word.
@pytest.mark.guard
def test_outside_the_note_names_the_button_the_ledger_named_and_else_the_english_one(monkeypatch):
    window = _Window(monkeypatch)
    answer = {"needs_confirmation": True, "message": "Proceed?"}
    window.ask_answer = _Response(200, {"id": "x", "button": "승인"})
    assert 'press "승인" there' in mcp_server._ask("queue_dub", answer, "p", card={"name": "a.mp4"})["message"]
    window.ask_answer = _Response(200, {"id": "x"})
    assert 'press "Approve" there' in mcp_server._ask("queue_dub", answer, "p", card={"name": "a.mp4"})["message"]


@pytest.mark.guard
def test_outside_the_time_out_names_the_same_button(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["waiting"])
    video = str(_a_video(tmp_path))
    window.ask_answer = _Response(200, {"id": "x", "button": "승인"})
    mcp_server.queue_dub(video, "ko", dub_mode="perso")
    with pytest.raises(mcp_server.Refusal, match='press "승인" in the PersoDub window'):
        mcp_server.queue_dub(video, "ko", dub_mode="perso", confirm=True)


def test_outside_download_model_names_the_button_the_ledger_named(monkeypatch):
    window = _Window(monkeypatch, models=[_DOWNLOADABLE])
    window.ask_answer = _Response(200, {"id": "x", "chat": False, "button": "다운로드"})
    assert 'A "다운로드" button for Model One' in mcp_server.download_model("m1")["message"]


@pytest.mark.guard
def test_outside_a_wait_of_nothing_still_asks_once(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["waiting"])
    monkeypatch.setattr(mcp_server, "OUTSIDE_WAIT", 0)
    with pytest.raises(mcp_server.Refusal, match="Not approved yet"):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert len(window.takes) == 1 and window.clock.slept_at == []


@pytest.mark.guard
def test_outside_free_work_needs_no_window(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", confirm=True)    # confirm=true outside works as before
    assert window.started == ["/api/dub/start", "/api/outside/asks/withdraw"]
    assert window.asks == [] and window.takes == []


@pytest.mark.guard
def test_outside_a_perso_remake_is_free_and_needs_no_window(monkeypatch):
    window = _Window(monkeypatch)
    hand = _Hand(monkeypatch)
    assert mcp_server._ask("remake_voices", {"message": "m"}, "job7") == {"message": "m" + mcp_server.OUTSIDE_FREE_NOTE}
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    mcp_server._answered("remake_voices", "job7")
    assert window.asks == [] and window.takes == []


@pytest.mark.guard
def test_outside_the_ask_file_is_never_touched(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["approved"])
    mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso")
    mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert window.started == ["/api/dub/start"]
    assert not os.path.exists(mcp_server._ASK_FILE) and mcp_server._asked == {}


@pytest.mark.guard
def test_outside_a_name_too_long_for_the_window_is_said_plainly(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    window.ask_answer = _Response(422, {"detail": "plan too long"})
    with pytest.raises(mcp_server.Refusal, match="file or job name is too long"):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso")
    window.ask_answer = _Response(500, {})
    with pytest.raises(httpx.HTTPStatusError):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso")


@pytest.mark.guard
def test_inside_the_app_nothing_is_posted_to_the_ledger(monkeypatch, tmp_path):      # card or not, OUTSIDE is off
    video = str(_a_video(tmp_path))
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(200, {}))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, {"defaults": {}, "seconds": 47.0, "credits_estimate": 10, "credits_balance": 100}))
    out = mcp_server.queue_dub(video, "ko", dub_mode="perso")
    assert out["message"].endswith("Proceed?") and mcp_server._asked == {"queue_dub": mcp_server._video_plan(video) + "|ko|perso|"}
    with pytest.raises(mcp_server.Refusal, match="has not answered yet"):
        mcp_server.queue_dub(video, "ko", dub_mode="perso", confirm=True)
    assert posted == []


def test_outside_download_model_puts_its_button_in_the_window(monkeypatch):
    window = _Window(monkeypatch, models=[
        {"id": "m1", "name": "Model One", "bytes": 2_500_000_000, "state": "not_downloaded"},
        {"id": "m2", "name": "Model Two", "bytes": 1_000_000_000, "state": "ready"}])
    out = mcp_server.download_model("m1")
    assert window.asks == [{"tool": "download_model", "plan": "m1", "name": "Model One", "gb": 2.5}]
    assert "in the PersoDub window" in out["message"] and "in the chat" not in out["message"]
    mcp_server.download_model("m2")
    assert len(window.asks) == 1


def test_inside_download_model_says_chat_and_posts_nothing(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: pytest.fail("posted"))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {"models": [
        {"id": "m1", "name": "Model One", "bytes": 2_500_000_000, "state": "not_downloaded"}]}))
    assert "is now in the chat" in mcp_server.download_model("m1")["message"]


_DOWNLOADABLE = {"id": "m1", "name": "Model One", "bytes": 2_500_000_000, "state": "not_downloaded"}


def test_cancel_stops_a_downloading_model_through_the_windows_own_route_and_asks_nothing(monkeypatch):
    # Windows real test 2026-12-07: "cancel the download" in the chat had no tool, so Claude sent the user to the window.
    window = _Window(monkeypatch, models=[{**_DOWNLOADABLE, "state": "downloading"}])
    out = mcp_server.download_model("m1", cancel=True)
    assert window.started == ["/api/models/m1/cancel"] and window.asks == [] and window.takes == []
    assert out["state"] == "stopping" and "stopping" in out["message"]
    assert "stays" in out["message"] and "call download_model again" in out["message"]


def test_cancel_posts_nothing_for_a_model_that_is_not_downloading(monkeypatch):
    window = _Window(monkeypatch, models=[_DOWNLOADABLE, {**_DOWNLOADABLE, "id": "m2", "state": "ready"}])
    for mid in ("m1", "m2"):
        out = mcp_server.download_model(mid, cancel=True)
        assert "nothing is downloading" in out["message"].lower()
    assert window.started == [] and window.asks == []


def test_cancel_on_a_pack_says_plainly_it_cannot_be_stopped_from_here(monkeypatch):
    # The desktop shell installs a pack; only its Cancel button (an IPC call) stops it, and the tool server cannot reach that.
    window = _Window(monkeypatch, models=[{"id": "engine", "name": "Dubbing engine", "bytes": 3_000_000_000,
                                           "state": "downloading", "role": "pack"}])
    out = mcp_server.download_model("engine", cancel=True)
    assert window.started == [] and window.asks == []
    assert "cannot be stopped from here" in out["message"] and "Cancel" in out["message"]


def test_cancel_works_inside_the_app_too(monkeypatch):
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {"models": [{**_DOWNLOADABLE, "state": "downloading"}]}))
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: posted.append(url) or _Response(200, {"state": "cancelling"}))
    assert mcp_server.download_model("m1", cancel=True)["state"] == "stopping"
    assert len(posted) == 1 and posted[0].endswith("/api/models/m1/cancel")


def test_outside_with_chat_on_download_model_starts_nothing_and_says_to_ask_in_the_chat(monkeypatch):
    window = _Window(monkeypatch, models=[_DOWNLOADABLE])
    window.ask_answer = _Response(200, {"id": "x", "chat": True})
    out = mcp_server.download_model("m1")
    assert window.asks == [{"tool": "download_model", "plan": "m1", "name": "Model One", "gb": 2.5}]
    assert window.started == [] and window.takes == []
    msg = out["message"]
    assert "Nothing is downloading yet" in msg and "answers this here in the chat" in msg
    assert "2.5 GB" in msg and "confirm=true" in msg and "PersoDub window" not in msg
    assert out["needs_confirmation"] is True    # the rules key "relay it, then confirm=true in a later reply" on this


def test_outside_with_chat_off_download_model_still_names_the_button_in_the_window(monkeypatch):
    window = _Window(monkeypatch, models=[_DOWNLOADABLE])
    window.ask_answer = _Response(200, {"id": "x", "chat": False})
    out = mcp_server.download_model("m1")
    assert 'A "Download" button' in out["message"] and "in the PersoDub window" in out["message"]
    assert "confirm=true" not in out["message"] and window.started == []
    assert "needs_confirmation" not in out


@pytest.mark.guard
def test_outside_a_download_confirmed_after_the_ledger_approved_starts_once(monkeypatch):
    window = _Window(monkeypatch, takes=["approved"], models=[_DOWNLOADABLE])
    out = mcp_server.download_model("m1", confirm=True)
    assert window.takes == [{"tool": "download_model", "plan": "m1"}]
    assert window.started == ["/api/models/m1/download"] and window.asks == []
    assert out["model"] == "Model One" and out["gb"] == 2.5 and out["started"] is True
    assert "has started" in out["message"]


@pytest.mark.guard
def test_outside_a_confirm_after_the_window_approved_the_download_says_it_was_approved_and_is_running(monkeypatch):
    window = _Window(monkeypatch, takes=["started"], models=[_DOWNLOADABLE])
    out = mcp_server.download_model("m1", confirm=True)
    assert out == {"model": "Model One", "id": "m1", "gb": 2.5, "state": "downloading",
                   "message": "The user approved the download of Model One (2.5 GB) in the PersoDub window and it is running. "
                              "Nothing more is needed: get_setup shows its progress."}
    assert window.started == [] and window.asks == []


@pytest.mark.guard
@pytest.mark.parametrize("state", ["early", "waiting", "declined", "none"])
def test_outside_a_download_is_not_started_unless_the_ledger_says_approved(monkeypatch, state):
    window = _Window(monkeypatch, takes=[state], models=[_DOWNLOADABLE])
    with pytest.raises(mcp_server.Refusal):
        mcp_server.download_model("m1", confirm=True)
    assert window.takes and window.started == []


@pytest.mark.guard
@pytest.mark.parametrize("model_state", ["not_downloaded", "paused"])
def test_outside_a_download_approved_in_the_window_and_since_stopped_is_not_started_again(monkeypatch, model_state):
    # The window's press already started it and the ledger dropped the ask: the take answers "none".
    window = _Window(monkeypatch, takes=["none"], models=[{**_DOWNLOADABLE, "state": model_state}])
    with pytest.raises(mcp_server.Refusal):
        mcp_server.download_model("m1", confirm=True)
    assert window.takes == [{"tool": "download_model", "plan": "m1"}] and window.started == []


@pytest.mark.guard
@pytest.mark.parametrize("state", ["early", "none", "declined", "waiting"])
def test_outside_a_download_refusal_speaks_of_a_download_and_the_paid_wording_is_unchanged(monkeypatch, tmp_path, state):
    _Window(monkeypatch, takes=[state], models=[_DOWNLOADABLE])
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server.download_model("m1", confirm=True)
    said = str(e.value)
    assert "credits" not in said and "cost" not in said and "Approve" not in said
    if state == "waiting":
        assert "Download" in said
    # The paid tools keep their sentences word for word (the other states are pinned above).
    _Window(monkeypatch, takes=["early"])
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert str(e.value) == ("The user has not answered yet. Put the plan with its cost to them, end your "
                            "reply, and call with confirm=true only after their next message says yes.")


@pytest.mark.guard
@pytest.mark.parametrize("state", ["downloading", "ready"])
def test_outside_a_confirm_on_a_model_already_downloading_or_ready_takes_and_starts_nothing(monkeypatch, state):
    window = _Window(monkeypatch, takes=["approved"], models=[{**_DOWNLOADABLE, "state": state}])
    out = mcp_server.download_model("m1", confirm=True)
    assert out["state"] == state
    assert window.takes == [] and window.started == [] and window.asks == []


@pytest.mark.guard
def test_outside_a_download_the_route_refuses_is_a_refusal_with_its_detail(monkeypatch):
    window = _Window(monkeypatch, takes=["approved"], models=[_DOWNLOADABLE])
    post = mcp_server.httpx.post
    refused = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: refused.append(url) or _Response(409, {"detail": "Not enough space: needs 2.5 GB, 1.0 GB free"})
                        if url.endswith("/download") else post(url, **kw))
    with pytest.raises(mcp_server.Refusal, match="Not enough space: needs 2.5 GB"):
        mcp_server.download_model("m1", confirm=True)
    assert len(refused) == 1 and refused[0].endswith("/api/models/m1/download")
    assert window.takes == [{"tool": "download_model", "plan": "m1"}]


@pytest.mark.guard
def test_inside_the_app_a_confirmed_download_is_exactly_the_unconfirmed_answer_and_posts_nothing(monkeypatch):
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: pytest.fail("posted"))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {"models": [_DOWNLOADABLE]}))
    assert mcp_server.download_model("m1", confirm=True) == mcp_server.download_model("m1")


def test_outside_the_job_on_screen_is_marked_and_listed_even_when_done(monkeypatch):
    jobs = [{"id": "a1", "status": "running", "project": "Live"},
            {"id": "b2", "status": "done", "project": "Open one"},
            {"id": "c3", "status": "done", "project": "Old"}]
    _Window(monkeypatch, jobs=jobs, screen=_Response(200, {"job_id": "b2"}))
    listed = mcp_server.list_jobs()
    assert [j["id"] for j in listed] == ["a1", "b2"]
    assert [j.get("on_screen") for j in listed] == [None, True]
    assert [j["id"] for j in mcp_server.list_jobs(active_only=False)] == ["a1", "b2", "c3"]


@pytest.mark.parametrize("screen", [_Response(200, {"job_id": None}), _Response(500, {}), _Response(200, {})])
def test_outside_an_unknown_screen_changes_nothing_in_the_list(monkeypatch, screen):
    _Window(monkeypatch, jobs=[{"id": "a1", "status": "running"}, {"id": "b2", "status": "done"}], screen=screen)
    assert mcp_server.list_jobs() == [{"id": "a1", "kind": "dub", "title": "", "status": "running",
                                       "language_code": None, "project_id": "a1"}]


def test_inside_the_app_the_screen_is_never_asked(monkeypatch):
    seen = []
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: seen.append(url) or _Response(
        200, {"jobs": [{"id": "a1", "status": "running"}]}))
    mcp_server.list_jobs()
    assert not any("/api/outside/" in u for u in seen)


# The voice model sets the price, so an approval of one model's price must not
# carry a call that names another (the plan ends with the model named).
@pytest.mark.guard
def test_outside_a_model_named_after_the_ask_needs_its_own_approval(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["none"])
    video = str(_a_video(tmp_path))
    mcp_server.queue_dub(video, "ko", dub_mode="perso")
    plan = mcp_server._video_plan(video) + "|ko|perso|"
    assert [a["plan"] for a in window.asks] == [plan]
    with pytest.raises(mcp_server.Refusal, match="call without confirm first"):
        mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model="nightingale", confirm=True)
    assert window.takes == [{"tool": "queue_dub", "plan": plan + "|nightingale"}]
    assert window.started == []


@pytest.mark.guard
def test_outside_the_same_model_in_ask_and_confirm_goes_through(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["approved"])
    video = str(_a_video(tmp_path))
    mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model=" Nightingale ")
    mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model="nightingale", confirm=True)
    plan = mcp_server._video_plan(video) + "|ko|perso||nightingale"
    assert [a["plan"] for a in window.asks] == [plan]
    assert window.takes == [{"tool": "queue_dub", "plan": plan}]
    assert window.started == ["/api/dub/start"]


@pytest.mark.guard
def test_a_model_named_after_the_question_is_asked_again(monkeypatch, tmp_path):
    video = str(_a_video(tmp_path))
    started = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: started.append(url) or _Response(200, {}))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, {"defaults": {}, "seconds": 47.0, "credits_estimate": 10, "credits_balance": 100}))
    mcp_server.queue_dub(video, "ko", dub_mode="perso")
    _next_reply()   # "yes, but use nightingale"
    with pytest.raises(mcp_server.Refusal, match="call without confirm first"):
        mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model="nightingale", confirm=True)
    assert started == []
    mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model="nightingale")
    _next_reply()
    mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model="nightingale", confirm=True)
    assert started == ["%s/api/dub/start" % mcp_server.API]


# Every job's own video is input.mp4 and every fetched one source.mp4: a plan
# that named only the file would let the yes for one video start another.
def _two_videos_of_one_name(tmp_path):
    paths = []
    for folder in ("job-a", "job-b"):
        (tmp_path / folder).mkdir()
        v = tmp_path / folder / "input.mp4"
        v.write_bytes(b"video-bytes")
        paths.append(str(v))
    return paths


@pytest.mark.guard
def test_outside_a_yes_for_one_video_does_not_start_another_of_the_same_name(monkeypatch, tmp_path):
    first, second = _two_videos_of_one_name(tmp_path)
    plan = mcp_server._video_plan(first) + "|ko|perso|"
    window = _Window(monkeypatch, approved_plan=plan)
    mcp_server.queue_dub(first, "ko", dub_mode="perso")
    assert [a["plan"] for a in window.asks] == [plan]
    mcp_server.queue_dub(first, "ko", dub_mode="perso", confirm=True)
    assert window.started == ["/api/dub/start"]
    with pytest.raises(mcp_server.Refusal, match="call without confirm first"):
        mcp_server.queue_dub(second, "ko", dub_mode="perso", confirm=True)
    assert window.takes[-1]["plan"] != plan and window.takes[-1]["plan"].startswith("input.mp4#")
    assert window.started == ["/api/dub/start"]


@pytest.mark.guard
def test_outside_a_yes_for_one_video_does_not_extract_another_of_the_same_name(monkeypatch, tmp_path):
    first, second = _two_videos_of_one_name(tmp_path)
    window = _Window(monkeypatch, approved_plan=mcp_server._video_plan(first))
    mcp_server.extract_subtitles(first, "perso")
    mcp_server.extract_subtitles(first, "perso", confirm=True)
    assert window.started == ["/api/subtitles/extract"]
    with pytest.raises(mcp_server.Refusal, match="call without confirm first"):
        mcp_server.extract_subtitles(second, "perso", confirm=True)
    assert window.started == ["/api/subtitles/extract"]


def test_one_video_named_through_a_linked_folder_has_one_plan(tmp_path):
    real = _a_video(tmp_path)
    try:
        (tmp_path / "link").symlink_to(tmp_path, target_is_directory=True)
    except OSError:   # Windows without developer mode forbids links
        pytest.skip("this system does not allow links")
    assert mcp_server._video_plan(str(tmp_path / "link" / "a.mp4")) == mcp_server._video_plan(str(real))
    assert mcp_server._video_plan(str(real)).startswith("a.mp4#")


@pytest.mark.guard
def test_inside_a_yes_for_one_video_does_not_start_another_of_the_same_name(monkeypatch, tmp_path):
    first, second = _two_videos_of_one_name(tmp_path)
    started = []
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: started.append(url) or _Response(200, {}))
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(
        200, {"defaults": {}, "seconds": 47.0, "credits_estimate": 10, "credits_balance": 100}))
    mcp_server.queue_dub(first, "ko", dub_mode="perso")
    _next_reply()
    with pytest.raises(mcp_server.Refusal, match="call without confirm first"):
        mcp_server.queue_dub(second, "ko", dub_mode="perso", confirm=True)
    assert started == []


# Outside, work that is free is put to the user too: nothing starts unasked, and the window
# has no card for it, so the tool answer says so and the same reply's confirm is refused.
class _Hand:
    """The tool server's clock, moved by hand: no test waits out the gap."""
    def __init__(self, monkeypatch):
        self.now = 1000.0
        monkeypatch.setattr(mcp_server, "_clock", lambda: self.now)


_FREE_ANSWER = {"needs_confirmation": True, "message": "Proceed?"}


@pytest.mark.guard
def test_outside_a_free_ask_carries_the_free_note_and_a_paid_ask_does_not(monkeypatch):
    window = _Window(monkeypatch)
    _Hand(monkeypatch)
    free = mcp_server._ask("queue_dub", _FREE_ANSWER, "p")
    assert free["message"] == "Proceed?" + mcp_server.OUTSIDE_FREE_NOTE and window.asks == []
    assert "end your reply" in mcp_server.OUTSIDE_FREE_NOTE and "confirm=true" in mcp_server.OUTSIDE_FREE_NOTE
    paid = mcp_server._ask("queue_dub", _FREE_ANSWER, "q", card={"name": "a.mp4"})
    assert paid["message"] == "Proceed?" + (mcp_server.OUTSIDE_NOTE % "Approve")


@pytest.mark.guard
def test_inside_the_app_a_free_ask_carries_no_note_and_keeps_no_clock(monkeypatch):
    monkeypatch.setattr(mcp_server, "OUTSIDE", False)
    monkeypatch.setattr(mcp_server, "_clock", lambda: pytest.fail("the clock is read only outside"))
    out = mcp_server._ask("queue_dub", dict(_FREE_ANSWER), "p")
    assert out["message"] == "Proceed?" and mcp_server._outside_put == {}


@pytest.mark.guard
def test_outside_a_free_confirm_under_the_gap_after_the_ask_is_refused_and_starts_nothing(monkeypatch):
    window = _Window(monkeypatch)
    hand = _Hand(monkeypatch)
    mcp_server._ask("erase_subtitles", _FREE_ANSWER, "p")
    hand.now += mcp_server.OUTSIDE_FREE_GAP - 0.1
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server._answered("erase_subtitles", "p")
    assert str(e.value) == mcp_server.NOT_ANSWERED_YET
    assert window.started == [] and window.takes == []
    with pytest.raises(mcp_server.Refusal):         # the entry stays: asking again does not get through either
        mcp_server._answered("erase_subtitles", "p")


@pytest.mark.guard
def test_outside_the_same_confirm_the_gap_or_more_after_the_ask_goes_through_and_is_forgotten(monkeypatch):
    _Window(monkeypatch)
    hand = _Hand(monkeypatch)
    mcp_server._ask("erase_subtitles", _FREE_ANSWER, "p")
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    mcp_server._answered("erase_subtitles", "p")
    assert mcp_server._outside_put == {}
    mcp_server._answered("erase_subtitles", "p")    # nothing on record now: it goes through again


@pytest.mark.guard
def test_outside_a_free_confirm_nobody_put_goes_through(monkeypatch):
    window = _Window(monkeypatch)
    _Hand(monkeypatch)
    mcp_server._answered("erase_subtitles", "p")    # the user's own message said to go
    assert window.takes == []


@pytest.mark.guard
def test_outside_a_free_ask_for_one_plan_does_not_hold_back_another(monkeypatch):
    _Window(monkeypatch)
    _Hand(monkeypatch)
    mcp_server._ask("erase_subtitles", _FREE_ANSWER, "A")
    mcp_server._answered("erase_subtitles", "B")
    mcp_server._answered("remake_voices", "A")      # nor the same plan under another tool
    with pytest.raises(mcp_server.Refusal):
        mcp_server._answered("erase_subtitles", "A")


@pytest.mark.guard
def test_outside_a_paid_confirm_still_goes_to_the_window(monkeypatch):
    window = _Window(monkeypatch, takes=["approved"])
    hand = _Hand(monkeypatch)
    mcp_server._ask("queue_dub", _FREE_ANSWER, "p", card={"name": "a.mp4"})
    mcp_server._outside_put[("queue_dub", "p")] = hand.now     # a free entry for the same plan, just put
    mcp_server._answered("queue_dub", "p", paid=True)      # no gap: the window's press is the answer
    assert window.takes == [{"tool": "queue_dub", "plan": "p"}]
    assert mcp_server._outside_put == {("queue_dub", "p"): hand.now}   # the free gap did not answer it


FREE_STARTED = ("Started at once because it is free. Tell the user what is running: "
                "the file, the language and the engines named here.")


def _job_read_as(monkeypatch, window, answer):
    """The app's answer to the job read after a start (an exception is raised); the paths read are kept."""
    reads, plain = [], window.get
    def get(url, **kw):
        if "/api/dub/jobs/j1" not in url:
            return plain(url, **kw)
        reads.append(url)
        if isinstance(answer, Exception):
            raise answer
        return answer
    monkeypatch.setattr(mcp_server.httpx, "get", get)
    return reads


_ENGINES = {"stt_engine": "whisper", "separation": "demucs", "translator": "chatgpt", "tts": "moss"}


@pytest.mark.guard
def test_outside_a_free_dub_names_the_engines_it_runs_with(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    _job_read_as(monkeypatch, window, _Response(200, {"id": "j1", **_ENGINES}))
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "en")
    assert out["engines"] == {"transcription": "whisper", "separation": "demucs",
                              "translation": "chatgpt", "voice": "moss"}
    assert out["message"] == FREE_STARTED and out["job_id"] == "j1"


@pytest.mark.guard
@pytest.mark.parametrize("record", [{**_ENGINES, "tts": ""}, {k: v for k, v in _ENGINES.items() if k != "tts"}])
def test_outside_an_engine_the_job_record_lacks_is_left_out(monkeypatch, tmp_path, record):
    window = _Window(monkeypatch)
    _job_read_as(monkeypatch, window, _Response(200, {"id": "j1", **record}))
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "en")
    assert out["engines"] == {"transcription": "whisper", "separation": "demucs", "translation": "chatgpt"}


@pytest.mark.guard
@pytest.mark.parametrize("failure", [_Response(500, {}), _Response(404, {}), _Response(200, ["not a job"]),
                                     httpx.ConnectError("closed"), RuntimeError("boom")])
def test_outside_a_job_read_that_fails_leaves_the_started_dub_answer_without_engines(monkeypatch, tmp_path, failure):
    window = _Window(monkeypatch)
    reads = _job_read_as(monkeypatch, window, failure)
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "en")
    assert out == {"job_id": "j1", "status": "queued", "started": True, "message": FREE_STARTED}
    assert len(reads) == 1


@pytest.mark.guard
def test_inside_the_app_a_free_start_is_unchanged_and_reads_no_job(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    monkeypatch.setattr(mcp_server, "OUTSIDE", False)
    reads = _job_read_as(monkeypatch, window, _Response(200, {"id": "j1", **_ENGINES}))
    mcp_server.queue_dub(str(_a_video(tmp_path)), "en")                      # asks
    mcp_server._REPLY += 1
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "en", confirm=True)
    assert out == {"job_id": "j1", "status": "queued", "started": True} and reads == []


@pytest.mark.guard
def test_outside_a_paid_start_names_no_engines_and_reads_no_job(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["approved"])
    reads = _job_read_as(monkeypatch, window, _Response(200, {"id": "j1", **_ENGINES}))
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "en", dub_mode="perso", confirm=True)
    assert "engines" not in out and "message" not in out and reads == []


@pytest.mark.guard
def test_outside_a_free_dub_starts_at_the_first_call_and_puts_nothing_to_anyone(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    _Hand(monkeypatch)
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "ko")
    assert out == {"job_id": "j1", "status": "queued", "started": True, "message": FREE_STARTED}
    assert window.started == ["/api/dub/start", "/api/outside/asks/withdraw"]
    assert window.asks == [] and window.takes == [] and mcp_server._outside_put == {}


def _under_way(monkeypatch, tmp_path, **job):
    """A free Korean dubbing of _a_video's video in the line, with its own copy of the video in its folder."""
    window = _Window(monkeypatch, jobs=[{"id": "aaaa1111", "status": "running", "dub_mode": "local",
                                         "language_code": "ko", **job}])
    work = tmp_path / "work"
    work.mkdir()
    (work / "input.mp4").write_bytes(b"video-bytes")
    listed = window.get
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: (
        _Response(200, {"id": "aaaa1111", "work_dir": str(work)}) if url.endswith("/api/dub/jobs/aaaa1111")
        else listed(url, **kw)))
    return window


@pytest.mark.guard
@pytest.mark.parametrize("status", ["running", "queued"])
def test_a_free_dub_of_a_video_already_being_dubbed_into_that_language_starts_no_second_one(monkeypatch, tmp_path, status):
    # Two Claude conversations asked for the same free dubbing four seconds apart, and two jobs ran (checklist J109).
    window = _under_way(monkeypatch, tmp_path, status=status)
    with pytest.raises(mcp_server.Refusal) as refused:
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", confirm=True)
    assert str(refused.value) == (
        "This video is already being dubbed into Korean: job aaaa1111 is %s. Nothing new was started. "
        "Tell the user that; get_job_status follows that job, and cancel_dub stops it if they want to start over." % status)
    assert window.started == []


@pytest.mark.guard
def test_a_waiting_link_whose_video_is_not_here_yet_does_not_hide_the_same_dub_behind_it(monkeypatch, tmp_path):
    window = _under_way(monkeypatch, tmp_path)
    window.jobs.insert(0, {"id": "bbbb2222", "status": "queued", "dub_mode": "local", "language_code": "ko"})
    empty = tmp_path / "link"
    empty.mkdir()
    known = mcp_server.httpx.get
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: (
        _Response(200, {"id": "bbbb2222", "work_dir": str(empty)}) if url.endswith("/api/dub/jobs/bbbb2222")
        else known(url, **kw)))
    with pytest.raises(mcp_server.Refusal, match="job aaaa1111 is running"):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", confirm=True)
    assert window.started == []


@pytest.mark.guard
@pytest.mark.parametrize("job, language, video", [
    ({"status": "done"}, "ko", b"video-bytes"),        # over: dubbing it once more is the user's to ask for
    ({"status": "cancelled"}, "ko", b"video-bytes"),
    ({"status": "error"}, "ko", b"video-bytes"),
    ({}, "en", b"video-bytes"),                         # another language
    ({}, "ko", b"other-bytes"),                         # another video, of the same size
    ({"dub_mode": "perso"}, "ko", b"video-bytes"),      # a paid dubbing is not this free one
    ({"kind": "erase"}, "ko", b"video-bytes"),          # nor is an erase of it
])
def test_a_free_dub_starts_beside_any_other_work_on_the_video(monkeypatch, tmp_path, job, language, video):
    window = _under_way(monkeypatch, tmp_path, **job)
    path = _a_video(tmp_path)
    path.write_bytes(video)
    assert mcp_server.queue_dub(str(path), language, confirm=True)["job_id"] == "j1"
    assert window.started[0] == "/api/dub/start"


@pytest.mark.guard
@pytest.mark.parametrize("choice", [{"dub_mode": "perso"}, {"stt": "perso"}, {"translator": "gemini"}])
def test_outside_a_paid_dub_without_confirm_still_asks_and_starts_nothing(monkeypatch, tmp_path, choice):
    window = _Window(monkeypatch)
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", **choice)
    assert out["needs_confirmation"] is True and "job_id" not in out
    assert len(window.asks) == 1 and "/api/dub/start" not in window.started


@pytest.mark.guard
@pytest.mark.parametrize("defaults", [{"stt": "perso"}, {"translator": "gemini"}])
def test_outside_a_local_dub_whose_saved_defaults_spend_still_asks_and_starts_nothing(monkeypatch, tmp_path, defaults):
    window = _Window(monkeypatch)
    window.defaults = defaults
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="local")
    assert out["needs_confirmation"] is True and "job_id" not in out
    assert len(window.asks) == 1 and "/api/dub/start" not in window.started


@pytest.mark.guard
def test_outside_erasing_subtitles_starts_at_the_first_call(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    out = mcp_server.erase_subtitles(str(_a_video(tmp_path)), area="whole")
    assert out["job_id"] == "j1" and "needs_confirmation" not in out
    assert window.started == ["/api/erase"] and window.asks == [] and mcp_server._outside_put == {}


@pytest.mark.guard
def test_outside_remaking_every_voice_of_a_local_dub_starts_at_the_first_call(monkeypatch):
    window = _Window(monkeypatch)
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {
        "id": "job7", "dub_mode": "local", "language_code": "ko", "result": {"out_path": "/w/dubbed/dubbed.mp4"}}))
    monkeypatch.setattr(mcp_server, "load_lines", lambda work, lang: [{"line": 1, "text": "one"}])
    mcp_server.remake_voices("job7", every_line=True)
    assert window.started == ["/api/dub/jobs/job7/voices/all"]
    assert window.asks == [] and mcp_server._outside_put == {}


@pytest.mark.guard
def test_outside_a_perso_line_remake_and_a_workspace_choice_still_ask_first(monkeypatch):
    window = _Window(monkeypatch)
    _Hand(monkeypatch)
    out = mcp_server.remake_line_voice("job7", 3)
    assert out["needs_confirmation"] is True and window.started == []
    assert ("remake_line_voice", "job7:3") in mcp_server._outside_put
    app, _ = _workspaces(monkeypatch)
    assert mcp_server.set_perso_workspace(11)["needs_confirmation"] is True and app.posted == []


@pytest.mark.guard
def test_outside_a_free_dub_start_withdraws_the_paid_questions_of_that_video_once_after_it(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    video = str(_a_video(tmp_path))
    mcp_server.queue_dub(video, "ko")
    assert window.withdrawn == [{"tool": "queue_dub", "plan": mcp_server._video_plan(video) + "|ko"}]
    assert window.started == ["/api/dub/start", "/api/outside/asks/withdraw"]


@pytest.mark.guard
def test_outside_the_withdraw_after_a_free_dub_start_reaches_that_language_only(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["approved"])
    video = str(_a_video(tmp_path))
    mcp_server.queue_dub(video, "ja", dub_mode="perso", perso_model="oriole")
    mcp_server.queue_dub(video, "ko", dub_mode="perso", perso_model="oriole")
    paid_ja, paid_ko = [a["plan"] for a in window.asks]
    mcp_server.queue_dub(video, "ko")
    posted = window.withdrawn[0]["plan"]
    # the ledger deletes a waiting plan equal to this or starting with it and "|"
    assert paid_ko.startswith(posted + "|") and not (paid_ja == posted or paid_ja.startswith(posted + "|"))


@pytest.mark.guard
def test_outside_a_free_dub_start_the_app_refuses_withdraws_nothing(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: _Response(409, {"detail": "busy"}))
    with pytest.raises(mcp_server.Refusal):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko")
    assert window.withdrawn == []


@pytest.mark.guard
def test_outside_a_paid_dub_start_withdraws_nothing(monkeypatch, tmp_path):
    window = _Window(monkeypatch, takes=["approved"])
    mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    assert window.started == ["/api/dub/start"] and window.withdrawn == []


@pytest.mark.guard
@pytest.mark.parametrize("failure", [_Response(500, {}), httpx.ReadTimeout("slow"), RuntimeError("boom")])
def test_outside_a_withdraw_that_fails_leaves_the_dub_answer_alone(monkeypatch, tmp_path, failure):
    window = _Window(monkeypatch)
    window.withdraw_answer = failure
    out = mcp_server.queue_dub(str(_a_video(tmp_path)), "ko")
    assert out == {"job_id": "j1", "status": "queued", "started": True, "message": FREE_STARTED}
    assert len(window.withdrawn) == 1


@pytest.mark.guard
def test_outside_a_local_extraction_withdraws_the_paid_questions_of_that_video(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    video = str(_a_video(tmp_path))
    mcp_server.extract_subtitles(video, "local")
    assert window.withdrawn == [{"tool": "extract_subtitles", "plan": mcp_server._video_plan(video)}]
    assert window.started == ["/api/subtitles/extract", "/api/outside/asks/withdraw"]


@pytest.mark.guard
def test_inside_the_app_no_withdraw_is_posted(monkeypatch, tmp_path):
    video = str(_a_video(tmp_path))
    posted = []
    monkeypatch.setattr(mcp_server.httpx, "post",
                        lambda url, **kw: posted.append(url) or _Response(200, {"job_id": "j1"}))
    mcp_server.queue_dub(video, "ko", confirm=True)
    mcp_server.extract_subtitles(video, "local")
    assert posted and not any("/outside/" in u for u in posted)


# Final fix wave: money-guarding edges of the outside tool server.
@pytest.mark.guard
@pytest.mark.parametrize("runtime_json", [None, "{not json", "{}", '{"backend_url": ""}', '{"backend_url": 5}'])
def test_outside_with_no_address_to_read_nothing_is_sent_anywhere(monkeypatch, tmp_path, runtime_json):
    # While the app is starting (the address is written only after READY) or when runtime.json
    # cannot be read, the stock port is some other local program's: never knock there.
    if runtime_json is not None:
        (tmp_path / "runtime.json").write_text(runtime_json, encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    sent = []
    monkeypatch.setattr(mcp_server.httpx, "get", lambda *a, **kw: sent.append(a) or _Response(200, {}))
    monkeypatch.setattr(mcp_server.httpx, "post", lambda *a, **kw: sent.append(a) or _Response(200, {}))
    with pytest.raises(mcp_server.Refusal, match="PersoDub is not running"):
        mcp_server._api()
    with pytest.raises(mcp_server.Refusal, match="PersoDub is not running"):
        mcp_server.queue_dub(str(_a_video(tmp_path)), "ko", confirm=True)
    assert sent == []


@pytest.mark.guard
def test_outside_with_no_kit_at_all_nothing_is_sent_anywhere(monkeypatch):
    monkeypatch.delenv("PERSODUB_KIT_DIR", raising=False)
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    with pytest.raises(mcp_server.Refusal, match="PersoDub is not running"):
        mcp_server._api()


@pytest.mark.guard
@pytest.mark.parametrize("in_app", [False, True])
def test_a_failed_read_of_the_saved_choices_starts_nothing(monkeypatch, tmp_path, in_app):
    # A 500 from /api/setup read as "everything local": the dub started on defaults that may be Perso.
    video = str(_a_video(tmp_path))
    started = []
    if in_app:
        monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: started.append(url) or _Response(200, {}))
    else:
        started = _Window(monkeypatch).started
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(500, {"detail": "boom"}))
    with pytest.raises(mcp_server.Refusal, match="saved dubbing choices cannot be read right now"):
        mcp_server.queue_dub(video, "ko", dub_mode="local", confirm=True)
    assert started == []


def _stdio_path(extra_env):
    """The PATH a tool server process has once it is imported, with the given environment."""
    import subprocess
    import sys
    env = {k: v for k, v in os.environ.items() if k not in ("PERSODUB_OUTSIDE", "PERSODUB_BIN_DIR")}
    out = subprocess.run(
        [sys.executable, "-c", "import os, app.mcp_server; print(os.environ.get('PATH', ''))"],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
        env={**env, **extra_env}, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return out.stdout.strip(), env.get("PATH", "")


def test_outside_the_kits_bin_folder_is_put_in_front_of_the_path():
    # The shell does this for the backend only; a user's Claude starts the tool server with its own PATH.
    path, before = _stdio_path({"PERSODUB_OUTSIDE": "1", "PERSODUB_BIN_DIR": "/kit/bin"})
    assert path == "/kit/bin" + os.pathsep + before


def test_inside_the_app_the_path_is_left_alone():
    path, before = _stdio_path({"PERSODUB_BIN_DIR": "/kit/bin"})
    assert path == before


def test_erase_subtitles_bottom_without_ffprobe_says_so_in_a_sentence(monkeypatch, tmp_path):
    def missing(p):
        raise FileNotFoundError("ffprobe")

    monkeypatch.setattr(mcp_server.media, "video_size", missing)
    with pytest.raises(mcp_server.Refusal, match=r"cannot be measured right now -- give the area as \[ymin, ymax, xmin, xmax\]"):
        mcp_server._erase_area(str(_a_video(tmp_path)), "bottom")


def test_the_same_file_named_with_other_case_has_one_plan_where_paths_ignore_case(monkeypatch):
    # Windows: C:\Videos\A.mp4 and c:/videos/A.mp4 are one file; normcase is what says so.
    monkeypatch.setattr(mcp_server.os.path, "normcase", lambda p: p.lower().replace("\\", "/"))
    assert mcp_server._video_plan("/Videos/A.mp4") == mcp_server._video_plan("/videos/A.mp4")
    assert mcp_server._video_plan("/Videos/A.mp4").startswith("A.mp4#")


# What is said is what Perso takes (owner, 2026-12-05): 0.05 credits a second, quoted to a tenth and never under.
def test_extract_subtitles_says_the_amount_that_is_taken_and_the_card_carries_it(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, params=None, timeout=None, headers=None: _Response(
        200, {"seconds": 10.0, "credits_estimate": 0.5, "credits_balance": 100}))
    out = mcp_server.extract_subtitles(str(_a_video(tmp_path)), engine="perso")
    assert "about 0.5 Perso credits" in out["message"]
    assert window.asks[0]["credits"] == 0.5
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, params=None, timeout=None, headers=None: _Response(
        200, {"seconds": 20.0, "credits_estimate": 1.0, "credits_balance": 100}))
    assert "about 1 Perso credits" in mcp_server.extract_subtitles(str(_a_video(tmp_path)), engine="perso")["message"]


def test_queue_dub_quotes_each_cloud_step_to_a_tenth(monkeypatch, tmp_path):
    window = _Window(monkeypatch)
    video = str(_a_video(tmp_path))

    def get(url, params=None, timeout=None, headers=None):
        if url.endswith("/api/setup"):
            return _Response(200, {"defaults": {}})
        return _Response(200, {"seconds": 10.0, "credits_estimate": 0.5, "credits_balance": 100})

    monkeypatch.setattr(mcp_server.httpx, "get", get)
    assert "about 0.5 credits" in mcp_server.queue_dub(video, "en", stt="perso")["message"]
    assert "about 1 credits" in mcp_server.queue_dub(video, "en", stt="perso", separation="perso")["message"]
    assert [a["credits"] for a in window.asks] == [0.5, 1.0]


def test_outside_calls_to_the_app_carry_the_outside_header_and_inside_ones_do_not(monkeypatch):
    # The app's log says a call came from a user's own Claude (app/main.py).
    seen = []
    monkeypatch.setattr(mcp_server.runtime, "url", lambda name: "http://127.0.0.1:53124")
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: seen.append(kw.get("headers")) or _Response())
    monkeypatch.setattr(mcp_server.httpx, "post", lambda url, **kw: seen.append(kw.get("headers")) or _Response())
    for outside in (True, False):
        seen.clear()
        monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
        mcp_server._api_get("/api/setup")
        mcp_server._api_post("/api/dub/jobs", json={})
        want = {"X-PersoDub-Outside": "1", "X-PersoDub-Client": "other"} if outside else None
        assert seen == [want, want]


# A finished dub is something Claude can point to, so nobody opens the window to press Download.
_DONE_DUB = {"status": "done", "kind": "dub", "logs": [], "result": {"out_path": "/w/day/dubbed.mp4"}}


@pytest.mark.parametrize("job, path", [
    (_DONE_DUB, "/w/day/dubbed.mp4"),
    ({**_DONE_DUB, "kind": None}, "/w/day/dubbed.mp4"),      # a record with no kind is a dub
    ({**_DONE_DUB, "result": {}}, None),
    ({**_DONE_DUB, "result": None}, None),
    ({**_DONE_DUB, "result": {"out_path": ""}}, None),
    ({**_DONE_DUB, "status": "running"}, None),
])
def test_get_job_status_of_a_dub_says_where_the_finished_video_is(monkeypatch, job, path):
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, job))
    out = mcp_server.get_job_status("d1")
    assert out.get("result_path") == path and ("result_path" in out) == bool(path)


def test_get_job_status_of_a_dub_on_perso_gives_the_projects_page_with_the_running_apps_tag(monkeypatch):
    # ui/src/edition.mjs persoResultLink with GET /api/settings perso_utm: the tag comes from the running app
    # (its version is in it), never from this process's own import of it.
    on_perso = {"status": "on_perso", "kind": "dub", "logs": [], "perso_project_seq": 400002}
    tag = "utm_source=x&utm_medium=desktop-app&utm_campaign=c&utm_term=v7.8.9"

    def get(url, **kw):
        if url.endswith("/api/settings"):
            return settings
        return _Response(200, on_perso)
    monkeypatch.setattr(mcp_server.httpx, "get", get)
    settings = _Response(200, {"perso_utm": tag})
    out = mcp_server.get_job_status("d1")
    assert out["perso_link"] == "https://perso.ai/en/workspace/vt/detail/400002?%s&utm_content=result" % tag
    assert "result_path" not in out
    for no_tag in (_Response(500, {}), _Response(200, {}), _Response(200, {"perso_utm": ""})):
        settings = no_tag
        assert "perso_link" not in mcp_server.get_job_status("d1")
    settings = _Response(200, {"perso_utm": tag})
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: _Response(200, {**on_perso, "perso_project_seq": None}))
    assert "perso_link" not in mcp_server.get_job_status("d1")


# A refusal from the Perso routes that sends the user to a button: from outside,
# the tool says which tool to call instead (the routes' own words stay, the
# screens read them). The route gives the tool nothing but its sentence (detail),
# in whichever language the app speaks, so it is the sentence that is matched.
def _sentence_of(error):
    from app.api.script import _perso_says
    return _perso_says(error)


def _route_sentences():
    from app import perso_client as pc
    from app.perso_edit import never_fetched
    return [
        (never_fetched(), "Perso redid this job and the result was never fetched. Call proofread_dub: fetching it is free."),
        (_sentence_of(pc.PersoProjectFailedError("x"))[1],
         "Perso could not finish this job. Call the same tool again in a minute."),
        (_sentence_of(TimeoutError())[1],
         "Perso did not answer in time. The change may still have been made. Call the same tool again in a minute."),
        (_sentence_of(RuntimeError())[1],
         "Perso could not make the change. Call the same tool again in a minute."),
        ("Perso is still making this line's voice. Press the button again in a minute: it is not paid for twice.",
         "Perso is still making this line's voice. Call the same tool again in a minute: it is not paid for twice."),
        ("This project changed on Perso since it was fetched. Use All at once, or make it editable again.",
         "This project changed on Perso since it was fetched. Call proofread_dub to remake it (paid: it asks the user first). "
         "Fetching it again for free is only in the PersoDub window: Make it editable again."),
        (_sentence_of(pc.PersoModelRefusedError("x"))[1],
         "This dubbing's Perso voice cannot remake one line at a time. Call proofread_dub to remake every line."),
    ]


def _relayed(monkeypatch, sentence, status=409, outside=True):
    app = _PersoApp(monkeypatch)
    app.answer = _Response(status, {"detail": sentence})
    monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
    monkeypatch.setattr(mcp_server.runtime, "url", lambda name: mcp_server.API)
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server._perso_post("/api/dub/jobs/job7/perso/proofread", "fallback")
    return str(e.value)


@pytest.mark.parametrize("n", range(7))
def test_outside_a_press_this_refusal_becomes_a_call_this_tool_one(monkeypatch, n):
    said, wanted = _route_sentences()[n]
    assert "ress" in said or "Use All at once" in said        # the route does send the user to a button
    out = _relayed(monkeypatch, said)
    assert out == wanted and "ress" not in out


@pytest.mark.parametrize("n", range(7))
def test_inside_the_app_the_refusal_is_the_routes_own_sentence(monkeypatch, n):
    said = _route_sentences()[n][0]
    assert _relayed(monkeypatch, said, outside=False) == said


def test_outside_Perso_own_words_after_the_first_line_are_kept(monkeypatch):
    from app import perso_client as pc
    said = _sentence_of(pc.PersoProjectFailedError("x", "No face found", "E12"))[1]
    assert _relayed(monkeypatch, said, 502) == (
        "Perso could not finish this job. Call the same tool again in a minute.\nNo face found (E12)")


def test_outside_the_sentence_is_known_in_the_apps_other_languages_too(monkeypatch):
    from app import i18n
    monkeypatch.setattr(i18n, "_language", "ko")
    said = _route_sentences()[0][0]
    assert said != "Perso redid this job and the result was never fetched. Press All at once to fetch it. It is not paid for again."
    assert _relayed(monkeypatch, said).endswith("Call proofread_dub: fetching it is free.")


def test_outside_an_answer_that_is_not_one_of_them_is_untouched(monkeypatch):
    assert _relayed(monkeypatch, "Perso credits are used up. Recharge to continue.", 402) == \
        "Perso credits are used up. Recharge to continue."


def test_outside_the_job_status_does_not_send_the_user_to_a_button_either(monkeypatch):
    from app.perso_edit import never_fetched
    _PersoApp(monkeypatch, edit={"available": False, "reason": never_fetched(), "unfetched": True})
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    monkeypatch.setattr(mcp_server.runtime, "url", lambda name: mcp_server.API)
    out = mcp_server.get_job_status("job7")
    assert out["perso_edit"]["reason"].endswith("Call proofread_dub: fetching it is free.")


# --- ChatGPT sign-in, another translator, and Resume: what the window has a button for ---------

class _App:
    """The app as sign_in_chatgpt, retranslate_lines and resume_dub see it: what each
    GET answers by path, and every POST recorded with its body."""

    def __init__(self, monkeypatch, outside=True, gets=None, post_answer=None):
        self.gets = gets or {}
        self.asked = []
        self.posted = []
        self.answer = post_answer or _Response(200, {"started": True})
        self.clock = _Clock()
        monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
        monkeypatch.setattr(mcp_server.runtime, "url", lambda name: "http://127.0.0.1:53124")
        monkeypatch.setattr(mcp_server, "time", self.clock)
        monkeypatch.setattr(mcp_server.httpx, "get", self.get)
        monkeypatch.setattr(mcp_server.httpx, "post", self.post)

    def get(self, url, params=None, **kw):
        path = url[url.index("/api/"):]
        self.asked.append(path)
        got = self.gets[path]
        return got.pop(0) if isinstance(got, list) else got

    def post(self, url, json=None, data=None, files=None, **kw):
        self.posted.append((url[url.index("/api/"):], json))
        return self.answer.pop(0) if isinstance(self.answer, list) else self.answer


def _chatgpt_is(logged_in):
    return {"/api/agent/status": _Response(200, {"agents": [
        {"id": "claude", "logged_in": True}, {"id": "chatgpt", "logged_in": logged_in}]})}


def test_outside_signing_in_to_chatgpt_posts_the_login_once(monkeypatch):
    app = _App(monkeypatch, gets=_chatgpt_is(False))
    assert mcp_server.sign_in_chatgpt() == {"state": "opened", "message":
        "A ChatGPT sign-in page opened in the user's browser. Ask them to sign in there and tell you "
        "when they are done; then call this again to check."}
    assert app.posted == [("/api/agent/login", {"agent": "chatgpt"})]


def test_outside_already_signed_in_to_chatgpt_posts_nothing_and_says_so(monkeypatch):
    app = _App(monkeypatch, gets=_chatgpt_is(True))
    out = mcp_server.sign_in_chatgpt()
    assert out["state"] == "signed_in" and "already signed in" in out["message"]
    assert app.posted == []


def test_outside_a_chatgpt_check_that_has_not_landed_is_asked_again_and_never_opens_a_second_page(monkeypatch):
    # The app answers "not known yet" the first time it is asked after a sign-in began.
    app = _App(monkeypatch, gets={"/api/agent/status": [
        _Response(200, {"agents": [{"id": "chatgpt", "logged_in": None}]}),
        _Response(200, {"agents": [{"id": "chatgpt", "logged_in": True}]})]})
    assert mcp_server.sign_in_chatgpt()["state"] == "signed_in"
    assert app.posted == [] and app.clock.slept_at == [0.0]


def test_outside_a_chatgpt_check_that_never_lands_is_a_refusal_and_posts_nothing(monkeypatch):
    app = _App(monkeypatch, gets={"/api/agent/status": _Response(200, {"agents": [{"id": "chatgpt", "logged_in": None}]})})
    with pytest.raises(mcp_server.Refusal, match="Could not tell whether ChatGPT is signed in"):
        mcp_server.sign_in_chatgpt()
    assert app.posted == []


def test_outside_a_refused_chatgpt_login_is_relayed_in_the_routes_words(monkeypatch):
    _App(monkeypatch, gets=_chatgpt_is(False), post_answer=_Response(502, {"detail": "Could not download the ChatGPT sign-in."}))
    with pytest.raises(mcp_server.Refusal, match="Could not download the ChatGPT sign-in"):
        mcp_server.sign_in_chatgpt()


def test_inside_the_app_signing_in_to_chatgpt_is_refused_naming_the_button_and_nothing_is_sent(monkeypatch):
    app = _App(monkeypatch, outside=False, gets=_chatgpt_is(False))
    with pytest.raises(mcp_server.Refusal, match="Sign in with ChatGPT in Settings"):
        mcp_server.sign_in_chatgpt()
    assert app.posted == [] and app.asked == []


_NEEDS_SIGN_IN = "ChatGPT translation needs a ChatGPT sign-in. Open Settings and press Sign in with ChatGPT first."


def _a_dub_refused_for_the_sign_in(monkeypatch, tmp_path, outside):
    _App(monkeypatch, outside=outside, gets={"/api/setup": _Response(200, {"defaults": {}})},
         post_answer=_Response(422, {"detail": _NEEDS_SIGN_IN}))
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server.queue_dub(str(_tmp_video(tmp_path)), "ko", confirm=True)
    return str(e.value)


def test_the_sign_in_refusal_of_a_dub_names_the_tool_outside_and_the_button_inside(monkeypatch, tmp_path):
    out = _a_dub_refused_for_the_sign_in(monkeypatch, tmp_path, outside=True)
    assert out == "ChatGPT translation needs a ChatGPT sign-in. Call sign_in_chatgpt, or use another translator."
    assert "Open Settings" not in out
    assert _a_dub_refused_for_the_sign_in(monkeypatch, tmp_path, outside=False) == _NEEDS_SIGN_IN


def test_the_sign_in_refusal_of_a_retranslation_names_the_tool_outside_only(monkeypatch):
    for outside, said in ((True, "Sign in to ChatGPT first. Call sign_in_chatgpt, or use another translator."),
                          (False, "Sign in to ChatGPT first.")):
        _App(monkeypatch, outside=outside, post_answer=_Response(422, {"detail": "Sign in to ChatGPT first."}))
        with pytest.raises(mcp_server.Refusal) as e:
            mcp_server.retranslate_lines("job7", [2])
        assert str(e.value) == said


def test_retranslating_with_another_translator_sends_it_and_without_sends_the_body_as_before(monkeypatch):
    app = _App(monkeypatch, post_answer=_Response(200, {"changed": []}))
    mcp_server.retranslate_lines("job7", [2], translator="gemma")
    mcp_server.retranslate_lines("job7", [2])
    assert app.posted == [("/api/dub/jobs/job7/retranslate", {"lines": [2], "translator": "gemma"}),
                          ("/api/dub/jobs/job7/retranslate", {"lines": [2]})]


def _stopped(**fields):
    return {"id": "j1", "status": "error", "dub_mode": "local", "stt_engine": "whisper",
            "separation": "demucs", "translator": "hunyuan", **fields}


def _resuming(monkeypatch, job, outside=True, answer=None):
    return _App(monkeypatch, outside=outside, post_answer=answer or _Response(200, {"job_id": "j1"}), gets={
        "/api/dub/jobs/j1": _Response(200, job), "/api/setup": _Response(200, {"defaults": {}})})


@pytest.mark.parametrize("outside", [True, False])
def test_resuming_a_stopped_free_dubbing_posts_the_resume_and_answers_its_id_and_status(monkeypatch, outside):
    app = _resuming(monkeypatch, _stopped(), outside)
    assert mcp_server.resume_dub("j1") == {"job_id": "j1", "status": "queued"}
    assert app.posted == [("/api/dub/jobs/j1/resume", {})]


def test_resuming_with_another_translator_sends_it(monkeypatch):
    app = _resuming(monkeypatch, _stopped(translator="chatgpt"))
    mcp_server.resume_dub("j1", translator="hunyuan")
    assert app.posted == [("/api/dub/jobs/j1/resume", {"translator": "hunyuan"})]


@pytest.mark.parametrize("job, translator, sentence", [
    (_stopped(dub_mode="perso"), "", "Resuming this job would spend credits."),
    (_stopped(stt_engine="perso"), "", "Resuming this job would spend credits."),
    (_stopped(separation="perso"), "", "Resuming this job would spend credits."),
    (_stopped(translator="gemini"), "", "Resuming this job would use the user's Gemini API quota."),   # its own translator
    (_stopped(), "gemini", "Resuming this job would use the user's Gemini API quota."),                # the one picked for the rest
])
def test_resuming_a_dubbing_that_spends_is_refused_for_its_own_reason_and_posts_nothing(monkeypatch, job, translator, sentence):
    assert mcp_server.TRANSLATORS["gemini"].spends == "Gemini API quota"
    app = _resuming(monkeypatch, job)
    with pytest.raises(mcp_server.Refusal) as refused:
        mcp_server.resume_dub("j1", translator=translator)
    assert str(refused.value) == sentence + " Use queue_dub with its job_id, which asks the user first."
    assert app.posted == []


def test_resuming_with_the_translator_the_dubbing_already_has_says_so_and_posts_nothing(monkeypatch):
    # "Carry on with Hunyuan" on a dubbing Hunyuan was translating: the route's "Cannot resume with translator: hunyuan"
    # gave no reason, and Claude guessed one (checklist J110).
    app = _resuming(monkeypatch, _stopped())
    with pytest.raises(mcp_server.Refusal) as refused:
        mcp_server.resume_dub("j1", translator=" Hunyuan ")
    assert str(refused.value) == ("This dubbing's translator is already Hunyuan. "
                                  "Call resume_dub without translator to carry on with it.")
    assert app.posted == []


def test_resuming_a_job_that_is_not_stopped_relays_the_routes_refusal(monkeypatch):
    _resuming(monkeypatch, _stopped(status="running"), answer=_Response(409, {"detail": "Only a stopped project can be resumed."}))
    with pytest.raises(mcp_server.Refusal, match="Only a stopped project can be resumed."):
        mcp_server.resume_dub("j1")


def test_the_two_new_tools_are_served_and_the_translator_is_described():
    import asyncio
    tools = {t.name: t for t in asyncio.run(mcp_server.mcp.list_tools())}
    assert set(tools["sign_in_chatgpt"].input_schema.get("properties", {})) == set()
    assert set(tools["resume_dub"].input_schema["properties"]) == {"job_id", "translator"}
    for name in ("retranslate_lines", "resume_dub"):
        said = " ".join(tools[name].description.split())
        assert "another translator" in said and '"chatgpt", "hunyuan"' in said


# --- the Perso workspace, chosen from the chat -------------------------------------------------

_SPACES = [{"seq": 11, "name": "Studio A", "tier": "Pro", "credits": 1200},
           {"seq": 12, "name": "Studio B", "tier": "Free", "credits": None}]


def _workspaces(monkeypatch, outside=True, chosen="", spaces=_SPACES, spaces_answer=None):
    app = _App(monkeypatch, outside=outside, post_answer=_Response(200, {"perso_space_seq": "11"}), gets={
        "/api/perso/spaces": spaces_answer or _Response(200, {"spaces": spaces}),
        "/api/settings": _Response(200, {"perso_space_seq": chosen or None})})
    return app, _Hand(monkeypatch)


def test_outside_the_workspaces_come_back_as_the_route_gives_them_with_the_chosen_one_marked(monkeypatch):
    _workspaces(monkeypatch, chosen="12")
    assert mcp_server.list_perso_workspaces() == [{**_SPACES[0], "chosen": False}, {**_SPACES[1], "chosen": True}]


def test_outside_listing_the_workspaces_with_none_chosen_marks_none(monkeypatch):
    _workspaces(monkeypatch)
    assert [w["chosen"] for w in mcp_server.list_perso_workspaces()] == [False, False]


def test_outside_listing_the_workspaces_with_no_key_relays_the_routes_refusal(monkeypatch):
    _workspaces(monkeypatch, spaces_answer=_Response(409, {"detail": "Enter a Perso API key to see its workspaces"}))
    with pytest.raises(mcp_server.Refusal, match="Enter a Perso API key to see its workspaces"):
        mcp_server.list_perso_workspaces()


def test_outside_choosing_a_workspace_without_confirm_saves_nothing_and_names_it(monkeypatch):
    app, _ = _workspaces(monkeypatch)
    out = mcp_server.set_perso_workspace(11)
    assert app.posted == [] and out["needs_confirmation"] is True
    assert "Studio A" in out["message"] and "Pro" in out["message"] and "1200" in out["message"]
    assert "confirm=true" in out["message"]


def test_outside_confirming_the_workspace_before_the_gap_is_refused_and_saves_nothing(monkeypatch):
    app, hand = _workspaces(monkeypatch)
    mcp_server.set_perso_workspace(11)
    hand.now += mcp_server.OUTSIDE_FREE_GAP - 0.1
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server.set_perso_workspace(11, confirm=True)
    assert str(e.value) == mcp_server.NOT_ANSWERED_YET and app.posted == []


def test_outside_confirming_the_workspace_after_the_gap_saves_it_once_and_names_it(monkeypatch):
    app, hand = _workspaces(monkeypatch)
    mcp_server.set_perso_workspace(11)
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    out = mcp_server.set_perso_workspace(11, confirm=True)
    assert app.posted == [("/api/settings", {"perso_space_seq": "11"})]
    assert out["perso_space_seq"] == 11 and "Studio A" in out["message"]


@pytest.mark.parametrize("confirm", [False, True])
def test_outside_a_workspace_number_not_in_the_list_is_refused_naming_the_ones_that_are(monkeypatch, confirm):
    app, _ = _workspaces(monkeypatch)
    with pytest.raises(mcp_server.Refusal, match=r"No Perso workspace 99\. The workspaces are: 11 \(Studio A\), 12 \(Studio B\)"):
        mcp_server.set_perso_workspace(99, confirm=confirm)
    assert app.posted == []


def test_the_workspace_refusal_of_the_route_while_saving_is_relayed(monkeypatch):
    app, hand = _workspaces(monkeypatch)
    app.answer = _Response(422, {"detail": "perso_space_seq must be a workspace number"})
    mcp_server.set_perso_workspace(11)
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    with pytest.raises(mcp_server.Refusal, match="must be a workspace number"):
        mcp_server.set_perso_workspace(11, confirm=True)


@pytest.mark.parametrize("call", [lambda: mcp_server.list_perso_workspaces(),
                                  lambda: mcp_server.set_perso_workspace(11, confirm=True)])
def test_inside_the_app_the_workspace_tools_are_refused_naming_settings_and_nothing_is_sent(monkeypatch, call):
    app, _ = _workspaces(monkeypatch, outside=False)
    with pytest.raises(mcp_server.Refusal, match="Settings"):
        call()
    assert app.posted == [] and app.asked == []


_NO_SPACE = "Select a Perso workspace in Settings."
_PICK_ONE = "Pick a Perso workspace in Settings to see this project's script."


def _a_dub_refused_for_the_workspace(monkeypatch, tmp_path, outside):
    _App(monkeypatch, outside=outside, gets={"/api/setup": _Response(200, {"defaults": {}})},
         post_answer=_Response(422, {"detail": _NO_SPACE}))
    monkeypatch.setattr(mcp_server, "_outside_take", lambda tool, plan: None)   # the window's press is not what is tested
    with pytest.raises(mcp_server.Refusal) as e:
        mcp_server.queue_dub(str(_tmp_video(tmp_path)), "ko", dub_mode="perso", confirm=True)
    return str(e.value)


def test_a_dub_refused_for_the_missing_workspace_names_the_tool_outside_and_says_settings_inside(monkeypatch, tmp_path):
    out = _a_dub_refused_for_the_workspace(monkeypatch, tmp_path, outside=True)
    assert out == "Select a Perso workspace. Call list_perso_workspaces and ask the user which one."
    assert "Settings" not in out
    assert _a_dub_refused_for_the_workspace(monkeypatch, tmp_path, outside=False) == _NO_SPACE


@pytest.mark.parametrize("code", mcp_server.i18n.LANGUAGES)
def test_the_script_workspace_sentence_is_reworded_in_every_language_outside_and_kept_inside(monkeypatch, code):
    ours = mcp_server.i18n._table(code).get(_PICK_ONE, _PICK_ONE)
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    assert str(mcp_server.Refusal(ours)) == ("Pick a Perso workspace to see this project's script. "
                                             "Call list_perso_workspaces and ask the user which one.")
    monkeypatch.setattr(mcp_server, "OUTSIDE", False)
    assert str(mcp_server.Refusal(ours)) == ours


def test_the_workspace_tools_are_served_with_the_arguments_the_brief_names():
    import asyncio
    tools = {t.name: t for t in asyncio.run(mcp_server.mcp.list_tools())}
    assert set(tools["list_perso_workspaces"].input_schema.get("properties", {})) == set()
    assert set(tools["set_perso_workspace"].input_schema["properties"]) == {"workspace", "confirm"}
    assert "never" in " ".join(tools["set_perso_workspace"].description.split()).lower()


# --- fix round 1: a translator named for a re-run is read as the routes read it, and spends nothing unasked ---

@pytest.mark.parametrize("name, job_translator", [("Gemini", "hunyuan"), (" GEMINI ", "hunyuan"), ("  ", "gemini")])
def test_resuming_with_a_translator_that_spends_is_refused_whatever_its_case_or_blanks(monkeypatch, name, job_translator):
    # The route strips and lowercases the name, and a blank one keeps the job's own translator.
    app = _resuming(monkeypatch, _stopped(translator=job_translator))
    with pytest.raises(mcp_server.Refusal, match="would use the user's Gemini API quota"):
        mcp_server.resume_dub("j1", translator=name)
    assert app.posted == []


def test_resuming_with_a_name_that_is_no_translator_is_refused_with_queue_dubs_sentence(monkeypatch):
    app = _resuming(monkeypatch, _stopped())
    with pytest.raises(mcp_server.Refusal, match='translator must be "chatgpt", "gemma", "hunyuan", "gemini" or empty'):
        mcp_server.resume_dub("j1", translator="deepl")
    assert app.posted == []


def test_resuming_sends_the_name_as_the_route_reads_it(monkeypatch):
    app = _resuming(monkeypatch, _stopped(translator="chatgpt"))
    mcp_server.resume_dub("j1", translator=" Hunyuan ")
    assert app.posted == [("/api/dub/jobs/j1/resume", {"translator": "hunyuan"})]


def _retranslating(monkeypatch, job_translator="chatgpt"):
    return _App(monkeypatch, post_answer=_Response(200, {"changed": []}), gets={
        "/api/dub/jobs/job7": _Response(200, {"id": "job7", "status": "done", "dub_mode": "local", "translator": job_translator})})


@pytest.mark.parametrize("name", ["gemini", "Gemini", " GEMINI "])
def test_retranslating_with_gemini_instead_of_the_jobs_own_translator_is_refused_and_posts_nothing(monkeypatch, name):
    app = _retranslating(monkeypatch)
    with pytest.raises(mcp_server.Refusal, match="Re-translating with Gemini spends the user's own quota and is not asked about here. "
                       "Use chatgpt, hunyuan or gemma, or start the dub again with queue_dub, which asks first."):
        mcp_server.retranslate_lines("job7", [2], translator=name)
    assert app.posted == []


def test_retranslating_with_the_jobs_own_gemini_goes_as_before(monkeypatch):
    app = _retranslating(monkeypatch, job_translator="gemini")
    mcp_server.retranslate_lines("job7", [2], translator="Gemini")
    mcp_server.retranslate_lines("job7", [2])
    assert app.posted == [("/api/dub/jobs/job7/retranslate", {"lines": [2], "translator": "gemini"}),
                          ("/api/dub/jobs/job7/retranslate", {"lines": [2]})]


def test_retranslating_names_are_read_like_the_route_reads_them(monkeypatch):
    app = _retranslating(monkeypatch)
    mcp_server.retranslate_lines("job7", [2], translator=" Gemma ")
    mcp_server.retranslate_lines("job7", [2], translator="  ")
    assert app.posted == [("/api/dub/jobs/job7/retranslate", {"lines": [2], "translator": "gemma"}),
                          ("/api/dub/jobs/job7/retranslate", {"lines": [2]})]
    with pytest.raises(mcp_server.Refusal, match='translator must be "chatgpt"'):
        mcp_server.retranslate_lines("job7", [2], translator="deepl")
    assert len(app.posted) == 2


# --- fix round 1: a sign-in that is still open is waited for, never restarted ---

def test_outside_a_chatgpt_sign_in_still_open_is_waited_for_and_posts_nothing(monkeypatch):
    for logged_in in (False, None):
        app = _App(monkeypatch, gets={"/api/agent/status": _Response(200, {"agents": [
            {"id": "chatgpt", "logged_in": logged_in, "signing_in": True}]})})
        assert mcp_server.sign_in_chatgpt() == {"state": "waiting", "message":
            "The ChatGPT sign-in page is still open in the user's browser. Ask them to finish there and tell "
            "you; then call this again."}
        assert app.posted == []


def test_outside_a_chatgpt_check_that_never_lands_does_not_sleep_after_the_last_ask(monkeypatch):
    app = _App(monkeypatch, gets={"/api/agent/status": _Response(200, {"agents": [{"id": "chatgpt", "logged_in": None}]})})
    with pytest.raises(mcp_server.Refusal):
        mcp_server.sign_in_chatgpt()
    assert len(app.asked) == mcp_server.CHATGPT_ASKS and len(app.clock.slept_at) == mcp_server.CHATGPT_ASKS - 1


# --- fix round 1: a stopped job's own error, read through get_job_status, ends in the tools ---

_STOPPED_SAYS = [
    ("ChatGPT is not signed in. Sign in with ChatGPT in Settings, then Resume. Or continue with another translator.",
     "ChatGPT is not signed in. Call sign_in_chatgpt, then resume_dub. Or call resume_dub with another translator."),
    ("ChatGPT usage limit reached for now. Wait for it to reset, then Resume. Or continue with another translator.",
     "ChatGPT usage limit reached for now. Wait for it to reset, then call resume_dub. Or call resume_dub with another translator."),
    ("The voice engine stopped responding. Press Resume.",
     "The voice engine stopped responding. Call resume_dub."),
]


@pytest.mark.parametrize("said, wanted", _STOPPED_SAYS)
def test_outside_a_stopped_jobs_error_names_the_tools_and_inside_it_is_unchanged(monkeypatch, said, wanted):
    for outside, want in ((True, wanted), (False, said)):
        _App(monkeypatch, outside=outside, gets={"/api/dub/jobs/j1": _Response(200, {"status": "error", "error": said})})
        assert mcp_server.get_job_status("j1")["error"] == want


def test_the_stopped_jobs_sentences_are_the_ones_the_pipeline_writes():
    from app import pipeline
    from app.engines.base import VoiceEngineDown
    from app.translate import ChatGptLimitError, ChatGptNotSignedInError
    for error, (said, _) in zip((ChatGptNotSignedInError, ChatGptLimitError, VoiceEngineDown), _STOPPED_SAYS):
        assert pipeline._NOTICE_ERRORS[error][1]()[0] == said


def test_outside_a_confirm_for_a_workspace_nobody_put_to_the_user_is_refused_and_saves_nothing(monkeypatch):
    app, hand = _workspaces(monkeypatch)
    with pytest.raises(mcp_server.Refusal, match=r"Put workspace 11 to the user first: call set_perso_workspace\(11\) without confirm"):
        mcp_server.set_perso_workspace(11, confirm=True)
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    with pytest.raises(mcp_server.Refusal):
        mcp_server.set_perso_workspace(11, confirm=True)
    assert app.posted == []


def test_outside_a_confirm_for_another_workspace_than_the_one_asked_about_is_refused(monkeypatch):
    app, hand = _workspaces(monkeypatch)
    mcp_server.set_perso_workspace(11)
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    with pytest.raises(mcp_server.Refusal, match="Put workspace 12 to the user first"):
        mcp_server.set_perso_workspace(12, confirm=True)
    assert app.posted == []
    mcp_server.set_perso_workspace(11, confirm=True)         # the one asked about still goes through
    assert app.posted == [("/api/settings", {"perso_space_seq": "11"})]


def test_outside_a_workspace_question_older_than_the_ledgers_ask_lifetime_is_asked_again(monkeypatch):
    from app.api import outside
    assert mcp_server.OUTSIDE_ASK_TTL == outside.ASK_TTL    # the one lifetime, not a second number
    app, hand = _workspaces(monkeypatch)
    mcp_server.set_perso_workspace(11)
    hand.now += mcp_server.OUTSIDE_ASK_TTL + 1
    with pytest.raises(mcp_server.Refusal, match="Put workspace 11 to the user first"):
        mcp_server.set_perso_workspace(11, confirm=True)
    assert app.posted == [] and ("set_perso_workspace", "11") not in mcp_server._outside_put
    mcp_server.set_perso_workspace(11)                      # asked again: a yes after that goes through
    hand.now += mcp_server.OUTSIDE_ASK_TTL - 1
    mcp_server.set_perso_workspace(11, confirm=True)
    assert len(app.posted) == 1


def test_outside_a_workspace_saved_is_asked_again_before_it_is_saved_again(monkeypatch):
    app, hand = _workspaces(monkeypatch)
    mcp_server.set_perso_workspace(11)
    hand.now += mcp_server.OUTSIDE_FREE_GAP
    mcp_server.set_perso_workspace(11, confirm=True)
    with pytest.raises(mcp_server.Refusal, match="Put workspace 11 to the user first"):
        mcp_server.set_perso_workspace(11, confirm=True)
    assert len(app.posted) == 1


def test_a_workspace_with_no_credit_count_is_asked_about_as_credits_unknown(monkeypatch):
    _workspaces(monkeypatch)
    message = mcp_server.set_perso_workspace(12)["message"]
    assert "credits unknown" in message and "None" not in message


def test_outside_the_only_workspace_of_a_key_is_the_chosen_one_though_none_is_saved(monkeypatch):
    _workspaces(monkeypatch, spaces=_SPACES[:1])
    assert [w["chosen"] for w in mcp_server.list_perso_workspaces()] == [True]
    _workspaces(monkeypatch, chosen="99", spaces=_SPACES[:1])      # a saved number that is not in the list is not
    assert [w["chosen"] for w in mcp_server.list_perso_workspaces()] == [False]


def test_the_job_status_and_resume_docstrings_send_a_stopped_job_to_resume_dub_not_to_the_window():
    # A stopped job's error, notices and logs say "press Resume": variable sentences, so said once where Claude reads it.
    status = " ".join(mcp_server.get_job_status.__doc__.split())
    assert "resume_dub" in status and "Resume" in status and "another translator" in status
    resume = " ".join(mcp_server.resume_dub.__doc__.split())
    assert 'chatgpt", "hunyuan" or "gemma"' in resume and "gemini" in resume and "refused" in resume


# --- a pack (a program only the desktop app installs) asked for from the chat ---

_PACK_ROW = {"id": "engine", "role": "pack", "name": "Python + PyTorch", "bytes": 2_000_000_000, "state": "not_downloaded"}
_MODEL_ROW = {"id": "m1", "role": "tts", "name": "Model One", "bytes": 2_000_000_000, "state": "not_downloaded"}


def _packs_app(monkeypatch, row=_PACK_ROW, ledger=None, outside=True, answer=None, voice="running", translation="running"):
    """The app as download_model sees it for a pack: the catalog, the ledger's word on the pack, the engines."""
    return _App(monkeypatch, outside=outside, post_answer=answer or _Response(200, {"id": "x", "chat": True, "state": "approved"}), gets={
        "/api/models": _Response(200, {"models": [row, _MODEL_ROW]}),
        "/api/outside/packs/%s" % row["id"]: ledger or _Response(200, {"state": "none", "reason": ""}),
        "/api/engines": _Response(200, {"local_engines": {"voice": {"state": voice}, "translation": {"state": translation}}})})


@pytest.mark.parametrize("chat", [True, False])
def test_outside_a_pack_is_put_to_the_user_with_the_same_question_as_a_model(monkeypatch, chat):
    app = _packs_app(monkeypatch, answer=_Response(200, {"id": "x", "chat": chat}))
    pack = mcp_server.download_model("engine")
    model = mcp_server.download_model("m1")
    assert [b for p, b in app.posted if p == "/api/outside/asks"] == [
        {"tool": "download_model", "plan": "engine", "name": "Python + PyTorch", "gb": 2.0},
        {"tool": "download_model", "plan": "m1", "name": "Model One", "gb": 2.0}]
    assert pack == {**model, "model": "Python + PyTorch", "id": "engine",
                    "message": model["message"].replace("Model One", "Python + PyTorch")}
    assert not [p for p, _ in app.posted if p.startswith("/api/outside/packs")], "nothing is handed over before the yes"
    assert ("needs_confirmation" in pack) is chat


def test_outside_a_confirmed_pack_goes_to_the_ledger_and_never_to_the_models_route(monkeypatch):
    app = _packs_app(monkeypatch)
    out = mcp_server.download_model("engine", confirm=True)
    assert app.posted == [("/api/outside/asks/take", {"tool": "download_model", "plan": "engine"}),
                          ("/api/outside/packs", {"id": "engine"})]
    assert out["started"] is True and out["state"] == "downloading"
    assert "has started" in out["message"] and "2.0 GB" in out["message"] and "get_setup" in out["message"]


@pytest.mark.parametrize("state", ["early", "none", "declined"])
def test_outside_a_pack_confirmed_without_the_yes_is_handed_to_nobody(monkeypatch, state):
    app = _packs_app(monkeypatch, answer=_Response(200, {"state": state}))
    with pytest.raises(mcp_server.Refusal):
        mcp_server.download_model("engine", confirm=True)
    assert [p for p, _ in app.posted] == ["/api/outside/asks/take"]


@pytest.mark.parametrize("ledger, row_state", [("waiting", "not_downloaded"), ("installing", "downloading")])
def test_outside_a_pack_already_installing_says_so_and_asks_nothing(monkeypatch, ledger, row_state):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": row_state}, ledger=_Response(200, {"state": ledger, "reason": ""}))
    for confirm in (False, True):
        out = mcp_server.download_model("engine", confirm=confirm)
        assert out["state"] == "downloading" and "is on its way" in out["message"]
    assert app.posted == []


def test_outside_a_pack_that_failed_says_why_once_and_is_asked_about_again_after(monkeypatch):
    app = _packs_app(monkeypatch, ledger=[_Response(200, {"state": "failed", "reason": "Python + PyTorch: Not enough space."}),
                                          _Response(200, {"state": "none", "reason": ""})])
    out = mcp_server.download_model("engine")
    assert out["state"] == "failed" and "did not finish: Python + PyTorch: Not enough space. Tell the user;" in out["message"]
    assert app.posted == []
    assert mcp_server.download_model("engine")["needs_confirmation"] is True
    assert [p for p, _ in app.posted] == ["/api/outside/asks"]


def test_inside_the_app_a_pack_is_offered_exactly_as_before(monkeypatch):
    app = _packs_app(monkeypatch, outside=False)
    assert mcp_server.download_model("engine") == mcp_server.download_model("engine", confirm=True) == {
        "model": "Python + PyTorch", "id": "engine", "gb": 2.0, "state": "not_downloaded", "button_shown": True,
        "message": 'A "Download" button for Python + PyTorch (2.0 GB) is now in the chat. Nothing is '
                   "downloading yet: it starts only when the user presses it."}
    assert set(app.asked) == {"/api/models"} and app.posted == []
    ready = _packs_app(monkeypatch, row={**_PACK_ROW, "state": "ready"}, outside=False, voice="stopped")
    assert mcp_server.download_model("engine")["state"] == "ready"
    assert ready.asked == ["/api/models"] and ready.posted == [], "inside, a stopped engine is not read about or posted"


@pytest.mark.parametrize("pack, which", [("engine", "voice"), ("ollama-runtime", "translation")])
@pytest.mark.parametrize("state", ["stopped", "failed"])
def test_outside_a_pack_on_disk_whose_process_is_not_up_is_started_with_no_question(monkeypatch, pack, which, state):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "id": pack, "state": "ready"}, **{which: state})
    out = mcp_server.download_model(pack)
    assert app.posted == [("/api/outside/packs", {"id": pack})]
    assert out["state"] == "starting" and "starting again now" in out["message"]
    assert "nothing is downloaded" not in out["message"] and "no new download in the usual case" in out["message"]


@pytest.mark.parametrize("state", ["running", "starting", "not_installed"])
def test_outside_a_ready_engine_that_is_up_or_on_its_way_is_already_there(monkeypatch, state):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": "ready"}, voice=state)
    assert mcp_server.download_model("engine")["state"] == "ready"
    assert app.posted == []


def test_outside_a_ready_pack_with_no_process_of_its_own_is_already_there(monkeypatch):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "id": "subtitle-eraser", "name": "Subtitle eraser", "state": "ready"})
    assert mcp_server.download_model("subtitle-eraser")["state"] == "ready"
    assert "/api/engines" not in app.asked and app.posted == []


def test_the_pack_ids_the_tools_name_are_pack_rows_of_the_catalog_and_the_docstring_names_them():
    from app import models
    for pid in ("engine", "ollama-runtime", "subtitle-eraser"):
        assert models.find(pid)["role"] == "pack"
        assert pid in " ".join(mcp_server.download_model.__doc__.split())


_MISSING = {"missing": [{"id": "engine", "kind": "pack", "name": "Python + PyTorch", "bytes": 2_000_000_000},
                        {"id": "gemma", "kind": "model", "name": "Gemma 3", "bytes": 7_600_000_000}],
            "total_bytes": 9_600_000_000, "free_bytes": 10**11}


def test_outside_a_dub_refused_for_a_missing_pack_and_model_names_both_ids_and_download_model(monkeypatch):
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    said = mcp_server._dub_refusal_text(_MISSING)
    assert '"engine"' in said and "2.0 GB" in said and '"gemma"' in said and "7.6 GB" in said
    assert said.endswith("Call download_model for each (the user says yes once per download), then start again.")
    assert "Settings" not in said and "hunyuan" not in said and "{" not in said
    monkeypatch.setattr(mcp_server, "OUTSIDE", False)
    assert "Settings > Models" in mcp_server._dub_refusal_text(_MISSING)


def test_outside_the_eraser_refusal_names_its_pack_and_inside_the_screen(monkeypatch):
    for outside, said, never in ((True, 'Call download_model("subtitle-eraser").', "screen"),
                                 (False, "Erase subtitles screen", "download_model")):
        monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
        with pytest.raises(mcp_server.Refusal) as e:
            mcp_server._check_eraser(_Response(409, {"detail": {"reason": "pack_missing", "pack": "subtitle-eraser"}}))
        assert said in str(e.value) and never not in str(e.value)


@pytest.mark.parametrize("code", mcp_server.i18n.LANGUAGES)
def test_outside_the_ollama_refusal_names_its_pack_in_every_app_language(monkeypatch, code):
    from app import models
    monkeypatch.setattr(models._runtime, "url", lambda name: "")
    monkeypatch.setattr(mcp_server.i18n, "current_language", lambda: code)   # the route says it in the app's language
    with pytest.raises(ValueError) as e:
        models.request_download(models.find("gemma"))
    route = str(e.value)
    monkeypatch.setattr(mcp_server, "OUTSIDE", True)
    assert str(mcp_server.Refusal(route)) == ("Local translation models (Hunyuan, Gemma 3) need a program called "
                                              'Ollama to run. Call download_model("ollama-runtime") first.')
    monkeypatch.setattr(mcp_server, "OUTSIDE", False)
    assert str(mcp_server.Refusal(route)) == route


def test_outside_every_voice_engine_not_running_sentence_names_download_model(monkeypatch):
    from app import engines_status
    for words in (engines_status._engine_words("voice", "stopped"), engines_status._engine_words("voice", "failed"),
                  engines_status._engine_words("voice", "failed", "memory")):
        monkeypatch.setattr(mcp_server, "OUTSIDE", True)
        said = str(mcp_server.Refusal(words))
        assert 'download_model("engine") to start it again' in said, words
        assert "Quit and reopen" not in said and "press" not in said and "High quality" not in said
        monkeypatch.setattr(mcp_server, "OUTSIDE", False)
        assert str(mcp_server.Refusal(words)) == words


@pytest.mark.parametrize("reason, said", [("unavailable", "did not finish: unavailable. Tell"),
                                          ("", "did not finish: no reason was given. Tell")])
def test_outside_a_failed_reason_is_said_as_a_sentence(monkeypatch, reason, said):
    _packs_app(monkeypatch, ledger=_Response(200, {"state": "failed", "reason": reason}))
    assert said in mcp_server.download_model("engine")["message"]


# --- fix round 1: the catalog's row is the truth the ledger cannot outlive ---

@pytest.mark.parametrize("ledger", ["waiting", "installing", "failed"])
def test_outside_a_ready_pack_is_ready_whatever_the_ledger_says(monkeypatch, ledger):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": "ready"},
                     ledger=_Response(200, {"state": ledger, "reason": "old"}))
    out = mcp_server.download_model("engine")
    assert out["state"] == "ready" and app.posted == []


_LOST = [_Response(200, {"state": "installing"}), _Response(200, {"ok": True}), _Response(200, {"state": "waiting"})]
_HANDED_AGAIN = [("/api/outside/packs", {"id": "engine"}), ("/api/outside/packs/engine/result", {"state": "failed"}),
                 ("/api/outside/packs", {"id": "engine"})]


def test_outside_an_install_the_page_lost_is_said_as_the_row_says_and_given_again_on_the_yes(monkeypatch):
    # A reload of the page (a language change) or a lost post: the ledger still says installing, the row has moved on.
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": "paused"}, ledger=_Response(200, {"state": "installing", "reason": ""}))
    out = mcp_server.download_model("engine")
    assert out.get("needs_confirmation") is True, "asked about again, not 'on its way'"
    assert [p for p, _ in app.posted] == ["/api/outside/asks"]
    app.posted.clear()
    app.answer = [_Response(200, {"state": "approved"})] + list(_LOST)
    assert "has started" in mcp_server.download_model("engine", confirm=True)["message"]
    assert app.posted == [("/api/outside/asks/take", {"tool": "download_model", "plan": "engine"})] + _HANDED_AGAIN


def test_outside_an_engine_whose_restart_the_page_lost_is_started_again(monkeypatch):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": "ready"}, voice="stopped",
                     ledger=_Response(200, {"state": "installing", "reason": ""}))
    app.answer = list(_LOST)
    assert mcp_server.download_model("engine")["state"] == "starting"
    assert app.posted == _HANDED_AGAIN


def test_outside_an_install_under_way_is_said_as_under_way(monkeypatch):
    for row_state, ledger in (("downloading", "installing"), ("not_downloaded", "waiting"), ("downloading", "waiting")):
        app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": row_state}, ledger=_Response(200, {"state": ledger, "reason": ""}))
        out = mcp_server.download_model("engine")
        assert out["state"] == "downloading" and "is on its way" in out["message"], (row_state, ledger)
        assert app.posted == []


def test_outside_an_engine_already_handed_over_to_start_is_not_handed_over_again(monkeypatch):
    app = _packs_app(monkeypatch, row={**_PACK_ROW, "state": "ready"}, voice="stopped",
                     ledger=_Response(200, {"state": "waiting", "reason": ""}))
    assert "is on its way" in mcp_server.download_model("engine")["message"]
    assert app.posted == []


# --- fix round 2: a live install the page claimed after a press in the window is never ended ---

def _claimed_while_waiting(monkeypatch, row_now, row=_PACK_ROW, voice="running"):
    """The ledger answers installing to the hand-over; the catalog, read again at that moment, says row_now."""
    app = _packs_app(monkeypatch, row=row, voice=voice)
    app.gets["/api/models"] = [_Response(200, {"models": [row, _MODEL_ROW]}),
                               _Response(200, {"models": [{**row, "state": row_now}, _MODEL_ROW]})]
    app.answer = [_Response(200, {"state": "approved"}), _Response(200, {"state": "installing"}),
                  _Response(200, {"ok": True}), _Response(200, {"state": "waiting"})]
    return app


_TAKE = ("/api/outside/asks/take", {"tool": "download_model", "plan": "engine"})


def test_outside_a_pack_the_page_already_claimed_and_the_shell_is_installing_is_not_ended(monkeypatch):
    app = _claimed_while_waiting(monkeypatch, "downloading")
    out = mcp_server.download_model("engine", confirm=True)
    assert app.posted == [_TAKE, ("/api/outside/packs", {"id": "engine"})], "no failed result, no second hand-over"
    assert out["started"] is True and "has started" in out["message"]


def test_outside_a_pack_the_page_already_installed_is_ready_and_nothing_is_ended(monkeypatch):
    app = _claimed_while_waiting(monkeypatch, "ready")
    out = mcp_server.download_model("engine", confirm=True)
    assert app.posted == [_TAKE, ("/api/outside/packs", {"id": "engine"})]
    assert out["state"] == "ready" and "started" not in out


def test_outside_an_install_the_ledger_holds_but_the_catalog_does_not_show_is_ended_and_given_once_more(monkeypatch):
    app = _claimed_while_waiting(monkeypatch, "not_downloaded")
    assert "has started" in mcp_server.download_model("engine", confirm=True)["message"]
    assert app.posted == [_TAKE] + _HANDED_AGAIN


def test_outside_an_engine_restart_the_page_already_claimed_is_not_ended(monkeypatch):
    # The shell stamps a live restart, so the catalog reads downloading while it runs.
    app = _claimed_while_waiting(monkeypatch, "downloading", row={**_PACK_ROW, "state": "ready"}, voice="stopped")
    app.answer = app.answer[1:]   # no take: a restart is not asked about
    assert mcp_server.download_model("engine")["state"] == "starting"
    assert app.posted == [("/api/outside/packs", {"id": "engine"})]


# --- which Claude is calling, and every tool call noted to the app ---------------------

@pytest.mark.parametrize("name, word", [
    ("claude-code", "claude_code"), ("Claude-Code", "claude_code"), ("claude code", "claude_code"),
    ("claude-ai", "claude_desktop"), ("Claude", "claude_desktop"), ("claude-desktop", "claude_desktop"),
    ("Claude Desktop", "claude_desktop"),
    ("local-agent-mode-persodub", "claude_desktop"), ("Local-Agent-Mode-other-name", "claude_desktop"),
    ("local-agent-mode", "claude_desktop"),
    ("local-agent", "other"), ("agent-mode-local", "other"),
    ("cursor", "other"), ("claude-something-else", "other"), ("", "other"), (None, "other"),
    (5, "other"), (["claude-code"], "other")])
def test_the_callers_announced_name_becomes_one_of_three_words(name, word, monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_ENTRYPOINT", raising=False)
    assert mcp_server.client_word(name) == word


@pytest.mark.parametrize("entry, name, word", [
    ("claude-desktop", "claude-code", "claude_desktop_code"),
    ("claude-desktop", "local-agent-mode-persodub", "claude_desktop_code"),
    ("cli", "claude-code", "claude_code"),
    (None, "local-agent-mode-persodub", "claude_desktop")])
def test_the_desktop_apps_code_tab_is_told_by_the_entry_point_its_claude_code_copy_sets(entry, name, word, monkeypatch):
    if entry is None:
        monkeypatch.delenv("CLAUDE_CODE_ENTRYPOINT", raising=False)
    else:
        monkeypatch.setenv("CLAUDE_CODE_ENTRYPOINT", entry)
    assert mcp_server.client_word(name) == word


def _two_calls_by(name, monkeypatch, tmp_path, outside=True):
    """Two tool calls in one session by a client that announced `name`."""
    import asyncio

    from mcp import Client
    from mcp.types import Implementation
    _changes_without_asking(monkeypatch, tmp_path, outside)
    monkeypatch.setattr(mcp_server, "_client_said", False)

    async def go():
        async with Client(mcp_server.mcp, client_info=Implementation(name=name, version="1")) as c:
            await c.call_tool("get_script", {"job_id": "j"})
            await c.call_tool("get_script", {"job_id": "j"})
    asyncio.run(go())


def _unknown_name_records(caplog):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith("client name not known")]


def test_an_unknown_client_name_is_said_once_cut_and_cleaned_on_the_log_never_on_standard_output(
        monkeypatch, tmp_path, caplog, capsys):
    caplog.set_level("INFO")
    _two_calls_by("Cursor\n\u00e9" + "x" * 50, monkeypatch, tmp_path)
    assert _unknown_name_records(caplog) == ["client name not known: Cursor??" + "x" * 32]
    assert capsys.readouterr().out == ""


def test_an_empty_client_name_is_said_as_none(monkeypatch, tmp_path, caplog):
    caplog.set_level("INFO")
    _two_calls_by("", monkeypatch, tmp_path)
    assert _unknown_name_records(caplog) == ["client name not known: (none)"]


def _name_records(caplog):
    """(level, message) of every record this feature leaves."""
    return [(r.levelname, r.getMessage()) for r in caplog.records
            if r.getMessage().startswith(("client name:", "client name not known"))]


@pytest.mark.parametrize("name, outside, records", [
    ("Cursor", True, [("INFO", "client name: Cursor"), ("WARNING", "client name not known: Cursor")]),
    ("claude-code", True, [("INFO", "client name: claude-code")]),
    ("local-agent-mode-persodub", True, [("INFO", "client name: local-agent-mode-persodub")]),
    ("", True, [("INFO", "client name: (none)"), ("WARNING", "client name not known: (none)")]),
    ("Cursor", False, [])])
def test_a_client_name_is_said_once_outside_and_a_name_not_known_is_warned_once(
        name, outside, records, monkeypatch, tmp_path, caplog, capsys):
    caplog.set_level("INFO")
    _two_calls_by(name, monkeypatch, tmp_path, outside)
    assert _name_records(caplog) == records
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize("outside, headers", [
    (True, {"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_code"}), (False, None)])
def test_a_request_a_tool_makes_says_which_claude_called_only_outside(monkeypatch, outside, headers):
    seen = {}
    monkeypatch.setattr(mcp_server, "OUTSIDE", outside)
    monkeypatch.setattr(mcp_server, "_client", "claude_code")
    monkeypatch.setattr(mcp_server.runtime, "url", lambda name: APP_URL)
    monkeypatch.setattr(mcp_server.httpx, "get", lambda url, **kw: seen.update(kw) or _Response())
    mcp_server._api_get("/api/setup")
    assert seen.get("headers") == headers


def _called_by(name, tool, args, monkeypatch, tmp_path, job=None, **kw):
    """The tool called through the tool server, by a client that announced `name` at its handshake."""
    import asyncio

    from mcp import Client
    from mcp.types import Implementation
    posted = _changes_without_asking(monkeypatch, tmp_path, True, **kw)
    monkeypatch.setattr(mcp_server, "_client", "other")
    if job:
        monkeypatch.setattr(mcp_server, "_job", job)

    async def go():
        async with Client(mcp_server.mcp, client_info=Implementation(name=name, version="1")) as c:
            return await c.call_tool(tool, args)
    return posted, asyncio.run(go())


def _notes(posted):
    return [(p[1], p[2]) for p in posted if p[0] == APP_URL + "/api/outside/used"]


def test_a_tool_that_returns_is_noted_once_with_the_callers_word(monkeypatch, tmp_path):
    posted, result = _called_by("claude-ai", "get_script", {"job_id": "j"}, monkeypatch, tmp_path)
    assert not result.is_error
    assert _notes(posted) == [({"tool": "get_script", "client": "claude_desktop", "ok": True},
                               {"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop"})]


def test_a_tool_that_refuses_is_noted_as_failed_and_the_refusal_reaches_the_caller_unchanged(monkeypatch, tmp_path):
    def no(job_id):
        raise mcp_server.Refusal("no such job: %s" % job_id)
    posted, result = _called_by("claude-code", "get_script", {"job_id": "j"}, monkeypatch, tmp_path, job=no)
    assert result.is_error and result.content[0].text.endswith("no such job: j")
    assert [n[0] for n in _notes(posted)] == [{"tool": "get_script", "client": "claude_code", "ok": False}]


def test_a_tool_cancelled_mid_call_is_noted_as_failed_and_the_cancellation_goes_on(monkeypatch, tmp_path):
    import anyio
    posted = _changes_without_asking(monkeypatch, tmp_path, True)
    monkeypatch.setattr(mcp_server, "_client", "claude_code")
    seen = []

    async def waiting(self, name, arguments, context=None):
        await anyio.sleep_forever()

    monkeypatch.setattr(mcp_server.MCPServer, "call_tool", waiting)

    async def call():
        try:
            await mcp_server.mcp.call_tool("get_script", {"job_id": "j"})
        except anyio.get_cancelled_exc_class():
            seen.append("cancelled")   # the cancellation reached the caller
            raise

    async def go():   # Esc in Claude cancels the call's whole scope, as here: the note must still get out
        async with anyio.create_task_group() as tg:
            tg.start_soon(call)
            await anyio.sleep(0.05)
            tg.cancel_scope.cancel()

    anyio.run(go)
    assert seen == ["cancelled"]
    assert [n[0] for n in _notes(posted)] == [{"tool": "get_script", "client": "claude_code", "ok": False}]


def _note_of(monkeypatch, tmp_path, tool, args):
    """The one note a call to `tool` sends, the tool itself stubbed out: only what the note holds is under test."""
    import asyncio
    posted = _changes_without_asking(monkeypatch, tmp_path, True)
    monkeypatch.setattr(mcp_server, "_client", "claude_code")

    async def done(self, name, arguments, context=None):
        return "done"
    monkeypatch.setattr(mcp_server.MCPServer, "call_tool", done)
    asyncio.run(mcp_server.mcp.call_tool(tool, args))
    (note, _), = _notes(posted)
    return note


def _plain(tool, ok=True):
    return {"tool": tool, "client": "claude_code", "ok": ok}


@pytest.mark.parametrize("args, what", [
    ({"model_id": "qwen3-tts"}, "qwen3-tts"), ({"model_id": "gemma", "confirm": True}, "gemma"), ({"model_id": "Gemma"}, None),
    ({"model_id": "whisper", "cancel": True}, "whisper.cancel"), ({"model_id": "whisper", "cancel": False}, "whisper"),
    ({"model_id": "my video.mp4"}, None), ({"model_id": "/tmp/x"}, None), ({"model_id": "movie.mp4"}, None),
    ({"model_id": "no-such-model"}, None), ({"model_id": 5}, None), ({}, None)])
def test_a_download_notes_the_model_only_when_it_is_one_of_the_catalogs(monkeypatch, tmp_path, args, what):
    assert _note_of(monkeypatch, tmp_path, "download_model", args) == {**_plain("download_model"), **({"what": what} if what else {})}


@pytest.mark.parametrize("args, what", [
    ({"stage": "dub_mode", "choice": "perso"}, "dub_mode.perso"), ({"stage": "translator", "choice": " Gemma "}, "translator.gemma"),
    ({"stage": "voice", "choice": "moss", "confirm": True}, "voice.moss"),
    ({"stage": "nonsense", "choice": "perso"}, None), ({"stage": "dub_mode", "choice": "my.mp4"}, None),
    ({"stage": "dub_mode"}, None)])
def test_a_default_change_notes_the_stage_and_choice_only_when_both_are_the_apps_own(monkeypatch, tmp_path, args, what):
    assert _note_of(monkeypatch, tmp_path, "set_default", args) == {**_plain("set_default"), **({"what": what} if what else {})}


@pytest.mark.parametrize("tool, args, what", [
    ("queue_dub", {"video_path": "/Users/x/My Wedding.mp4", "target_language": "ko", "dub_mode": "local"}, "local"),
    ("queue_dub", {"video_path": "a.mp4", "target_language": "ko", "dub_mode": "perso"}, "perso"),
    ("queue_dub", {"video_path": "a.mp4", "target_language": "ko", "dub_mode": "free"}, None),
    ("queue_dub", {"video_path": "a.mp4", "target_language": "ko"}, None),
    ("remake_voices", {"job_id": "j1", "every_line": True}, "all"), ("remake_voices", {"job_id": "j1", "every_line": False}, "stale"),
    ("remake_voices", {"job_id": "j1"}, "stale"),
    ("extract_subtitles", {"video_path": "a.mp4", "engine": "perso"}, "perso"), ("extract_subtitles", {"video_path": "a.mp4", "engine": "x y"}, None),
    ("extract_subtitles", {"video_path": "a.mp4"}, None),
    ("retranslate_lines", {"job_id": "j1", "translator": "hunyuan"}, "hunyuan"), ("retranslate_lines", {"job_id": "j1", "translator": "my words"}, None),
    ("retranslate_lines", {"job_id": "j1", "translator": ""}, None),
    ("resume_dub", {"job_id": "j1", "translator": "gemma"}, "gemma"), ("resume_dub", {"job_id": "j1", "translator": "Hello there"}, None),
    ("burn_subtitles", {"video_path": "a.mp4", "preset": "bold-punch"}, "bold-punch"), ("burn_subtitles", {"video_path": "a.mp4", "preset": "../x"}, None),
    ("burn_subtitles", {"video_path": "a.mp4"}, None)])
def test_a_call_notes_the_fixed_choice_it_named_and_never_a_path_or_a_name(monkeypatch, tmp_path, tool, args, what):
    note = _note_of(monkeypatch, tmp_path, tool, args)
    assert note == {**_plain(tool), **({"what": what} if what else {})}
    assert not any(x in str(note) for x in ("a.mp4", "Wedding", "j1", "/"))


@pytest.mark.parametrize("tool, args", [
    ("get_script", {"job_id": "j"}), ("edit_script_line", {"job_id": "j", "line": 1, "text": "Hello"})])
def test_a_tool_that_names_no_fixed_choice_has_no_what(monkeypatch, tmp_path, tool, args):
    assert _note_of(monkeypatch, tmp_path, tool, args) == _plain(tool)


@pytest.mark.parametrize("fail, url", [(httpx.ReadTimeout("slow"), APP_URL), (httpx.ConnectError("closed"), APP_URL),
                                       (RuntimeError("odd"), APP_URL), (None, "")])
def test_a_note_that_cannot_be_sent_changes_nothing_and_opens_no_app(monkeypatch, tmp_path, fail, url):
    _, answer = _called_by("claude-code", "get_script", {"job_id": "j"}, monkeypatch, tmp_path)
    posted, result = _called_by("claude-code", "get_script", {"job_id": "j"}, monkeypatch, tmp_path, fail=fail, url=url)
    assert not result.is_error and result.content == answer.content   # _open_app is the fixture's tripwire
    assert (posted == []) is (url == "")


def test_inside_the_app_a_tool_called_through_the_server_sends_no_note(monkeypatch, tmp_path):
    import asyncio

    from mcp import Client
    posted = _changes_without_asking(monkeypatch, tmp_path, False)

    async def go():
        async with Client(mcp_server.mcp) as c:
            return await c.call_tool("get_script", {"job_id": "j"})
    assert not asyncio.run(go()).is_error
    assert posted == []


# --- a paid question with no estimate of its own still names the balance (checklist J64) ---
# Asked to change a speaker or make Perso the default, Claude could say only "it may spend credits":
# the tool's answer named no balance, and no figure where the app knows one.

def _paying(monkeypatch, edit=None, spaces=None, outside=True):
    """A Perso dub billed to workspace 7 while Settings names workspace 3, and the ledger taking the yes in the chat."""
    return _App(monkeypatch, outside=outside, post_answer=_Response(200, {"id": "x", "chat": True}), gets={
        "/api/dub/jobs/job7": _Response(200, {"id": "job7", "dub_mode": "perso", "project": "My film", "perso_space_seq": 7}),
        "/api/dub/jobs/job7/perso/edit": _Response(200, {"available": True, "retranslate_available": True, **(edit or {})}),
        "/api/perso/spaces": spaces or _Response(200, {"spaces": [
            {"seq": 3, "name": "Mine", "credits": 50.5}, {"seq": 7, "name": "Team", "credits": 1234.5}]}),
        "/api/settings": _Response(200, {"perso_space_seq": "3"})})


@pytest.mark.guard
def test_changing_a_speaker_says_the_price_is_not_known_and_names_the_balance_of_the_dubs_own_workspace(monkeypatch):
    app = _paying(monkeypatch)
    out = mcp_server.change_speaker("job7", 3)
    assert out["message"] == ("Changing this line's speaker runs on Perso's side and may spend Perso credits: "
                              "how many is not known beforehand (balance: 1234.5). Proceed?" + mcp_server.OUTSIDE_CHAT_NOTE)
    assert [p for p, _ in app.posted] == ["/api/outside/asks"]   # asked, nothing changed


@pytest.mark.guard
@pytest.mark.parametrize("stage, costs", [
    ("stt", "0.05 credits a second of video (1 per 20 s)"),
    ("separation", "0.05 credits a second of video (1 per 20 s)"),
    ("dub_mode", "its voice model's credits a second of video (get_setup's perso_rates)"),
])
def test_making_perso_a_default_names_what_each_dubbing_spends_and_the_balance_of_the_saved_workspace(monkeypatch, stage, costs):
    _paying(monkeypatch)
    out = mcp_server.set_default(stage, "perso")
    assert out["message"] == (
        "This makes perso the default %s for every dubbing from now on, and each of them will spend Perso credits: "
        "%s (balance: 50.5). To do it for one dubbing only, queue that one with the engine named instead. "
        "Change the default?" % (stage, costs) + mcp_server.OUTSIDE_CHAT_NOTE)


@pytest.mark.guard
def test_making_gemini_the_default_names_no_perso_balance_and_asks_perso_nothing(monkeypatch):
    app = _paying(monkeypatch)
    out = mcp_server.set_default("translator", "gemini")
    assert "will spend Gemini API quota. To do it" in out["message"] and "balance" not in out["message"]
    assert "/api/perso/spaces" not in app.asked


@pytest.mark.guard
@pytest.mark.parametrize("edit, costs", [
    ({"proofread_price": 2.4}, "will spend about 2.4 credits, the price Perso names now"),
    ({"proofread_price": 0}, "is free now, by the price Perso names"),
    ({"proofread_price": None}, "may spend Perso credits, up to what the dubbing itself cost"),
    ({"proofread_price": 0, "nightingale": True}, "is free now, by the price Perso names (the first time on this dubbing is free)"),
])
def test_all_at_once_names_persos_own_price_when_it_has_one_and_the_balance(monkeypatch, edit, costs):
    _paying(monkeypatch, edit=edit)
    out = mcp_server.proofread_dub("job7")
    assert out["message"] == ("All at once sends the whole dubbing through Perso again and %s (balance: 1234.5). "
                              "Every voice here is made again by Perso. Proceed?" % costs + mcp_server.OUTSIDE_CHAT_NOTE)


@pytest.mark.guard
@pytest.mark.parametrize("spaces", [_Response(502, {"detail": "Could not load the Perso workspace list."}),
                                    _Response(200, {"spaces": [{"seq": 7, "name": "Team", "credits": None}]})])
def test_a_balance_perso_does_not_give_is_left_out_and_the_question_is_still_put(monkeypatch, spaces):
    _paying(monkeypatch, spaces=spaces)
    out = mcp_server.change_speaker("job7", 3)
    assert out["needs_confirmation"] is True and "not known beforehand. Proceed?" in out["message"]
