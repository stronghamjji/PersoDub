"""A dubbing's next language takes over the first one's transcript and
separation (owner, 2026-11-24: transcribe once, then translate and dub each
language), only for a free dubbing of the very same cut that has finished."""
import os

import pytest

from app import dub_launch, pipeline, state, transcript_carry
from app.jobs import JobStatus, JobStore

FILES = ("vocals.wav", "background.wav", pipeline.SEPARATED_NAME, pipeline.TRANSCRIPT_NAME)


@pytest.fixture
def first(tmp_path, monkeypatch):
    """A finished free dubbing of held video "dl1", whole, with its four files."""
    monkeypatch.setattr(state, "job_store", JobStore())
    src = tmp_path / "first"
    src.mkdir()
    for name in ("vocals.wav", "background.wav"):
        (src / name).write_bytes(b"\0" * 100)
    pipeline._save_json(str(src), pipeline.SEPARATED_NAME,
                        {"vocals": "vocals.wav", "background": "background.wav", "model": "demucs"})
    pipeline._save_json(str(src), pipeline.TRANSCRIPT_NAME, {"cues": [{"start": 0, "end": 1, "text": "hi"}]})
    jid = state.job_store.create()
    state.job_store.update(jid, kind="dub", status=JobStatus.DONE, dub_mode="local",
                           download_id="dl1", work_dir=str(src))
    work = tmp_path / "second"
    work.mkdir()
    return jid, str(work)


def test_carry_copies_when_same_video(first):
    jid, work = first
    assert transcript_carry.carry(work, jid, "dl1", None) is True
    assert sorted(os.listdir(work)) == sorted(FILES)


@pytest.mark.parametrize("status", [JobStatus.ERROR, JobStatus.CANCELLED, JobStatus.RUNNING])
def test_carry_refuses_unfinished(first, status):
    jid, work = first
    state.job_store.update(jid, status=status)
    assert transcript_carry.carry(work, jid, "dl1", None) is False
    assert os.listdir(work) == []


def test_carry_refuses_other_parts(first):
    jid, work = first
    assert transcript_carry.carry(work, jid, "dl1", [[0, 5]]) is False
    assert transcript_carry.carry(work, jid, "dl2", None) is False
    assert os.listdir(work) == []


def test_carry_refuses_perso_mode(first):
    jid, work = first
    state.job_store.update(jid, dub_mode="perso")
    assert transcript_carry.carry(work, jid, "dl1", None) is False
    assert os.listdir(work) == []


def test_second_language_skips_stt(first):
    jid, work = first
    seen = {}

    def fake_run_dub(**kw):
        seen.update(kw)
        return {}

    job = {"id": "j2", "work_dir": work, "language_code": "ja", "dub_mode": "local",
           "download_id": "dl1", "transcript_from": jid, "stt_engine": "perso"}
    dub_launch.work_for(job, cancel_check=lambda: False, on_notice=lambda *a: None,
                        run_dub=fake_run_dub)(lambda *a: None)
    assert seen["resume"] is True
    assert pipeline._saved_transcript(work) is not None
    # Perso speech-to-text is not paid for again: the transcript is reused
    # before that stage would run (app/pipeline.py _transcribe_or_reuse).
    calls = []
    out = pipeline._transcribe_or_reuse(None, work, True, None, "perso", None, None, None, None,
                                        None, None, lambda *a: calls.append(a))
    assert out[-1] is True


def test_a_first_language_runs_as_before(first):
    _, work = first
    seen = {}
    job = {"id": "j1", "work_dir": work, "language_code": "en", "dub_mode": "local", "download_id": "dl1"}
    dub_launch.work_for(job, cancel_check=lambda: False, on_notice=lambda *a: None,
                        run_dub=lambda **kw: seen.update(kw) or {})(lambda *a: None)
    assert "resume" not in seen
    assert os.listdir(work) == []


# M7 (2026-11-25): a video put in as a file has no held id. Two dubbings of it
# are the same video when their input.mp4 are the same bytes, so the next
# language of a file is not transcribed again either.
def _uploads(first, mine=b"video", theirs=b"video"):
    jid, work = first
    state.job_store.update(jid, download_id=None)
    src = state.job_store.get(jid)["work_dir"]
    with open(os.path.join(src, "input.mp4"), "wb") as f:
        f.write(theirs)
    with open(os.path.join(work, "input.mp4"), "wb") as f:
        f.write(mine)
    return jid, work


def test_carry_copies_for_the_same_uploaded_file(first):
    jid, work = _uploads(first)
    assert transcript_carry.carry(work, jid, None, None) is True
    assert sorted(os.listdir(work)) == sorted((*FILES, "input.mp4"))


def test_carry_refuses_another_uploaded_file(first):
    jid, work = _uploads(first, mine=b"other")
    assert transcript_carry.carry(work, jid, None, None) is False
    assert os.listdir(work) == ["input.mp4"]


def test_carry_refuses_an_upload_against_a_held_video_and_the_other_way(first):
    jid, work = _uploads(first)
    assert transcript_carry.carry(work, jid, "dl1", None) is False
    state.job_store.update(jid, download_id="dl1")
    assert transcript_carry.carry(work, jid, None, None) is False
