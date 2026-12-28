"""Voice maker (app/api/voice.py, app/voice_maker.py): a script into speech.

What these pin: a script becomes one line a sentence, each line is made once
in the chosen voice, a changed line or a changed voice makes only what it
must, the whole is every line with a short quiet between, and what is refused
is refused before a job exists. The engine is faked at voice_maker.speak.
"""
import io
import json
import os
import subprocess
import time
import wave

import pytest
from fastapi.testclient import TestClient

from app import perso_tts, voice_maker
from app.api import _launch as launch_api
from app.api import voice as voice_api
from app.main import app
from tests.marks import needs_ffmpeg

REAL_SPEAK = voice_maker.speak   # the fixture below puts a fake in its place

client = TestClient(app, base_url="http://127.0.0.1")
RATE = 24000
SPLIT = []   # the engine each separation was asked for (the fixture below fakes it)


def _wav(seconds):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"\0\0" * int(RATE * seconds))
    return buf.getvalue()


@pytest.fixture(autouse=True)
def spoken(monkeypatch):
    """A stand-in engine: half a second a line. Returns what it was asked to say."""
    calls = []
    monkeypatch.setattr(launch_api, "missing_models", lambda *a, **kw: [])
    monkeypatch.setattr(voice_api, "_require_voice_engine_running", lambda: None)
    monkeypatch.setattr(voice_maker, "speak", lambda model, voice, lang, text, mood=None:
                        calls.append((model, voice, lang, text) + ((mood,) if mood else ())) or _wav(0.5))

    def split(video, work, engine, **kw):
        """A stand-in separation: three quiet seconds as the voice and as the background."""
        SPLIT.append(engine)
        for name in ("vocals.wav", "background.wav"):
            with open(os.path.join(work, name), "wb") as f:
                f.write(_wav(3))
        return os.path.join(work, "vocals.wav"), os.path.join(work, "background.wav"), None, "Demucs"

    SPLIT.clear()
    monkeypatch.setattr(voice_maker, "separate", split)
    return calls


def _start(text="One. Two! Three?", **more):
    return client.post("/api/voice", json={"text": text, "language": "en", **more})


def _wait(jid):
    for _ in range(300):
        job = client.get("/api/voice/%s" % jid).json()
        if job["status"] in ("done", "error", "cancelled"):
            return job
        time.sleep(0.02)
    return job


def test_a_script_is_its_sentences_a_line_each():
    split = voice_maker.split_sentences
    assert split("안녕하세요. 3.5 버전이에요!  다음 줄\n\n새 문단") == ["안녕하세요.", "3.5 버전이에요!", "다음 줄", "새 문단"]
    assert split("今日は晴れです。明日は雨！") == ["今日は晴れです。", "明日は雨！"]
    assert split("  \n ") == []
    assert split("잠깐만요. ... 😀\n그래요.") == ["잠깐만요.", "그래요."], "a line with no letter in it is not one: the model says a word of its own"
    assert split("Hello. " + "-" * 250 + " bye") == ["Hello.", "-" * 50 + " bye"], "nor is a piece cut from one too long"
    long = split("word, " * 100)
    assert all(len(line) <= voice_maker.LINE_CHARS for line in long) and " ".join(long) == ("word, " * 100).strip()


def test_every_line_is_made_once_and_joined_with_a_quiet_between(spoken):
    r = _start()
    assert r.status_code == 200
    job = _wait(r.json()["job_id"])
    assert job["status"] == "done" and job["kind"] == "voice"
    assert (job["voice_model"], job["voice_name"], job["language_code"]) == ("supertonic", "F1", "en")
    assert [(row["text"], row["made"], row["seconds"]) for row in job["lines"]] == [
        ("One.", True, 0.5), ("Two!", True, 0.5), ("Three?", True, 0.5)]
    assert spoken == [("supertonic", "F1", "en", t) for t in ("One.", "Two!", "Three?")]
    assert job["seconds"] == pytest.approx(3 * 0.5 + 2 * voice_maker.GAP_SECONDS, abs=0.01)
    assert client.get("/api/voice/%s/audio" % job["id"]).status_code == 200
    assert client.get("/api/voice/%s/lines/2/audio" % job["id"]).content == _wav(0.5)
    assert any(j["id"] == job["id"] and j["kind"] == "voice" for j in client.get("/api/dub/jobs").json()["jobs"])


def test_a_changed_line_is_the_only_one_made_again(spoken):
    jid = _wait(_start().json()["job_id"])["id"]
    del spoken[:]
    job = client.put("/api/voice/%s/lines/2" % jid, json={"text": "  Two   and a half. "}).json()
    assert [(row["made"], row["stale"]) for row in job["lines"]] == [(True, False), (False, True), (True, False)]
    assert job["seconds"] is None and client.get("/api/voice/%s/audio" % jid).status_code == 404
    job = client.post("/api/voice/%s/lines/2/make" % jid).json()
    assert spoken == [("supertonic", "F1", "en", "Two and a half.")]
    assert all(row["made"] for row in job["lines"]) and job["seconds"] is not None


def test_one_line_made_again_under_another_voice_is_said_in_it_and_the_rest_are_to_make(spoken):
    """A line's Make again sent no voice: under a model picked after the script was made the line came back
    in the old one within a second and still read "changed" (checklist K61, 2026-12-19)."""
    jid = _wait(_start().json()["job_id"])["id"]
    del spoken[:]
    job = client.post("/api/voice/%s/lines/1/make" % jid, json={"voice": "M2"}).json()
    assert spoken == [("supertonic", "M2", "en", "One.")]
    assert job["voice_name"] == "M2" and job["seconds"] is None
    assert [(row["made"], row["stale"]) for row in job["lines"]] == [(True, False), (False, True), (False, True)]
    assert client.post("/api/voice/%s/lines/2/make" % jid, json={"model": "supertonic", "language": "zh"}).status_code == 422
    assert client.get("/api/voice/%s" % jid).json()["voice_name"] == "M2"


def test_make_again_makes_nothing_twice_and_a_new_voice_makes_every_line(spoken):
    jid = _wait(_start().json()["job_id"])["id"]
    del spoken[:]
    assert client.post("/api/voice/%s/make" % jid, json={}).status_code == 200
    assert _wait(jid)["status"] == "done" and spoken == []
    assert client.post("/api/voice/%s/make" % jid, json={"voice": "M2"}).status_code == 200
    job = _wait(jid)
    assert job["voice_name"] == "M2" and [c[1] for c in spoken] == ["M2", "M2", "M2"]
    # Another model takes its own first voice, and the language has to be one it speaks.
    assert client.post("/api/voice/%s/make" % jid, json={"model": "custom"}).status_code == 200
    assert _wait(jid)["voice_name"] == "sohee"
    assert client.post("/api/voice/%s/make" % jid, json={"model": "supertonic", "language": "zh"}).status_code == 422


