"""Pulling subtitles out of a plain video file, through Perso STT.

No network. PersoClient is replaced, and the duration probe is replaced --
what these pin down is the promise the two routes make to the agent tool:
say the price before spending, write the .srt next to the video, and never
write over a file that is already there.
"""

from fastapi.testclient import TestClient

from app import engines_status, media, perso_client
from app.api import results as results_api
from app.main import app

client = TestClient(app, base_url="http://127.0.0.1")

# One 10-second segment, in Perso's scriptTimestamps shape.
SCRIPT_JSON = [{
    "order": 1,
    "speaker_name": "SPEAKER_00",
    "text_original": "안녕하세요",
    "words": [[{"start": 0.5, "end": 2.0}, {"start": 2.0, "end": 9.5}]],
}]


class _FakePerso:
    def __init__(self):
        self.transcribed = []

    def describe_workspace(self):
        return {"seq": 1, "name": "test", "tier": "Pro", "credits": 100}

    def transcribe(self, video_path, space_seq=None):
        self.transcribed.append(video_path)
        return SCRIPT_JSON


def _wire(monkeypatch, tmp_path, duration=10.0):
    """A world where Perso works, the probe answers, and a video exists."""
    fake = _FakePerso()
    monkeypatch.setattr(engines_status, "perso_available", lambda: True)
    monkeypatch.setattr(perso_client, "PersoClient", lambda: fake)
    monkeypatch.setattr(media, "video_duration", lambda p: duration)
    video = tmp_path / "쇼츠 3편.mp4"
    video.write_bytes(b"not really a video")
    return fake, video


def test_estimate_names_the_price_before_anything_is_spent(monkeypatch, tmp_path):
    fake, video = _wire(monkeypatch, tmp_path, duration=47.0)
    r = client.get("/api/subtitles/estimate", params={"video_path": str(video)})
    assert r.status_code == 200
    body = r.json()
    assert body["seconds"] == 47.0
    # Perso's price table, read 2026-11-10: 0.05 credits per second, quoted up to a tenth.
    assert body["credits_estimate"] == 2.4
    assert body["credits_balance"] == 100
    # ...and the plan, which prices a Perso dubbing nobody chose a model for
    # (app/mcp_server.py _dub_question).
    assert body["tier"] == "Pro"
    assert fake.transcribed == []          # an estimate must never transcribe


def test_estimate_without_a_perso_key_is_a_422_not_a_surprise_later(monkeypatch, tmp_path):
    _, video = _wire(monkeypatch, tmp_path)
    monkeypatch.setattr(engines_status, "perso_available", lambda: False)
    r = client.get("/api/subtitles/estimate", params={"video_path": str(video)})
    assert r.status_code == 422
    assert "Perso" in r.json()["detail"]


def test_estimate_names_a_file_that_is_not_there(monkeypatch, tmp_path):
    _wire(monkeypatch, tmp_path)
    r = client.get("/api/subtitles/estimate",
                   params={"video_path": str(tmp_path / "없는파일.mp4")})
    assert r.status_code == 404


def test_estimate_calls_a_file_ffprobe_cannot_read_not_a_video(monkeypatch, tmp_path):
    _, video = _wire(monkeypatch, tmp_path)

    def broken(_):
        raise RuntimeError("no video stream")
    monkeypatch.setattr(media, "video_duration", broken)
    r = client.get("/api/subtitles/estimate", params={"video_path": str(video)})
    assert r.status_code == 422


def test_extract_writes_the_srt_next_to_the_video(monkeypatch, tmp_path):
    fake, video = _wire(monkeypatch, tmp_path)
    r = client.post("/api/subtitles/extract", json={"video_path": str(video)})
    assert r.status_code == 200
    body = r.json()
    assert body["lines"] == 1
    srt = tmp_path / "쇼츠 3편.srt"
    assert body["srt_path"] == str(srt)
    text = srt.read_text(encoding="utf-8")
    assert "안녕하세요" in text
    assert "00:00:00" in text
    assert fake.transcribed == [str(video)]


