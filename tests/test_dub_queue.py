"""One dub at a time: later jobs wait their turn and start on their own.

The rule lives in JobStore.start -- every door that starts a dub (a new
upload, Try again, a redub) goes through it, so none of them can run two
pipelines at once on a laptop that can barely afford one.
"""
import json
import os
import threading
import time

import pytest
from fastapi.testclient import TestClient

from app import engines_status, eraser
from app.api import _launch as launch_api
from app.api import dub as dub_api
from app.jobs import JobStore
from app.main import app

client = TestClient(app, base_url="http://127.0.0.1")


@pytest.fixture(autouse=True)
def _all_engines_available(monkeypatch):
    monkeypatch.setattr(engines_status, "gemma_available", lambda: True)
    monkeypatch.setattr(engines_status, "hunyuan_available", lambda: True)
    monkeypatch.setattr(engines_status, "gemma_status", lambda: "available")
    monkeypatch.setattr(engines_status, "hunyuan_status", lambda: "available")
    monkeypatch.setattr(engines_status, "gemini_available", lambda: True)
    monkeypatch.setattr(engines_status, "perso_available", lambda: True)
    monkeypatch.setattr(launch_api, "missing_models", lambda *a, **kw: [])


def _start(name="v.mp4"):
    r = client.post(
        "/api/dub/start",
        files={"video": (name, b"video-bytes", "video/mp4")},
        data={"language": "English", "language_code": "en"},
    )
    assert r.status_code == 200
    return r.json()


def _status(jid):
    return client.get(f"/api/dub/jobs/{jid}").json()["status"]


def _wait(jid, wanted, secs=5.0):
    deadline = time.time() + secs
    while time.time() < deadline:
        if _status(jid) in wanted:
            return _status(jid)
        time.sleep(0.02)
    return _status(jid)


@pytest.fixture
def slow_dub(monkeypatch):
    """A run_dub that holds until released, recording who ran and when."""
    gate = threading.Event()
    ran = []

    def fake_run_dub(**kw):
        ran.append(kw["out_path"])
        gate.wait(timeout=10)
        return {"out_path": kw["out_path"]}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    yield gate, ran
    gate.set()          # never leave a later test queued behind this one
    time.sleep(0.05)


def test_a_second_dub_waits_until_the_first_is_done(slow_dub):
    gate, ran = slow_dub
    first = _start("첫번째.mp4")
    second = _start("두번째.mp4")

    assert first["status"] == "running"
    # The answer the screen builds its toast from says the job is waiting --
    # and the pipeline really has not been entered for it.
    assert second["status"] == "queued"
    assert _status(second["job_id"]) == "queued"
    # The first reaches the pipeline once its thread has written its opening
    # lines, a memory line among them: a moment, not at once.
    deadline = time.time() + 5
    while not ran and time.time() < deadline:
        time.sleep(0.01)
    assert len(ran) == 1

    gate.set()
    assert _wait(first["job_id"], ("done",)) == "done"
    # Nobody pressed anything: the queue itself starts the next one.
    assert _wait(second["job_id"], ("done",)) == "done"
    assert len(ran) == 2


def test_a_queued_job_can_be_cancelled_and_is_skipped(slow_dub):
    gate, ran = slow_dub
    first = _start("첫번째.mp4")
    second = _start("두번째.mp4")
    third = _start("세번째.mp4")

    r = client.post(f"/api/dub/jobs/{second['job_id']}/cancel")
    assert r.status_code == 200
    # No thread to wind down: a waiting job stops the moment it is told to.
    assert _status(second["job_id"]) == "cancelled"

    gate.set()
    assert _wait(first["job_id"], ("done",)) == "done"
    assert _wait(third["job_id"], ("done",)) == "done"
    assert _status(second["job_id"]) == "cancelled"
    # The cancelled job never reached the pipeline.
    assert len(ran) == 2
    # ...and its file says how it ended, as a running job's does (Mac H, 2026-11-29).
    from app import state
    log = os.path.join(state.job_store.log_dir, "job-%s.log" % second["job_id"])
    with open(log, encoding="utf-8") as f:
        assert "JOB CANCELLED (queued)" in f.read()


def test_try_again_waits_its_turn_too(slow_dub, monkeypatch):
    gate, ran = slow_dub
    first = _start("첫번째.mp4")
    gate.set()
    assert _wait(first["job_id"], ("done",)) == "done"
    gate.clear()

    blocker = _start("막는쪽.mp4")
    assert blocker["status"] == "running"
    r = client.post(f"/api/dub/jobs/{first['job_id']}/retry")
    assert r.status_code == 200
    retry_jid = r.json()["job_id"]
    assert _status(retry_jid) == "queued"

    gate.set()
    assert _wait(blocker["job_id"], ("done",)) == "done"
    assert _wait(retry_jid, ("done",)) == "done"