def test_what_cannot_be_made_is_refused_before_a_job_exists(spoken, monkeypatch):
    before = len(client.get("/api/dub/jobs").json()["jobs"])
    assert _start(text=" \n").status_code == 422
    assert _start(text="x" * (voice_maker.TEXT_CHARS + 1)).status_code == 422
    assert _start(model="nope").status_code == 422
    assert _start(voice="sohee").status_code == 422          # a Qwen voice, on Supertonic
    assert client.post("/api/voice", json={"text": "你好。", "language": "zh"}).status_code == 422
    monkeypatch.setattr(launch_api, "missing_models", lambda *a, **kw: [{"id": "supertonic-3", "kind": "model", "bytes": 5}])
    r = _start()
    assert r.status_code == 409 and r.json()["detail"]["purpose"] == "making a voice"
    assert r.json()["detail"]["missing"][0]["id"] == "supertonic-3"
    assert len(client.get("/api/dub/jobs").json()["jobs"]) == before and spoken == []


def test_only_a_voice_job_and_only_its_lines_answer(spoken):
    jid = _wait(_start().json()["job_id"])["id"]
    assert client.get("/api/voice/nope").status_code == 404
    assert client.put("/api/voice/%s/lines/9" % jid, json={"text": "x"}).status_code == 404
    assert client.post("/api/voice/%s/lines/0/make" % jid).status_code == 404
    assert client.get("/api/separate/%s" % jid).status_code == 404
    assert client.post("/api/dub/jobs/%s/again" % jid).status_code == 409


def test_a_voice_is_heard_before_it_is_chosen_and_the_models_say_what_they_have(spoken):
    r = client.post("/api/voice/preview", json={"text": "Hello there.", "language": "ko", "model": "custom", "voice": "ryan"})
    assert r.status_code == 200 and r.content == _wav(0.5) and spoken == [("custom", "ryan", "ko", "Hello there.")]
    models = {m["id"]: m for m in client.get("/api/voice/models").json()["models"]}
    assert models["supertonic"]["voices"][0] == "F1" and len(models["supertonic"]["voices"]) == 10
    assert {"code": "ko", "name": "Korean"} in models["supertonic"]["languages"]
    assert "zh" not in [x["code"] for x in models["supertonic"]["languages"]]
    assert models["custom"]["native"]["sohee"] == "ko" and models["custom"]["bytes"] > 4e9


def test_a_line_is_said_in_its_mood_and_made_again_when_the_mood_changes(spoken, monkeypatch):
    job = _wait(_start(model="custom", mood="sad").json()["job_id"])
    jid = job["id"]
    assert [c[4] for c in spoken] == ["sad"] * 3 and [row["mood"] for row in job["lines"]] == ["sad"] * 3
    del spoken[:]
    job = client.put("/api/voice/%s/mood" % jid, json={"mood": "bright", "line": 2}).json()
    assert [(row["mood"], row["stale"]) for row in job["lines"]] == [("sad", False), ("bright", True), ("sad", False)]
    assert job["seconds"] is None
    client.post("/api/voice/%s/lines/2/make" % jid)
    assert spoken == [("custom", "sohee", "en", "Two!", "bright")]
    # No line named: every line, and no mood is the plain voice again.
    job = client.put("/api/voice/%s/mood" % jid, json={}).json()
    assert [(row["mood"], row["stale"]) for row in job["lines"]] == [(None, True)] * 3
    assert client.put("/api/voice/%s/mood" % jid, json={"mood": "angry"}).status_code == 422
    assert client.put("/api/voice/%s/mood" % jid, json={"mood": "sad", "line": 9}).status_code == 404
    assert _start(mood="angry").status_code == 422
    # A model with no moods keeps a line's mood and does not say it: nothing is made again for it.
    del spoken[:]
    job = _wait(_start(mood="sad").json()["job_id"])
    assert spoken[0] == ("supertonic", "F1", "en", "One.") and job["lines"][0]["mood"] == "sad"
    job = client.put("/api/voice/%s/mood" % job["id"], json={"mood": "bright"}).json()
    assert all(row["made"] and not row["stale"] for row in job["lines"])
    models = {m["id"]: m["moods"] for m in client.get("/api/voice/models").json()["models"]}
    assert models == {"supertonic": [], "custom": ["bright", "lively", "whisper", "playful", "sad"], "perso": []}
    # The engine is told in English, and only by the model that has moods.
    from app.engines.base import SynthesisRequest, SynthesisResult
    from app.engines.preset import QwenCustomEngine
    told = []
    engine = type("E", (), {"synthesize": lambda self, req: told.append(req.instruct) or SynthesisResult(audio_bytes=_wav(0.1))})()
    for model in ("custom", "supertonic"):
        monkeypatch.setitem(voice_maker.MODELS[model], "engine", engine)
    REAL_SPEAK("custom", "ryan", "en", "Hi.", "sad"), REAL_SPEAK("custom", "ryan", "en", "Hi."), REAL_SPEAK("supertonic", "F1", "en", "Hi.", "sad")
    assert told == ["Speak in a sad tone.", None, None]
    form = QwenCustomEngine()._build_form(SynthesisRequest(text="Hi.", instruct="Speak in a sad tone."))
    assert form["instruct"] == "Speak in a sad tone." and "instruct" not in QwenCustomEngine()._build_form(SynthesisRequest(text="Hi."))


@needs_ffmpeg
def test_the_whole_is_saved_as_mp3_or_wav_and_never_over_a_file(spoken, tmp_path):
    jid = _wait(_start().json()["job_id"])["id"]
    first = client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path), "audio": "mp3"}).json()["path"]
    second = client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path), "audio": "mp3"}).json()["path"]
    assert first.endswith("One.mp3") and second != first and os.path.getsize(first) > 0 and os.path.isfile(second)
    assert client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path), "audio": "ogg"}).status_code == 422
    (tmp_path / "a file").write_text("x")
    assert client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path / "a file" / "in"), "audio": "mp3"}).status_code == 422   # no such folder can be
    assert client.put("/api/voice/%s/lines/1" % jid, json={"text": " ... "}).status_code == 422   # nothing to say