def test_extract_leaves_its_start_and_end_in_the_log_and_a_failure_too(monkeypatch, tmp_path, caplog):
    import logging
    fake, video = _wire(monkeypatch, tmp_path)
    with caplog.at_level(logging.INFO, logger="persodub.api.results"):
        assert client.post("/api/subtitles/extract", json={"video_path": str(video)}).status_code == 200
        fake.transcribe = lambda p, space_seq=None: 1 / 0
        assert client.post("/api/subtitles/extract", json={"video_path": str(video)}).status_code == 503
    said = [r.getMessage() for r in caplog.records if r.getMessage().startswith("SUBTITLES")]
    assert said == ["SUBTITLES extract START engine=perso", "SUBTITLES extract DONE engine=perso lines=1",
                    "SUBTITLES extract START engine=perso", "SUBTITLES extract FAILED engine=perso (ZeroDivisionError)"]
    # Never the video's name.
    assert "쇼츠" not in caplog.text


def test_extract_never_writes_over_an_existing_file(monkeypatch, tmp_path):
    _, video = _wire(monkeypatch, tmp_path)
    keep = tmp_path / "쇼츠 3편.srt"
    keep.write_text("이미 있던 자막", encoding="utf-8")
    r = client.post("/api/subtitles/extract", json={"video_path": str(video)})
    assert r.status_code == 200
    assert r.json()["srt_path"] == str(tmp_path / "쇼츠 3편-1.srt")
    assert keep.read_text(encoding="utf-8") == "이미 있던 자막"


def test_extract_relays_an_empty_result_as_a_failure(monkeypatch, tmp_path):
    fake, video = _wire(monkeypatch, tmp_path)
    fake.transcribe = lambda p, space_seq=None: []
    r = client.post("/api/subtitles/extract", json={"video_path": str(video)})
    assert r.status_code == 503


def test_extract_relays_perso_being_out_of_credits(monkeypatch, tmp_path):
    fake, video = _wire(monkeypatch, tmp_path)

    def broke(p, space_seq=None):
        raise perso_client.PersoCreditExhaustedError("Perso credits are exhausted.")
    fake.transcribe = broke
    r = client.post("/api/subtitles/extract", json={"video_path": str(video)})
    assert r.status_code == 409
    # The sentence a dub says for it, not Perso's own English.
    assert r.json()["detail"] == "Perso credits are used up. Recharge to continue."
    assert "credit" in r.json()["detail"].lower()


def test_local_extraction_is_free_and_needs_no_perso(monkeypatch, tmp_path):
    _, video = _wire(monkeypatch, tmp_path)
    monkeypatch.setattr(engines_status, "perso_available", lambda: False)   # no key at all
    r = client.get("/api/subtitles/estimate",
                   params={"video_path": str(video), "engine": "local"})
    assert r.status_code == 200
    assert r.json()["credits_estimate"] == 0


def test_local_extraction_runs_whisper_on_this_machine(monkeypatch, tmp_path):
    fake, video = _wire(monkeypatch, tmp_path)
    monkeypatch.setattr(engines_status, "perso_available", lambda: False)
    heard = []

    def fake_whisper(path, **kw):
        heard.append(path)
        return [{"start": 0.5, "end": 2.0, "text": "안녕하세요"}]

    monkeypatch.setattr(results_api, "transcribe_local", fake_whisper)
    r = client.post("/api/subtitles/extract",
                    json={"video_path": str(video), "engine": "local"})
    assert r.status_code == 200
    assert heard == [str(video)]
    assert fake.transcribed == []          # Perso was never asked
    srt = tmp_path / "쇼츠 3편.srt"
    assert "안녕하세요" in srt.read_text(encoding="utf-8")


def test_extract_rejects_an_unknown_engine(monkeypatch, tmp_path):
    _, video = _wire(monkeypatch, tmp_path)
    r = client.post("/api/subtitles/extract",
                    json={"video_path": str(video), "engine": "cloud9"})
    assert r.status_code == 422


def test_estimate_is_the_price_to_a_tenth_and_never_under(monkeypatch, tmp_path):
    for seconds, credits in [(10.0, 0.5), (10.03, 0.6), (20.0, 1.0), (61.2, 3.1), (0.0, 0.0)]:
        _fake, video = _wire(monkeypatch, tmp_path, duration=seconds)
        r = client.get("/api/subtitles/estimate", params={"video_path": str(video)})
        assert r.json()["credits_estimate"] == credits, seconds