def test_restore_keeps_a_queued_job_in_the_queue(tmp_path):
    """A queued job's thread never existed, so a restart loses nothing about
    it -- unlike a running one, it must come back still waiting rather than
    as an error."""
    work = tmp_path / "day" / "proj_en"
    work.mkdir(parents=True)
    (work / "job.json").write_text(json.dumps({
        "id": "qd123456", "status": "queued", "language": "English",
        "language_code": "en", "project": "proj", "day": "day",
        "created": "2026-09-01T10:00:00", "work_dir": str(work),
    }), encoding="utf-8")
    store = JobStore(log_dir=str(tmp_path))
    store.restore(str(tmp_path))
    assert store.get("qd123456")["status"] == "queued"


def test_a_restored_queued_job_is_rearmed_from_its_record(monkeypatch, tmp_path):
    """What the boot re-arm hands the pipeline is the job's own saved choices."""
    work = tmp_path / "day" / "proj_en"
    work.mkdir(parents=True)
    (work / "input.mp4").write_bytes(b"video-bytes")
    job = {
        "id": "qd654321", "status": "queued", "language": "Korean",
        "language_code": "ko", "project": "proj", "day": "day",
        "created": "2026-09-01T10:00:00", "work_dir": str(work),
        "stt_engine": "perso", "translator": "gemini", "quality": 2,
        "separation": "perso", "source_lang": "en", "num_speakers": 3,
        "dub_mode": "local",
    }
    seen = {}

    def fake_run_dub(**kw):
        seen.update(kw)
        return {"out_path": kw["out_path"]}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    target = dub_api._dub_target_for(job)
    target(lambda msg: None)
    assert seen["video_path"] == str(work / "input.mp4")
    assert seen["language"] == "Korean"
    assert seen["stt_engine"] == "perso"
    assert seen["sep_engine"] == "perso"
    assert seen["translate_engine"] == "gemini"
    assert seen["n_takes"] == 2
    assert seen["num_speakers"] == 3
    assert seen["source_language_code"] == "en"


def test_a_restored_queued_erase_comes_back_as_an_erase(monkeypatch, tmp_path):
    """The two kinds of job share one queue and one job.json, so the re-arm has
    to read the record to know which work to rebuild -- a queued erase started
    as a dub would transcribe a video nobody asked to have dubbed."""
    work = tmp_path / "day" / "clip_erase"
    work.mkdir(parents=True)
    (work / "input.mp4").write_bytes(b"video-bytes")
    job = {"id": "qe111111", "status": "queued", "kind": "erase", "project": "clip",
           "day": "day", "created": "2026-09-09T10:00:00", "work_dir": str(work),
           "area": [660, 800, 0, 608]}
    seen = []
    monkeypatch.setattr(eraser, "run_erase",
                        lambda src, out, area, **kw: seen.append((src, out, area)))

    result = dub_api._erase_target_for(job)(lambda msg: None)
    assert seen == [(str(work / "input.mp4"), str(work / "erased.mp4"), (660, 800, 0, 608))]
    assert result == {"out_path": str(work / "erased.mp4")}


def test_a_perso_cloud_dub_skips_the_local_line(slow_dub, monkeypatch):
    """Perso does the work on its own servers, so a cloud dub waiting behind a
    local one would idle both machines. It starts at once, and its ending must
    not free the seat the local job is still sitting in."""
    gate, ran = slow_dub
    monkeypatch.setattr(launch_api, "current_value", lambda k: "1")
    cloud = []

    def fake_cloud(jid, video_path, out_path, source, language_code, num_speakers, log,
                   tts_model=None, title=None):
        cloud.append(jid)
        return {"out_path": out_path}

    monkeypatch.setattr(dub_api, "_run_cloud_dub", fake_cloud)

    first = _start("로컬.mp4")
    r = client.post(
        "/api/dub/start",
        files={"video": ("클라우드.mp4", b"video-bytes", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    assert r.status_code == 200
    # Never "queued": it starts at once -- so fast here that the fake may
    # already be done by the time the answer is built.
    assert r.json()["status"] in ("running", "done")
    cloud_jid = r.json()["job_id"]
    assert _wait(cloud_jid, ("done",)) == "done"    # finishes while local still runs
    assert cloud == [cloud_jid]
    assert _status(first["job_id"]) == "running"

    # A local job added now still queues -- the cloud job's ending freed nothing.
    third = _start("줄서는쪽.mp4")
    assert _status(third["job_id"]) == "queued"
    gate.set()
    assert _wait(first["job_id"], ("done",)) == "done"
    assert _wait(third["job_id"], ("done",)) == "done"