def test_a_line_that_runs_past_its_cap_is_made_again_and_a_latin_line_is_guessed_shorter(monkeypatch):
    from app.engines.base import SynthesisCut, SynthesisResult
    asked = []

    class Engine:
        def synthesize(self, req):
            asked.append((req.seed, req.duration))
            if len(asked) < 3:
                raise SynthesisCut(12.0, req.duration)
            return SynthesisResult(audio_bytes=_wav(0.1), duration=1.0)

    monkeypatch.setitem(voice_maker.MODELS["custom"], "engine", Engine())
    assert REAL_SPEAK("custom", "ryan", "en", "x" * 120) == _wav(0.1)
    assert asked == [(None, 10.0), (1, 10.0), (2, 10.0)]   # twelve letters a second; Hangul would be thirty
    asked.clear()
    monkeypatch.setitem(voice_maker.MODELS["custom"], "engine", type("Never", (), {"synthesize": lambda self, req: (_ for _ in ()).throw(SynthesisCut(9.0))})())
    with pytest.raises(SynthesisCut):
        REAL_SPEAK("custom", "sohee", "ko", "가" * 120)


def _video(path, seconds=3, sound=True):
    argv = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=%d" % seconds]
    if sound:
        argv += ["-f", "lavfi", "-i", "sine=frequency=440:duration=%d" % seconds, "-shortest"]
    subprocess.run(argv + ["-pix_fmt", "yuv420p", str(path)], check=True)
    return str(path)


@needs_ffmpeg
def test_a_voice_is_laid_onto_a_video_each_line_where_it_is_put(spoken, tmp_path):
    from app import media
    jid = _wait(_start().json()["job_id"])["id"]
    assert [line["start"] for line in client.get("/api/voice/%s" % jid).json()["lines"]] == [0.0, 0.8, 1.6]   # one after another
    assert client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path), "audio": "mp4"}).status_code == 404   # no video yet
    with open(tmp_path / "not.mp4", "wb") as f:
        f.write(b"words, not a video")
    with open(tmp_path / "not.mp4", "rb") as f:
        assert client.post("/api/voice/%s/video" % jid, files={"video": ("not.mp4", f, "video/mp4")}).status_code == 422
    for sound in (True, False):
        with open(_video(tmp_path / ("clip%d.mp4" % sound), sound=sound), "rb") as f:
            job = client.post("/api/voice/%s/video" % jid, files={"video": ("My clip.mp4", f, "video/mp4")}).json()
        assert job["video_name"] == "My clip.mp4" and job["video_seconds"] == 3.0
        _wait(jid)   # a video with sound: its speech is taken out before the voice is laid
        job = client.put("/api/voice/%s/lines/2/start" % jid, json={"start": 1.25}).json()
        # Only that line moves, the others stand where they stood; one put back to none follows the line before again.
        assert [(line["start"], line["placed"]) for line in job["lines"]] == [(0.0, True), (1.25, True), (1.6, True)]
        saved = client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path), "audio": "mp4"}).json()["path"]
        assert saved.endswith(".mp4") and media.has_audio(saved) and abs(media.video_duration(saved) - 3.0) < 0.2
    assert client.get("/api/voice/%s/video" % jid).status_code == 200
    assert SPLIT == [None]   # once, for the video that has sound, by whichever engine is on this computer
    job = client.put("/api/voice/%s/lines/2/start" % jid, json={"start": None}).json()
    assert [line["start"] for line in job["lines"]] == [0.0, 0.8, 1.6]
    # The window's choice comes with the file (owner, 2026-12-21): "none" is kept and nothing is taken out of the video.
    with open(_video(tmp_path / "quiet.mp4"), "rb") as f:
        job = client.post("/api/voice/%s/video" % jid, files={"video": ("quiet.mp4", f, "video/mp4")}, data={"sound": "none"}).json()
    assert (job["video_sound"], job["status"], job["separating"]) == ("none", "done", False) and SPLIT == [None]


@needs_ffmpeg
def test_a_line_is_made_longer_or_shorter_by_the_speed_of_its_take(spoken, tmp_path):
    jid = _wait(_start().json()["job_id"])["id"]
    pace = lambda n, seconds: client.put("/api/voice/%s/lines/%d/length" % (jid, n), json={"seconds": seconds})   # noqa: E731
    job = pace(2, 1.0).json()   # a 0.5 s take heard over a second: half its speed
    assert [line["speed"] for line in job["lines"]] == [1.0, 0.5, 1.0]
    # ffmpeg's atempo drops a few hundredths at a take's ends, which shows on one this short.
    assert abs(job["lines"][1]["seconds"] - 1.0) < 0.1 and abs(job["seconds"] - 2.6) < 0.1   # the whole at that pace too
    assert [line["start"] for line in job["lines"]][:2] == [0.0, 0.8] and abs(job["lines"][2]["start"] - 2.1) < 0.1   # no video: the next follows
    assert pace(2, 0.1).json()["lines"][1]["speed"] == 2.0   # never past twice (nor under half)
    # A new take is heard at the pace the line was given.
    client.put("/api/voice/%s/lines/2" % jid, json={"text": "Other words."})
    client.post("/api/voice/%s/lines/2/make" % jid)
    line = _wait(jid) and client.get("/api/voice/%s" % jid).json()["lines"][1]
    assert line["speed"] == 2.0 and abs(line["seconds"] - 0.25) < 0.1
    assert pace(2, None).json()["lines"][1] == {**line, "speed": 1.0, "seconds": 0.5}   # as it was made
    assert pace(9, 1.0).status_code == 404
    # A number in place of a length: one line, or every line when none is named; never past twice nor under half.
    speed = lambda speed, n=None: client.put("/api/voice/%s/speed" % jid, json={"speed": speed, **({"line": n} if n else {})})   # noqa: E731
    job = speed(1.25, 3).json()
    assert [row["speed"] for row in job["lines"]] == [1.0, 1.0, 1.25] and abs(job["lines"][2]["seconds"] - 0.4) < 0.1
    job = speed(2).json()
    assert [row["speed"] for row in job["lines"]] == [2.0] * 3 and abs(job["seconds"] - 0.75 - 0.6) < 0.2 and job["status"] == "done"
    assert speed(2.5).status_code == 422 and speed(0.4).status_code == 422 and speed(1.5, 9).status_code == 404
    assert [row["speed"] for row in speed(1).json()["lines"]] == [1.0] * 3
    # On a video only that block changes: the others stand where they stood.
    with open(_video(tmp_path / "clip.mp4"), "rb") as f:
        client.post("/api/voice/%s/video" % jid, files={"video": ("clip.mp4", f, "video/mp4")})
    _wait(jid)
    job = pace(1, 1.0).json()
    assert [(line["start"], line["placed"]) for line in job["lines"]] == [(0.0, True), (0.8, True), (1.6, True)]
    assert job["lines"][0]["speed"] == 0.5 and job["status"] == "done"


