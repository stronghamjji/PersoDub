"""Stop pressed in the voice stage is heard before the next engine call, not after every take of the lines
being made (checklist H60: 98.6 s on a 10 s clip in High quality) nor after every line the check makes again
(W19: 6 min 42 s on a 22-minute video), nor after the take the engine is in the middle of (H60 again: 38.4 s
on a busy Mac, where one take was 32 to 33 s)."""
import os
import threading
import time

import pytest

from app import qwen_pipeline
from app.engines.base import SynthesisResult
from app.jobs import JobCancelled


def _stop_after(calls, n):
    return lambda: len(calls) >= n


def test_stop_is_heard_between_the_takes_of_a_line(monkeypatch, tmp_path):
    made = []

    def fake_synth(engine, seg, voice_id, language, seed, out_path, *a, **k):
        made.append(seed)
        return out_path

    monkeypatch.setattr(qwen_pipeline, "_synth_one", fake_synth)
    synth = qwen_pipeline._LineSynth(None, [{"text": "hello there"}], ["A"], {"A": "v"}, "English", str(tmp_path),
                                     [2.0], lambda m: None, cancel_check=_stop_after(made, 1))
    with pytest.raises(JobCancelled):
        qwen_pipeline._unit_takes(synth, [0], 4)
    assert made == [0]


def test_stop_is_heard_between_the_lines_the_check_makes_again(monkeypatch, tmp_path):
    made = []

    def fake_synth(engine, seg, voice_id, language, seed, out_path, *a, **k):
        made.append(seed)
        assert k["cancel_check"]   # the try itself is given the Stop too
        open(out_path, "wb").write(b"RIFF")
        return out_path

    monkeypatch.setattr(qwen_pipeline, "_synth_one", fake_synth)
    monkeypatch.setattr(qwen_pipeline, "_edge_cut_copy", lambda p, text, language: None)
    monkeypatch.setattr(qwen_pipeline, "_speech_seconds", lambda p: 1.0)
    monkeypatch.setattr(qwen_pipeline, "transcribe_batch", lambda paths, lang: dict.fromkeys(paths, "nothing like it"))
    paths = []
    for i in range(3):
        p = tmp_path / ("qwen_line_%d.wav" % i)
        p.write_bytes(b"RIFF")
        paths.append(str(p))
    with pytest.raises(JobCancelled):
        qwen_pipeline._check_fast_lines(None, [{"text": "hello there"}] * 3, ["A"] * 3, {"A": "v"}, "English",
                                        str(tmp_path), paths, [2.0] * 3, lambda m: None, [],
                                        cancel_check=_stop_after(made, 1))
    assert len(made) == 1


def test_stop_is_heard_while_the_engine_is_still_making_a_take(tmp_path):
    asked, done, log = [], threading.Event(), []

    class Engine:
        def synthesize(self, req):
            asked.append(req.seed)
            done.wait(10)   # a take takes its seconds, and cannot be told to stop
            return SynthesisResult(audio_bytes=b"RIFF")

    out = str(tmp_path / "qwen_line_0_t1.wav")
    began = time.monotonic()
    with pytest.raises(JobCancelled):
        qwen_pipeline._synth_one(Engine(), {"text": "hello there"}, "v", "English", 1, out, log.append,
                                 "line 0 take 1", slot=2.0, cancel_check=lambda: bool(asked))
    assert time.monotonic() - began < 3 and log == ["Cancelled by user request"]
    # The take left behind is not made into a file when its answer comes: nothing half-made for Resume to find.
    done.set()
    time.sleep(0.2)
    assert asked == [1] and not os.path.exists(out) and not os.path.exists(out + ".part")


def test_a_take_is_made_as_before_while_nobody_presses_stop(tmp_path):
    class Engine:
        def synthesize(self, req):
            return SynthesisResult(audio_bytes=b"RIFF", duration=1.0)

    out = str(tmp_path / "qwen_line_0_t0.wav")
    for check in (None, lambda: False):
        assert qwen_pipeline._synth_one(Engine(), {"text": "hello there"}, "v", "English", 0, out, lambda m: None,
                                        "line 0 take 0", slot=2.0, cancel_check=check) == out
        assert open(out, "rb").read() == b"RIFF"


def test_every_engine_call_of_a_job_is_given_its_stop(monkeypatch, tmp_path):
    # A line and a merge unit; the check's new try is asked in the test above.
    given = []

    def fake_synth(engine, seg, voice_id, language, seed, out_path, *a, cancel_check=None, **k):
        given.append(cancel_check)

    def stop():
        return False

    monkeypatch.setattr(qwen_pipeline, "_synth_one", fake_synth)
    synth = qwen_pipeline._LineSynth(None, [{"text": "one"}, {"text": "two"}], ["A", "A"], {"A": "v"}, "English",
                                     str(tmp_path), [2.0, 2.0], lambda m: None, cancel_check=stop)
    synth.line(0, 0, str(tmp_path / "a.wav"), "line 0")
    synth.unit([0, 1], 0, [str(tmp_path / "a.wav"), str(tmp_path / "b.wav")])
    assert given == [stop, stop]
