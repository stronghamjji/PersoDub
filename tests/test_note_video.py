"""app/dub_launch.py _note_video: the video as dubbed and the speakers told apart, onto the record for the usage
records (owner, 2026-12-08). Whatever cannot be read is left out, and nothing it meets fails a dubbing."""
import json
import os
import subprocess

from app import dub_launch, media, state


def _noted(monkeypatch):
    seen = {}
    monkeypatch.setattr(state.job_store, "update", lambda jid, **f: seen.update(jid=jid, **f))
    return seen


def test_pixels_megabytes_and_speakers(tmp_path, monkeypatch):
    seen = _noted(monkeypatch)
    video = tmp_path / "input.mp4"
    video.write_bytes(b"x" * 2_600_000)
    (tmp_path / "speakers.json").write_text(json.dumps(
        [{"speaker": "SPK_0"}, {"speaker": "SPK_1"}, {"speaker": "SPK_0"}, {"speaker": None}]), encoding="utf-8")
    monkeypatch.setattr(media, "probe_size", lambda path, timeout=None, check=True: (1920, 1080))
    dub_launch._note_video("j1", str(tmp_path), str(video))
    assert seen == {"jid": "j1", "video_width": 1920, "video_height": 1080, "video_mb": 3, "speakers_found": 2}


def test_what_cannot_be_read_is_left_out(tmp_path, monkeypatch):
    seen = _noted(monkeypatch)
    video = tmp_path / "input.mp4"
    video.write_bytes(b"x" * 1_000_000)

    def stuck(path, timeout=None, check=True):
        raise subprocess.TimeoutExpired("ffprobe", timeout)
    monkeypatch.setattr(media, "probe_size", stuck)
    dub_launch._note_video("j2", str(tmp_path), str(video))   # no speakers.json either: a Perso dubbing
    assert seen == {"jid": "j2", "video_mb": 1}


def test_no_video_at_all_writes_nothing(tmp_path, monkeypatch):
    seen = _noted(monkeypatch)
    monkeypatch.setattr(media, "probe_size", lambda *a, **k: (_ for _ in ()).throw(OSError("no ffprobe")))
    dub_launch._note_video("j3", str(tmp_path), os.path.join(str(tmp_path), "input.mp4"))   # a link that never came
    assert seen == {}