@needs_ffmpeg
def test_a_video_by_its_path_and_several_lines_are_placed_in_one_call(spoken, tmp_path):
    jid = _wait(_start().json()["job_id"])["id"]
    place = lambda body: client.post("/api/voice/%s/place" % jid, json=body)   # noqa: E731
    assert place({"video_path": str(tmp_path / "gone.mp4")}).status_code == 404
    # A line that is not there: nothing is changed, the video is not taken either.
    assert place({"video_path": _video(tmp_path / "clip.mp4"), "starts": {"9": 1}}).status_code == 404
    assert client.get("/api/voice/%s" % jid).json()["video_seconds"] is None
    job = place({"video_path": _video(tmp_path / "clip.mp4"), "starts": {"1": 0.5, "3": 2.5}}).json()
    assert job["video_name"] == "clip.mp4" and job["video_seconds"] == 3.0
    assert [(line["start"], line["placed"]) for line in job["lines"]] == [(0.5, True), (1.3, False), (2.5, True)]
    assert _wait(jid)["status"] == "done"
    # No path: the video stays, and a line given none follows the line before again.
    job = place({"starts": {"3": None}}).json()
    assert job["video_seconds"] == 3.0 and [line["start"] for line in job["lines"]] == [0.5, 1.3, 2.1]


@needs_ffmpeg
def test_a_voice_on_its_video_sits_on_the_work_screen_as_a_dubbing_does(spoken, tmp_path):
    from app import media
    jid = _wait(_start().json()["job_id"])["id"]
    assert client.get("/api/dub/jobs/%s/script" % jid).status_code == 409   # no video: nothing for the work screen
    # Line 2 put where line 1 is still speaking, line 3 past the video's last second.
    client.post("/api/voice/%s/place" % jid, json={"video_path": _video(tmp_path / "clip.mp4"), "starts": {"1": 0.5, "2": 0.9, "3": 2.8}})
    _wait(jid)
    script = client.get("/api/dub/jobs/%s/script" % jid).json()
    assert script["readonly"] and script["voice"]
    lines = [(line["line"], line["start"], line["end"], line["audio_sec"], line["fits"]) for line in script["lines"]]
    # Each until the next one begins or the video ends (3 s): the first is cut off 0.1 s, under what counts; the last 0.3 s is not either.
    assert lines == [(1, 0.5, 0.9, 0.5, True), (2, 0.9, 1.4, 0.5, True), (3, 2.8, 3.0, 0.5, True)]
    stamp = client.get("/api/dub/jobs/%s/script/stamp" % jid).json()["stamp"]
    client.put("/api/voice/%s/lines/2/start" % jid, json={"start": 0.6})
    assert client.get("/api/dub/jobs/%s/script/stamp" % jid).json()["stamp"] != stamp   # the open table draws again
    # The player's two files and the timeline's waveform are the dubbing's own routes.
    job = client.get("/api/dub/jobs/%s" % jid).json()
    assert job["result"]["out_path"].endswith("dubbed.mp4") and media.has_audio(job["result"]["out_path"])
    for route in ("/api/dub/result/%s", "/api/dub/result/%s/original", "/api/media/dubbed/%s/waveform", "/api/dub/result/%s/srt"):
        assert client.get(route % jid).status_code == 200, route
    # Asked for again each time: the file changes under the same address, and the work screen played the old video.
    assert [client.get(route % jid).headers.get("cache-control") for route in ("/api/dub/result/%s", "/api/dub/result/%s/original")] == ["no-cache"] * 2
    # Saved under a voice's name: the header's is the one a download gets, and it said dub_en (Windows, 2026-12-11).
    named = [client.get(route % jid).headers["content-disposition"] for route in
             ("/api/dub/result/%s", "/api/dub/result/%s/audio?download=1", "/api/dub/result/%s/srt?download=1")]
    assert [n.split('"')[1] for n in named] == ["voice_en.mp4", "voice_en.mp3", "voice_en.srt"]
    # Its words and voices are Voice maker's: the dubbing's own edit is refused.
    assert client.post("/api/dub/jobs/%s/script/1" % jid, json={"text": "Other words."}).status_code == 409


def test_the_video_command_puts_only_the_given_sound_under_the_voice():
    argv = voice_maker.video_command("v.mp4", [("a.wav", 0.5), ("b.wav", 2)], "out.mp4", None, 10)
    graph = argv[argv.index("-filter_complex") + 1]
    assert graph == "[1:a]adelay=500:all=1[l1];[2:a]adelay=2000:all=1[l2];[l1][l2]amix=inputs=2:normalize=0:dropout_transition=0[out]"
    # The background is the second input, the lines after it; the video's own sound (0:a) is never mixed in.
    argv = voice_maker.video_command("v.mp4", [("a.wav", 0)], "out.mp4", "background.wav", 10)
    assert argv[:8] == ["ffmpeg", "-y", "-v", "error", "-i", "v.mp4", "-i", "background.wav"]
    assert argv[argv.index("-filter_complex") + 1] == "[2:a]adelay=0:all=1[l2];[1:a][l2]amix=inputs=2:normalize=0:dropout_transition=0[out]"


@needs_ffmpeg
def test_the_videos_speech_is_taken_out_once_a_video_and_none_of_its_sound_stays_when_asked(spoken, tmp_path, monkeypatch):
    jid = _wait(_start().json()["job_id"])["id"]
    place = lambda body: client.post("/api/voice/%s/place" % jid, json=body).json()   # noqa: E731
    work = os.path.dirname(client.get("/api/dub/jobs/%s" % jid).json()["result"]["out_path"])
    # None of the video's sound: nothing to take apart, and the video with the voice on it is there at once.
    job = place({"video_path": _video(tmp_path / "clip.mp4"), "sound": "none"})
    assert job["status"] == "done" and job["video_sound"] == "none" and SPLIT == []
    assert client.post("/api/voice/%s/save" % jid, json={"dir": str(tmp_path), "audio": "mp4", "sound": "background"}).status_code == 409
    # Its background: the job runs again, separates, and is done; a line moved after that separates nothing.
    assert place({"sound": "background"})["status"] in ("queued", "running")
    assert _wait(jid)["status"] == "done" and SPLIT == [None] and len(spoken) == 3
    client.put("/api/voice/%s/lines/2/start" % jid, json={"start": 1.0})
    assert SPLIT == [None] and place({"sound": "none"})["status"] == "done"
    # Another video: the one before's two files go, and a separation that fails leaves a job that says why...
    monkeypatch.setattr(voice_maker, "separate", lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("no room")))
    place({"video_path": _video(tmp_path / "other.mp4"), "sound": "background"})
    assert _wait(jid)["status"] == "error" and not os.path.exists(os.path.join(work, "background.wav"))
    # ...and is whole again with none of the video's sound.
    job = place({"sound": "none"})
    assert job["status"] == "done" and job["error"] is None and job["result"]["out_path"].endswith("dubbed.mp4")


@needs_ffmpeg
def test_a_video_whose_sound_track_is_silence_from_end_to_end_is_not_taken_apart(spoken, tmp_path):
    # A track that is there and holds nothing (-91 dB) was separated for 11 to 12.5 s all the same (checklist K57, 2026-12-20).
    from app import media

    def clip(name, sound):
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=3",
                        "-f", "lavfi", "-i", sound, "-t", "3", "-pix_fmt", "yuv420p", str(tmp_path / name)], check=True)
        return str(tmp_path / name)

    silent = clip("silent.mp4", "anullsrc=r=44100:cl=stereo")
    quiet = clip("quiet.mp4", "sine=frequency=220:duration=3,volume=-30dB")   # far under a normal voice, and still to hear
    normal = clip("normal.mp4", "sine=frequency=440:duration=3")
    assert media.has_audio(silent) and media.is_silent(silent)
    assert not media.is_silent(quiet) and not media.is_silent(normal)
    assert not media.is_silent(str(tmp_path / "none.mp4"))   # nothing measured is not called silent
    jid = _wait(_start().json()["job_id"])["id"]
    place = lambda path: client.post("/api/voice/%s/place" % jid, json={"video_path": path}).json()   # noqa: E731
    # Silence: the video with the voice on it is there at once, as with a video that has no sound track.
    job = place(silent)
    assert job["status"] == "done" and job["separating"] is False and SPLIT == []
    assert job["result"]["out_path"].endswith("dubbed.mp4") and media.has_audio(job["result"]["out_path"])
    # A quiet voice and a normal one are taken apart as before.
    for n, path in enumerate((quiet, normal), 1):
        assert place(path)["status"] in ("queued", "running")
        assert _wait(jid)["status"] == "done" and len(SPLIT) == n


def test_a_file_windows_refuses_for_a_moment_is_asked_for_again(monkeypatch):
    # A line's wav being replaced while the screen read its length: PermissionError on Windows (2026-12-11).
    monkeypatch.setattr(voice_maker.time, "sleep", lambda s: None)
    tries = []

    def busy_twice():
        tries.append(1)
        if len(tries) < 3:
            raise PermissionError(13, "in use")
        return "read"

    assert voice_maker._again(busy_twice) == "read" and len(tries) == 3
    with pytest.raises(PermissionError):   # still refused after a second: said, not swallowed
        voice_maker._again(lambda: (_ for _ in ()).throw(PermissionError(13, "in use")))


@needs_ffmpeg
def test_a_voice_that_was_stopped_runs_again_when_asked(spoken, tmp_path, monkeypatch):
    # The Stop stayed on the record, and every run after it was stopped at once (Mac, 2026-12-11).
    from app.jobs import JobCancelled
    jid = _wait(_start().json()["job_id"])["id"]
    stopped = []

    def split(video, work, engine, cancel_check, **kw):
        if not stopped:
            stopped.append(client.post("/api/dub/jobs/%s/cancel" % jid).status_code)
        if cancel_check():
            raise JobCancelled("Separating was stopped.")
        return spoken_split(video, work, engine, **kw)

    spoken_split = voice_maker.separate
    monkeypatch.setattr(voice_maker, "separate", split)
    client.post("/api/voice/%s/place" % jid, json={"video_path": _video(tmp_path / "clip.mp4")})
    job = _wait(jid)
    assert stopped == [200] and job["status"] == "cancelled" and job["separating"] is True
    assert client.post("/api/voice/%s/place" % jid, json={"sound": "background"}).json()["status"] in ("queued", "running")
    job = _wait(jid)
    assert job["status"] == "done" and job["separating"] is False


def test_a_line_has_its_own_voice_and_a_script_up_to_five(spoken):
    jid = _wait(_start().json()["job_id"])["id"]
    del spoken[:]
    say = lambda voice, n=None: client.put("/api/voice/%s/voice" % jid, json={"voice": voice, **({"line": n} if n else {})})   # noqa: E731
    job = say("M1", 2).json()
    assert [(row["voice"], row["stale"]) for row in job["lines"]] == [("F1", False), ("M1", True), ("F1", False)] and job["seconds"] is None
    client.post("/api/voice/%s/lines/2/make" % jid)
    assert spoken == [("supertonic", "M1", "en", "Two!")]
    # On the timeline a voice is a speaker's lane; a script in one voice has none.
    script = client.get("/api/dub/%s/script" % jid)
    if script.status_code == 200:
        assert [line["speaker"] for line in script.json()["lines"]] == ["F1", "M1", "F1"]
    # No line named: every line. Never a voice the model has not, nor a sixth in one script.
    assert [row["voice"] for row in say("F2").json()["lines"]] == ["F2"] * 3
    assert say("sohee").status_code == 422 and say("M1", 9).status_code == 404
    more = _wait(_start(text="One. Two. Three. Four. Five. Six.").json()["job_id"])
    assert len(more["lines"]) == 6
    put = lambda voice, n: client.put("/api/voice/%s/voice" % more["id"], json={"voice": voice, "line": n})   # noqa: E731
    assert [put(v, n).status_code for n, v in enumerate(["F1", "F2", "F3", "F4", "F5"], 1)] == [200] * 5
    sixth = put("M1", 6)
    assert sixth.status_code == 422 and "5" in sixth.json()["detail"]
    assert client.get("/api/voice/%s" % more["id"]).json()["lines"][5]["voice"] == "F1"   # as it was
    assert put("F5", 6).status_code == 200


@needs_ffmpeg
def test_a_line_made_again_is_on_its_video_again_and_a_stopped_voice_made_line_by_line_is_whole(spoken, tmp_path):
    # The work screen played, and Download gave, the take from before (review, 2026-12-12).
    jid = _wait(_start().json()["job_id"])["id"]
    client.post("/api/voice/%s/place" % jid, json={"video_path": _video(tmp_path / "clip.mp4"), "sound": "none"})
    mixed = _wait(jid)["result"]["out_path"]
    before = os.path.getmtime(mixed)
    client.put("/api/voice/%s/lines/2" % jid, json={"text": "Other words."})
    time.sleep(0.05)
    assert client.post("/api/voice/%s/lines/2/make" % jid).json()["status"] == "done"
    assert os.path.getmtime(mixed) > before
    # No video: closed on (or stopped) half way, its lines made one by one end the failure on its card.
    other = _wait(_start().json()["job_id"])["id"]
    client.put("/api/voice/%s/lines/1" % other, json={"text": "Again."})
    voice_api.state.job_store.update(other, status="error", error="interrupted")
    assert client.post("/api/voice/%s/lines/1/make" % other).json()["status"] == "done"
    assert client.get("/api/voice/%s" % other).json()["error"] is None


def test_asked_for_in_another_voice_the_whole_made_in_the_old_one_is_gone_at_once(spoken, monkeypatch):
    # Stopped half way, the old voice was still played and saved as this script's (review, 2026-12-12).
    jid = _wait(_start().json()["job_id"])["id"]
    assert client.get("/api/voice/%s" % jid).json()["seconds"]
    monkeypatch.setattr(voice_api, "_launch", lambda *a: None)   # the run that would make it again never begins
    client.post("/api/voice/%s/make" % jid, json={"voice": "M1"})
    assert client.get("/api/voice/%s" % jid).json()["seconds"] is None
    assert client.post("/api/voice/%s/save" % jid, json={"audio": "wav"}).status_code == 404


def test_the_lines_are_one_sound_for_the_video_however_many_they_are(tmp_path):
    # An input a line: the command's length on Windows near 200 lines, a Mac app's open files near 250.
    for name, value in (("a.wav", 1000), ("b.wav", 2000)):
        with wave.open(str(tmp_path / name), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(value.to_bytes(2, "little", signed=True) * RATE)   # a second each
    a, b = str(tmp_path / "a.wav"), str(tmp_path / "b.wav")
    out = voice_maker.track(str(tmp_path), [(a, 0.0), (b, 0.5), (a, 1.75)] + [(a, 9.0)] * 300, 2.0)
    with wave.open(out, "rb") as w:
        frames = w.readframes(w.getnframes())
    at = lambda second: int.from_bytes(frames[int(second * RATE) * 2:][:2], "little", signed=True)   # noqa: E731
    assert len(frames) == 2 * RATE * 2, "as long as the video: what runs past its end is left out"
    assert [at(0.25), at(0.75), at(1.25), at(1.6), at(1.9)] == [1000, 3000, 2000, 0, 1000], "each at its second, both heard where two overlap"
    command = voice_maker.video_command("v.mp4", [(out, 0.0)], "o.mp4", None, 2.0)
    assert command.count("-i") == 2


@needs_ffmpeg
def test_a_matroska_video_is_taken_and_a_sound_file_is_still_not_a_video(spoken, tmp_path):
    # .mkv is in the picker and was refused as "no video": its stream says no length (review, 2026-12-12).
    jid = _wait(_start().json()["job_id"])["id"]
    mkv = str(tmp_path / "clip.mkv")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", _video(tmp_path / "clip.mp4"), "-c", "copy", mkv], check=True)
    assert client.post("/api/voice/%s/place" % jid, json={"video_path": mkv, "sound": "none"}).status_code == 200
    job = _wait(jid)
    assert job["status"] == "done" and job["video_seconds"] == 3.0
    sound = str(tmp_path / "only.wav")
    open(sound, "wb").write(_wav(1))
    assert client.post("/api/voice/%s/place" % jid, json={"video_path": sound}).status_code == 422
    assert not [f for f in os.listdir(job["work_dir"]) if ".tmp" in f]


def test_a_voice_made_again_is_running_in_its_file_before_it_starts(spoken, monkeypatch):
    # Closed on, it came back "done" with nothing to show: the file still said the run before (review, 2026-12-12).
    job = _wait(_start().json()["job_id"])
    monkeypatch.setattr(voice_api.state.job_store, "start", lambda *a, **kw: None)   # the app is closed before the run begins
    assert client.post("/api/voice/%s/make" % job["id"], json={"voice": "M1"}).status_code == 200
    with open(os.path.join(job["work_dir"], "job.json"), encoding="utf-8") as f:
        assert json.load(f)["status"] == "running"


@needs_ffmpeg
def test_a_voice_goes_to_erase_and_back_onto_the_erased_video_its_lines_where_they_were(spoken, tmp_path):
    import filecmp

    from app.api import downloads as downloads_api
    jid = _wait(_start().json()["job_id"])["id"]
    client.post("/api/voice/%s/place" % jid, json={"video_path": _video(tmp_path / "clip.mp4"), "starts": {"2": 1.5}})
    _wait(jid)
    # Erase subtitles holds the video the voice is on, without the voice.
    held = client.post("/api/dub/jobs/%s/again" % jid).json()
    path = downloads_api.download_store.get(held["download_id"]).path
    work = client.get("/api/voice/%s" % jid).json()["work_dir"]
    assert held["duration_sec"] == 3.0 and filecmp.cmp(path, os.path.join(work, voice_maker.VIDEO_NAME), shallow=False)
    # What a finished job made comes back as the video (here another voice's, 5 s; an erase's is its erased video).
    other = _wait(_start("Five.").json()["job_id"])["id"]
    client.post("/api/voice/%s/place" % other, json={"video_path": _video(tmp_path / "five.mp4", seconds=5)})
    _wait(other)
    place = lambda body: client.post("/api/voice/%s/place" % jid, json=body)   # noqa: E731
    assert place({"from_job": "nope"}).status_code == 404
    job = place({"from_job": other}).json()
    assert job["video_seconds"] == 5.0 and job["lines"][1]["start"] == 1.5
    assert _wait(jid)["status"] == "done"
    # The burn-in project's subtitles: the script where each line is heard.
    srt = client.get("/api/dub/result/%s/srt" % jid).text
    assert "00:00:01,500 --> " in srt and "Two!" in srt


def test_persos_model_is_made_at_perso_in_one_of_its_voices_and_says_what_perso_says_it_takes(spoken, monkeypatch):
    made = []

    def speak(text, voice, title, at=None, cancel_check=None):
        made.append((text, voice, tuple(at)))
        return _wav(0.5), (7, 100 + len(made))
    monkeypatch.setattr(perso_tts, "speak", speak)
    monkeypatch.setattr(perso_tts, "quote", lambda chars: chars / 100)
    monkeypatch.setattr(perso_tts, "voices", lambda language: [{"id": "19:Jessica", "gender": "female", "sample": None}])
    # Refused before a job exists without the key a sign-in gives, and with a voice that is not one of Perso's.
    monkeypatch.setattr(voice_api, "current_value", lambda key: "")
    assert _start(model="perso", voice="19:Jessica").status_code == 409
    monkeypatch.setattr(voice_api, "current_value", lambda key: "k")
    assert _start(model="perso", voice="F1").status_code == 422
    assert _start(model="perso").status_code == 422   # none is named for it: its voices are Perso's list
    job = _wait(_start("[laughs] One. Two!", model="perso", voice="19:Jessica").json()["job_id"])
    assert job["status"] == "done" and spoken == [], "nothing on this computer says it"
    # The tag goes to Perso as written; the first line opens the project and the second finds it.
    assert made == [("[laughs] One.", "19:Jessica", (None, None)), ("Two!", "19:Jessica", (7, None))]
    # A line made again is the sentence it was; in another of Perso's voices too.
    client.put("/api/voice/%s/voice" % job["id"], json={"voice": "1:Mark", "line": 2})
    client.post("/api/voice/%s/lines/2/make" % job["id"])
    assert made[-1] == ("Two!", "1:Mark", (7, 102))
    models = {m["id"]: m for m in client.get("/api/voice/models").json()["models"]}
    assert models["perso"]["paid"] and models["perso"]["ready"] and not models["supertonic"]["paid"]
    assert client.get("/api/voice/perso/voices", params={"language": "ko"}).json()["voices"][0]["id"] == "19:Jessica"
    # What Make says: Perso's answer for the lines the words become, and for each length asked.
    assert client.post("/api/voice/perso/quote", json={"text": "One.  Two!"}).json() == {"chars": 8, "credits": {"8": 0.08}}
    assert client.post("/api/voice/perso/quote", json={"chars": [50, 50, 0]}).json()["credits"] == {"50": 0.5}
    # A few words to choose a voice by are not made at Perso: its voices have samples.
    assert client.post("/api/voice/preview", json={"text": "Hi.", "language": "en", "model": "perso", "voice": "19:Jessica"}).status_code == 422


def test_a_model_on_this_computer_leaves_audio_tags_out_of_what_it_says(monkeypatch):
    from app.engines.base import SynthesisResult
    said = []
    engine = type("E", (), {"synthesize": lambda self, req: said.append(req.text) or SynthesisResult(audio_bytes=_wav(0.1))})()
    monkeypatch.setitem(voice_maker.MODELS["supertonic"], "engine", engine)
    assert REAL_SPEAK("supertonic", "F1", "en", "[whispers] It is a secret, [laughs] okay? [1] [note]") == _wav(0.1)
    assert said == ["It is a secret, okay? [1]"]
    with pytest.raises(RuntimeError):   # nothing is left to say
        REAL_SPEAK("supertonic", "F1", "en", "[applause]")


def test_a_free_models_script_goes_without_its_lines_that_are_only_a_tag(spoken):
    # Nothing but a tag: refused before a job exists, so no failed card on Home (Windows, 2026-12-18).
    before = len(client.get("/api/dub/jobs").json()["jobs"])
    r = _start(text="[applause]")
    assert r.status_code == 422 and r.json()["detail"] == "Write something to make a voice from."   # nothing is left to say
    assert len(client.get("/api/dub/jobs").json()["jobs"]) == before
    # Among lines that say something, the line that is only a tag is left out and the rest are made.
    job = _wait(_start(text="One. [applause]\n[laughs] Two!").json()["job_id"])
    assert job["status"] == "done" and [row["text"] for row in job["lines"]] == ["One.", "[laughs] Two!"]


def test_persos_voices_are_listed_by_their_whole_name(monkeypatch):
    rows = [{"voiceSeq": 1, "name": "Mark - Natural Conversations", "shortName": "Mark", "gender": "male"},
            {"voiceSeq": 2, "name": "Mark - Casual, Relaxed and Light", "shortName": "Mark", "gender": "male"},
            {"voiceSeq": 3, "shortName": "Only Short", "gender": "female", "previewAudioUrl": "/s.mp3"}]
    monkeypatch.setattr(perso_tts, "_voices", {})
    monkeypatch.setattr(perso_tts, "_ask", lambda method, path, body=None: {"content": rows, "hasNext": False})
    ids = [v["id"] for v in perso_tts.voices("ko")]
    assert ids == ["1:Mark - Natural Conversations", "2:Mark - Casual, Relaxed and Light", "3:Only Short"]
    assert all(perso_tts.VOICE_ID.fullmatch(i) for i in ids)


def _docx_of(body: str) -> bytes:
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("word/document.xml", '<w:document xmlns:w="x"><w:body>%s</w:body></w:document>' % body)
    return buf.getvalue()


def test_a_script_file_is_read_as_persos_page_reads_it_a_line_of_the_script_a_line():
    read = voice_maker.script_text
    # A subtitle: a cue is a line, its two lines joined, without its number, its times and its looks.
    srt = ("1\n00:00:01,000 --> 00:00:03,000\nHello, first cue.\n\n2\n00:00:03,500 --> 00:00:06,000\nUpper line\nlower line\n\n"
           "3\n00:00:07,000 --> 00:00:09,000\n<i>Slanted</i> and {\\an8}placed [laughs]\n\n4\n00:00:10,000 --> 00:00:12,000\n- One\n- Two\n")
    assert read("a.SRT", srt.replace("\n", "\r\n").encode()) == "Hello, first cue.\nUpper line lower line\nSlanted and placed [laughs]\n- One - Two"
    # Plain text: its lines, without the mark at its start, the empty ones and the spaces around.
    assert read("a.txt", "﻿First.\r\n\r\nSecond, after an empty line.\r\n   Indented\r\n".encode()) == "First.\nSecond, after an empty line.\nIndented"
    assert read("a.txt", "안녕하세요.\n둘째 줄".encode("cp949")) == "안녕하세요.\n둘째 줄"          # an older Korean file
    assert read("a.txt", "안녕하세요.".encode("utf-16")) == "안녕하세요."
    # Markdown without its marks; a link is its words, a rule and a fence are no line, a tag is still a tag.
    md = ("# Title\n\nBody **bold** and *slanted* and snake_case.\n\n## Smaller\n\n- One\n- Two\n\n1. Numbered\n\n"
          "[Link words](https://example.com) and `code` [laughs]\n\n> Quoted\n\n---\n\n```\nIn a fence\n```\n")
    assert read("a.md", md.encode()).split("\n") == ["Title", "Body bold and slanted and snake_case.", "Smaller", "One", "Two", "Numbered",
                                                     "Link words and code [laughs]", "Quoted", "In a fence"]
    # A document: a paragraph or a table cell is a line, a line break is a new one, a tab is a space.
    def p(inner):
        return "<w:p><w:pPr><w:tabs><w:tab w:val=\"left\"/></w:tabs></w:pPr>%s</w:p>" % inner

    def r(words):
        return '<w:r><w:t xml:space="preserve">%s</w:t></w:r>' % words

    doc = (p(r("Title")) + p(r("First. ") + r("Bold") + r(" follows.")) + p(r("Second") + "<w:r><w:br/></w:r>" + r("after a break")) + p("")
           + p(r("Tab") + "<w:r><w:tab/></w:r>" + r("then")) + "<w:tbl><w:tr><w:tc>" + p(r("Cell 1")) + "</w:tc><w:tc>" + p(r("Cell 2")) + "</w:tc></w:tr></w:tbl>"
           + p(r("Last &amp; sign")))
    assert read("a.docx", _docx_of(doc)).split("\n") == ["Title", "First. Bold follows.", "Second", "after a break", "Tab then", "Cell 1", "Cell 2", "Last & sign"]


def test_a_file_that_is_no_script_is_refused_in_words_and_a_script_file_comes_back_as_its_words(monkeypatch):
    def post(name, data):
        return client.post("/api/voice/script-file", files={"file": (name, io.BytesIO(data), "application/octet-stream")})

    assert post("a.txt", b"One.\n\nTwo.").json() == {"text": "One.\nTwo."}
    for name, data in (("a.pdf", b"%PDF-1.4"), ("a.docx", b"not a zip"), ("a.docx", _docx_of("")), ("a.txt", b"\n \n"), ("a.srt", b"..."), ("noext", b"words")):
        r = post(name, data)
        assert r.status_code == 422 and r.json()["detail"].startswith("This file cannot be opened as a script."), name
    monkeypatch.setattr(voice_maker, "SCRIPT_FILE_BYTES", 8)
    assert post("a.txt", b"nine byte").status_code == 422 and post("a.txt", b"eight by").status_code == 200


def test_persos_model_is_offered_in_every_language_perso_has_voices_for_each_under_a_name():
    from app.config import MOSS_LANGUAGE_NAMES
    codes = list(voice_maker.MODELS["perso"]["languages"])
    # The nineteen a model here speaks come first, as they did; Perso's fifty more after them, none twice.
    assert len(codes) == 69 == len(set(codes)) and codes[:19] == list(MOSS_LANGUAGE_NAMES)
    assert {"hi", "vi", "th", "id", "yue", "fil", "ceb"} <= set(codes)
    assert all(voice_maker.PERSO_LANGUAGE_NAMES[c].isascii() and "(" not in voice_maker.PERSO_LANGUAGE_NAMES[c] for c in codes)
    # The models on this computer are offered in what they speak, no more.
    assert len(voice_maker.MODELS["supertonic"]["languages"]) == 17 and len(voice_maker.MODELS["custom"]["languages"]) == 10


def test_a_sentence_at_perso_is_changed_where_it_is_and_added_anew_when_perso_will_not_make_it_again(monkeypatch):
    import httpx
    calls, refuse = [], []

    def ask(method, path, body=None):
        calls.append((method, path.split("/tts")[-1], body))
        if method == "POST" and path.endswith("/generate") and refuse:
            refuse.pop()
            raise httpx.HTTPStatusError("409", request=None, response=httpx.Response(409))
        if path.endswith("/tts") and method == "POST":
            return {"projectSeq": 7}
        if method == "POST" and path.endswith("/sentences"):
            return {"sentences": [{"sentenceSeq": 31}]}
        if method == "GET":
            return {"sentences": [{"sentenceSeq": 30, "status": "COMPLETED", "audioUrl": "/a.wav"}, {"sentenceSeq": 31, "status": "COMPLETED", "audioUrl": "/b.wav"}]}
        return None
    monkeypatch.setattr(perso_tts, "_ask", ask)
    monkeypatch.setattr(perso_tts.httpx, "get", lambda url, **kw: httpx.Response(200, content=url.encode(), request=httpx.Request("GET", url)))
    # A script's first line: the project under the job's name, the sentence, then made.
    data, at = perso_tts.speak("Hi.", "19:Jessica", "My script")
    assert at == (7, 31) and data.endswith(b"/b.wav")
    assert calls[:3] == [("POST", "", {"title": "My script"}), ("POST", "/sentences", {"sentences": [{"text": "Hi.", "voiceType": "CATALOG", "voiceSeq": 19}]}),
                         ("POST", "/sentences/generate", {"sentenceSeqs": [31]})]
    # A line that has a sentence: changed where it is.
    del calls[:]
    assert perso_tts.speak("Ho.", "19:Jessica", "My script", (7, 30))[1] == (7, 30)
    assert calls[0] == ("PATCH", "/sentences", {"sentences": [{"sentenceSeq": 30, "text": "Ho.", "voiceType": "CATALOG", "voiceSeq": 19}]})
    # Made again as it is, Perso refuses (409): a new sentence.
    refuse.append(1)
    assert perso_tts.speak("Ho.", "19:Jessica", "My script", (7, 30))[1] == (7, 31)


def test_a_script_that_starts_on_a_tag_is_named_by_its_words(spoken):
    """The card and the saved file took the tag into their name: '[whispers] It is a secret.wav' (checklist K65)."""
    jid = _start("[whispers] It is a secret.").json()["job_id"]
    assert client.get("/api/dub/jobs/%s" % jid).json()["project"] == "It is a secret"


def test_a_line_comes_without_the_quiet_before_and_after_its_words(monkeypatch):
    # Qwen3-TTS CustomVoice at times ends a Japanese line on seconds of nothing: of 36 lines 2 came with 7.0 and
    # 3.8 s of quiet after the words, and one the night before began 2.7 s in (checklist K56, Mac, 2026-12-19).
    import math
    import struct

    from app.engines.base import SynthesisResult
    take = io.BytesIO()
    with wave.open(take, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"\0\0" * RATE * 3 + b"".join(struct.pack("<h", int(8000 * math.sin(i / 5))) for i in range(RATE // 2))
                      + b"\0\0" * RATE * 7)
    engine = type("E", (), {"synthesize": lambda self, req: SynthesisResult(audio_bytes=take.getvalue())})()
    monkeypatch.setitem(voice_maker.MODELS["custom"], "engine", engine)
    with wave.open(io.BytesIO(REAL_SPEAK("custom", "ono_anna", "ja", "こんにちは。"))) as w:
        assert abs(w.getnframes() / RATE - 0.5) < 0.05


def test_a_voice_engine_whose_connection_breaks_is_said_in_the_screens_language(monkeypatch):
    """Checklist K29: the job said 'Unexpected error (ConnectError)', in English on every screen."""
    import httpx

    from app.jobs import shown_text_for_ui

    class Dies:
        def synthesize(self, req):
            raise httpx.ConnectError("Connection refused")

    model = next(k for k, m in voice_maker.MODELS.items() if not m.get("paid"))
    monkeypatch.setitem(voice_maker.MODELS[model], "engine", Dies())
    voice = voice_maker.MODELS[model]["voices"][0]
    language = next(iter(voice_maker.MODELS[model]["languages"]))
    with pytest.raises(RuntimeError) as e:
        REAL_SPEAK(model, voice, language, "Hello there.")
    assert str(e.value) == "The voice engine is not running. Quit and reopen PersoDub."
    assert shown_text_for_ui(e.value) == e.value.shown


def test_the_preview_says_a_broken_engine_connection_in_the_screens_language(monkeypatch):
    from app.jobs import shown_error

    def dies(*a, **k):
        raise shown_error("The engine is gone.", "엔진이 없어요.")
    monkeypatch.setattr(voice_maker, "speak", dies)
    monkeypatch.setattr(voice_api, "_require_ready", lambda model: None)
    r = client.post("/api/voice/preview", json={"text": "Hello there.", "language": "ko", "model": "custom", "voice": "ryan"})
    assert r.status_code == 503 and r.json()["detail"] == "엔진이 없어요."
