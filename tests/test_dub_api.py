import json
import os
import threading
import time

import pytest
from fastapi.testclient import TestClient

import app.api.script as script_api
import app.main as main
from app import engines_status, jobs, perso_client, state
from app.api import _launch as launch_api
from app.api import dub as dub_api
from app.main import app

client = TestClient(app, base_url="http://127.0.0.1")


@pytest.fixture(autouse=True)
def _all_engines_available(monkeypatch):
    """This file predates dub_start's engine-availability preflight (app/main.py) --
    default every engine to "available" so its uploads (none of which are testing
    availability) don't all need to fake it individually. Tests that DO care about
    availability live in tests/test_engines_api.py and override per-test.

    gemma_status/qwen_status are what the preflight actually consults (I2: it
    needs to tell an unreachable Ollama apart from one that's just missing the
    model) -- gemma_available/qwen_available are also patched since GET
    /api/engines still reports those plain booleans.
    """
    monkeypatch.setattr(engines_status, "gemma_available", lambda: True)
    monkeypatch.setattr(engines_status, "hunyuan_available", lambda: True)
    monkeypatch.setattr(engines_status, "qwen_available", lambda: True)
    monkeypatch.setattr(engines_status, "gemma_status", lambda: "available")
    monkeypatch.setattr(engines_status, "hunyuan_status", lambda: "available")
    monkeypatch.setattr(engines_status, "qwen_status", lambda: "available")
    monkeypatch.setattr(engines_status, "gemini_available", lambda: True)
    monkeypatch.setattr(engines_status, "perso_available", lambda: True)
    # Model files live in a kit these tests never build -- the missing-model
    # preflight (409) is exercised in tests/test_dub_start_preflight.py.
    monkeypatch.setattr(launch_api, "missing_models", lambda *a, **kw: [])


def test_dub_run_endpoint_is_gone():
    # /api/dub/run took client-supplied filesystem paths with no validation
    # (arbitrary file overwrite via ffmpeg -y, SSRF via ffmpeg -i). Nothing
    # used it -- the UI posts uploads to /api/dub/start (review S1).
    r = client.post(
        "/api/dub/run",
        json={"video_path": "/v.mp4", "srt_path": "/s.srt", "out_path": "/o.mp4"},
    )
    assert r.status_code in (404, 405)


def test_dub_job_unknown():
    r = client.get("/api/dub/jobs/nope")
    assert r.status_code == 404


def test_index_page_served():
    r = client.get("/")
    assert r.status_code == 200
    assert "PersoDub" in r.text


def test_dub_start_upload(monkeypatch, tmp_path):
    # Fake instead of the real pipeline: actually create one result file
    out_file = tmp_path / "dubbed.mp4"

    def fake_run_dub(**kw):
        out_file.write_bytes(b"FAKEMP4")
        return {"job_id": "x", "out_path": str(out_file), "num_segments": 2}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={
            "video": ("v.mp4", b"video-bytes", "video/mp4"),
            "srt": ("s.srt", b"1\n00:00:00,000 --> 00:00:01,000\nhi\n", "application/x-subrip"),
        },
        data={"language": "English", "language_code": "en"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]

    status = "running"
    for _ in range(100):
        status = client.get(f"/api/dub/jobs/{jid}").json()["status"]
        if status != "running":
            break
        time.sleep(0.02)
    assert status == "done"

    # Download the result file
    rr = client.get(f"/api/dub/result/{jid}")
    assert rr.status_code == 200
    assert rr.content == b"FAKEMP4"


@pytest.mark.parametrize("headers, who", [
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_code"}, "claude_code"),
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop"}, "claude_desktop"),
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop_code"}, "claude_desktop_code"),
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop_codex"}, None),
    ({"X-PersoDub-Client": "claude_code"}, None),    # nobody outside sent it
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "cursor"}, None),   # not one of the words
    ({"X-PersoDub-Outside": "1"}, None),
    ({}, None)])
def test_a_dub_started_by_a_claude_outside_says_which_one_and_one_from_the_app_says_nothing(monkeypatch, headers, who):
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1})
    jid = client.post("/api/dub/start", headers=headers, files={"video": ("v.mp4", b"vid", "video/mp4")},
                      data={"language": "Korean", "language_code": "ko"}).json()["job_id"]
    for record in (state.job_store.get(jid), client.get(f"/api/dub/jobs/{jid}").json(),
                   next(j for j in client.get("/api/dub/jobs").json()["jobs"] if j["id"] == jid)):
        assert record.get("client") == who and ("client" in record) is (who is not None)


def test_dub_start_with_n_takes(monkeypatch):
    # Verify the n_takes form field (Qwen best-of-N selection) reaches the pipeline
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "n_takes": "6"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    assert captured["n_takes"] == 6


def test_dub_start_n_takes_defaults_to_the_quality_the_screen_shows(monkeypatch):
    # Omitting n_takes used to leave it to run_dub's own QWEN_N_TAKES (4)
    # while Settings said "Fast": an agent's Fast dub made four takes per
    # line (0.6.2 full test, F10, 2026-09-16). Unsaved means Fast, so one.
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    assert captured["n_takes"] == 1


def test_dub_start_with_stt_engine(monkeypatch):
    # Verify the stt_engine form field reaches the pipeline
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    monkeypatch.delenv("PERSO_API_KEY", raising=False)
    monkeypatch.delenv("STT_ENGINE", raising=False)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "stt_engine": "perso"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    assert captured["stt_engine"] == "perso"


def test_dub_start_perso_without_pin_rejects_multi_workspace_accounts(monkeypatch):
    # No pinned workspace + several to choose from -> the job would fail AFTER
    # minutes of separation work. The preflight must refuse up front and send
    # the user to Settings.
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    monkeypatch.setattr(launch_api, "list_dubbing_spaces",
                        lambda key: [{"seq": 1, "name": "A"}, {"seq": 2, "name": "B"}])
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "stt_engine": "perso"},
    )
    assert r.status_code == 422
    assert "workspace" in r.json()["detail"]


def test_dub_start_perso_without_pin_allows_single_workspace_accounts(monkeypatch):
    # Exactly one workspace resolves silently in the pipeline -- no refusal.
    def fake_run_dub(**kw):
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    monkeypatch.setattr(launch_api, "list_dubbing_spaces", lambda key: [{"seq": 1, "name": "A"}])
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "stt_engine": "perso"},
    )
    assert r.status_code == 200


def test_dub_start_normalizes_stt_engine_case(monkeypatch):
    # "Perso" (capital P) used to skip both the preflight and the Perso branch
    # and silently run the free local engine. Now it must hit the preflight.
    monkeypatch.setattr(engines_status, "perso_available", lambda: False)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "stt_engine": "Perso"},
    )
    assert r.status_code == 422
    assert "Perso" in r.json()["detail"]


def test_dub_start_rejects_unknown_stt_engine(monkeypatch):
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: None)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "stt_engine": "whisperx"},
    )
    assert r.status_code == 422


def test_dub_start_stt_engine_defaults_to_local_without_key(monkeypatch):
    # Omitting stt_engine with no PERSO_API_KEY configured -> local (None)
    captured = {}
    calls = []

    def fake_run_dub(**kw):
        captured.update(kw)
        calls.append(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    monkeypatch.delenv("PERSO_API_KEY", raising=False)
    monkeypatch.delenv("STT_ENGINE", raising=False)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    )
    assert r.status_code == 200
    _wait_for(calls)  # the job runs on a worker thread; slow runners got here first
    assert captured["stt_engine"] is None


def test_dub_start_with_translate_engine(monkeypatch):
    # Verify the translate_engine form field (gemma|gemini|qwen) reaches the pipeline
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "translate_engine": "gemini"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    assert captured["translate_engine"] == "gemini"


def test_dub_start_translate_engine_blank_means_the_saved_default(monkeypatch):
    # Omitting translate_engine hands run_dub the SAVED default (kit.env via
    # app/setup.py), not None -- run_dub's own fallback is the process env,
    # frozen at launch, so None would let the preflight judge one engine and
    # the job run another (2026-09-04 review).
    monkeypatch.setattr(dub_api.dub_setup, "default_for",
                        lambda stage, _real=dub_api.dub_setup.default_for: "gemma" if stage == "translator" else _real(stage))
    monkeypatch.setattr(engines_status, "gemma_status", lambda: "available")
    monkeypatch.setattr(engines_status, "hunyuan_status", lambda: "available")
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    assert captured["translate_engine"] == "gemma"


def test_dub_start_stt_engine_stays_local_with_key(monkeypatch):
    # Omitting stt_engine while a PERSO_API_KEY IS configured -> still local
    # (None): a saved key alone does not pick Perso (owner, 2026-10-20).
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    monkeypatch.setenv("PERSO_API_KEY", "dummy-for-test")
    monkeypatch.delenv("STT_ENGINE", raising=False)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        # The local path, which this test watches, is asked for by name.
        data={"language": "Korean", "language_code": "ko", "dub_mode": "local"},
    )
    assert r.status_code == 200
    # The job runs on its own thread: wait for it, as the tests above do, or
    # the kwargs are read before the fake has been called (Linux CI).
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    assert captured["stt_engine"] is None


def test_dub_result_srt_finds_auto_translated_file(monkeypatch, tmp_path):
    # run_dub's result dict has no srt_path field -- the endpoint must find
    # "translated.srt" by filename in the same folder as out_path (see
    # app/pipeline.py:_auto_translate_srt, which always writes it there).
    out_file = tmp_path / "dubbed.mp4"
    srt_file = tmp_path / "translated.srt"
    srt_file.write_text("1\n00:00:00,000 --> 00:00:01,000\n안녕하세요\n", encoding="utf-8")

    def fake_run_dub(**kw):
        out_file.write_bytes(b"FAKEMP4")
        return {"job_id": "x", "out_path": str(out_file), "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")})
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    rr = client.get(f"/api/dub/result/{jid}/srt")
    assert rr.status_code == 200
    assert "안녕하세요" in rr.text


def test_dub_result_srt_404_when_missing():
    r = client.get("/api/dub/result/nope/srt")
    assert r.status_code == 404


# --- GET /api/dub/result/{id}/original -------------------------------------

def _start_upload_job(monkeypatch):
    """Start a dub from an uploaded file and wait for it to settle.

    run_dub is faked so no real dubbing runs; it writes its result where the
    real pipeline does (the job's own workspace folder, beside the input.mp4
    dub_start has already saved the upload as).
    """
    def fake_run_dub(**kw):
        with open(kw["out_path"], "wb") as f:
            f.write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")})
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    return jid


def test_original_video_is_served_for_upload_jobs(monkeypatch):
    # An uploaded job can show its original too (only link jobs could before).
    jid = _start_upload_job(monkeypatch)
    r = client.get(f"/api/dub/result/{jid}/original")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("video/")


def test_original_video_is_served_while_the_job_still_runs(monkeypatch):
    # The running screen plays the source video blurred behind the progress
    # card, so the original has to be reachable long before there is a result.
    started = threading.Event()
    release = threading.Event()

    def fake_run_dub(**kw):
        started.set()
        release.wait(5)
        with open(kw["out_path"], "wb") as f:
            f.write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")})
    jid = r.json()["job_id"]
    assert started.wait(2), "fake job never started"
    try:
        assert client.get(f"/api/dub/jobs/{jid}").json()["status"] == "running"
        rr = client.get(f"/api/dub/result/{jid}/original")
        assert rr.status_code == 200
        assert rr.content == b"vid"
    finally:
        release.set()


def test_original_download_stays_link_only(monkeypatch):
    # The "Download original" button is only offered for link jobs -- a file
    # the user uploaded is already on their machine.
    jid = _start_upload_job(monkeypatch)
    r = client.get(f"/api/dub/result/{jid}/original?download=1")
    assert r.status_code == 404


# --- POST /api/dub/jobs/{id}/cancel ----------------------------------------

def test_dub_cancel_unknown_job_404():
    r = client.post("/api/dub/jobs/nope/cancel")
    assert r.status_code == 404


def test_dub_cancel_stops_a_running_job(monkeypatch):
    # Simulate run_dub's own cooperative-cancellation checkpoints (see
    # app/pipeline.py:_check_cancel): poll the cancel_check the endpoint wired
    # up (app/main.py) and raise JobCancelled once it flips true.
    from app.jobs import JobCancelled

    started = threading.Event()

    def fake_run_dub(**kw):
        cancel_check = kw["cancel_check"]
        started.set()
        for _ in range(500):
            if cancel_check():
                raise JobCancelled("cancelled by user")
            time.sleep(0.01)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en"},
    )
    jid = r.json()["job_id"]
    assert started.wait(2), "fake job never started"

    cr = client.post(f"/api/dub/jobs/{jid}/cancel")
    assert cr.status_code == 200
    assert cr.json() == {"job_id": jid, "status": "cancelling"}

    status = "cancelling"
    for _ in range(200):
        status = client.get(f"/api/dub/jobs/{jid}").json()["status"]
        if status not in ("running", "cancelling"):
            break
        time.sleep(0.02)
    assert status == "cancelled"


# --- POST /api/dub/jobs/{id}/retry -----------------------------------------
# "Try again" used to mean downloading the original and uploading it back --
# for a link job, fetching the whole video a second time. The copy in the job's
# folder is right there.

def test_dub_retry_unknown_job_404():
    r = client.post("/api/dub/jobs/nope/retry")
    assert r.status_code == 404


def test_dub_retry_starts_a_new_job_from_the_saved_video(monkeypatch):
    calls = []

    def fake_run_dub(**kw):
        calls.append(kw)
        raise RuntimeError("no dub today")

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "project": "again"},
    ).json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    assert client.get(f"/api/dub/jobs/{jid}").json()["status"] == "error"

    r = client.post(f"/api/dub/jobs/{jid}/retry")
    assert r.status_code == 200
    new_jid = r.json()["job_id"]
    # The answer carries the new job's status as it was read after the thread
    # started; the fake dub fails at once, so a fast runner can see "error"
    # already (macOS CI, 2026-10-13). A new job that ran is what matters.
    assert r.json()["status"] in ("running", "error")
    assert new_jid != jid

    new = client.get(f"/api/dub/jobs/{new_jid}").json()
    assert new["language_code"] == "ko" and new["project"] == "again"
    assert new["from_link"] is False
    # Its own folder, holding its own copy of the video -- the first job's
    # folder is left alone.
    assert new["work_dir"] != client.get(f"/api/dub/jobs/{jid}").json()["work_dir"]
    assert open(os.path.join(new["work_dir"], "input.mp4"), "rb").read() == b"vid"
    # A full re-run, not a redub: nothing is handed in as a ready-made script.
    for _ in range(100):
        if len(calls) > 1:
            break
        time.sleep(0.02)
    assert calls[-1].get("srt_path") is None
    assert calls[-1]["video_path"] == os.path.join(new["work_dir"], "input.mp4")


def test_dub_retry_refuses_a_running_job(monkeypatch):
    started = threading.Event()
    release = threading.Event()

    def fake_run_dub(**kw):
        started.set()
        release.wait(5)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    ).json()["job_id"]
    assert started.wait(2), "fake job never started"
    try:
        r = client.post(f"/api/dub/jobs/{jid}/retry")
        assert r.status_code == 409
        assert r.json()["detail"] == "This project is still running."
    finally:
        release.set()


def test_dub_retry_says_so_when_the_video_is_gone(monkeypatch):
    monkeypatch.setattr(dub_api, "run_dub",
                        lambda **kw: {"job_id": "x", "out_path": kw["out_path"]})
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    ).json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    os.remove(os.path.join(client.get(f"/api/dub/jobs/{jid}").json()["work_dir"], "input.mp4"))
    r = client.post(f"/api/dub/jobs/{jid}/retry")
    assert r.status_code == 409
    assert r.json()["detail"] == "This project's video is no longer on disk."


def test_deleting_a_cancelling_job_is_refused(monkeypatch):
    # The thread only stops at the next stage boundary, so until it does it is
    # still writing into the folder this would pull out from under it.
    started = threading.Event()
    release = threading.Event()

    def fake_run_dub(**kw):
        started.set()
        release.wait(5)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    ).json()["job_id"]
    assert started.wait(2), "fake job never started"
    try:
        assert client.post(f"/api/dub/jobs/{jid}/cancel").json()["status"] == "cancelling"
        r = client.delete(f"/api/dub/jobs/{jid}/workspace")
        assert r.status_code == 409
    finally:
        release.set()


def test_dub_start_surfaces_perso_credit_notice_in_job_status(monkeypatch):
    # run_dub's on_notice callback must reach the job status JSON (GET /api/dub/jobs/{id})
    # so the UI can show the message + recharge link, even while the job is still running.
    def fake_run_dub(**kw):
        kw["on_notice"]({
            "type": "perso_credit_exhausted",
            "message": "Perso credits exhausted — recharge at https://perso.ai/x (falling back to local Whisper for this job)",
            "link": "https://perso.ai/x",
        })
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "stt_engine": "perso"},
    )
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    body = client.get(f"/api/dub/jobs/{jid}").json()
    assert body["notices"] == [{
        "type": "perso_credit_exhausted",
        "message": "Perso credits exhausted — recharge at https://perso.ai/x (falling back to local Whisper for this job)",
        "link": "https://perso.ai/x",
    }]


def test_dub_cancel_finished_job_returns_409(monkeypatch):
    def fake_run_dub(**kw):
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en"},
    )
    jid = r.json()["job_id"]
    status = "running"
    for _ in range(100):
        status = client.get(f"/api/dub/jobs/{jid}").json()["status"]
        if status != "running":
            break
        time.sleep(0.02)
    assert status == "done"

    cr = client.post(f"/api/dub/jobs/{jid}/cancel")
    assert cr.status_code == 409


def test_dub_start_logs_the_video_filename(monkeypatch):
    # Job logs are named job-<id>.log, so without this first line there is no
    # way to tell which video a log file belongs to.
    monkeypatch.setattr(
        dub_api, "run_dub",
        lambda **kw: {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1},
    )
    r = client.post(
        "/api/dub/start",
        files={"video": ("my_movie.mp4", b"video-bytes", "video/mp4")},
        data={"language": "English", "language_code": "en"},
    )
    jid = r.json()["job_id"]
    for _ in range(100):
        j = client.get(f"/api/dub/jobs/{jid}").json()
        if j["status"] != "running":
            break
        time.sleep(0.02)
    assert any("my_movie.mp4" in line for line in j["logs"])


def test_dub_start_passes_source_language_hint(monkeypatch):
    # The UI now has separate source/target language dropdowns; the source
    # code is forwarded to Whisper as a hint instead of relying on
    # auto-detection alone.
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"b", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "source_language_code": "en"},
    )
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    assert captured["source_language_code"] == "en"


def test_dub_start_source_language_hint_absent_is_none(monkeypatch):
    # No source_language_code field at all (Auto-detect) -- the pipeline must
    # receive an explicit None, not a missing kwarg or empty string.
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"b", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    )
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    assert captured["source_language_code"] is None


def test_dub_start_rejects_a_language_code_that_is_not_one():
    """language_code is pasted into the job's folder name (app/main.py _job_dir).
    It reached the path unchecked while every sibling field was validated, so a
    code carrying "../.." walked the job out of the workspace. Refuse it here,
    the way stt_engine is refused, rather than quietly renaming it.
    """
    for hostile in ["../../../../tmp/PWNED", "..", "a/b", "a\\b", "ko ko", "k" * 17]:
        r = client.post(
            "/api/dub/start",
            files={"video": ("v.mp4", b"vid", "video/mp4")},
            data={"language": "Korean", "language_code": hostile},
        )
        assert r.status_code == 422, f"{hostile!r} was accepted"


def test_dub_start_still_takes_the_language_codes_people_use():
    # The guard must not turn away real codes -- BCP-47 tags carry hyphens.
    from app.api.dub import _valid_language_code

    for good in ["ko", "en", "ja", "zh-CN", "pt_BR", "es-419"]:
        assert _valid_language_code(good), good


def test_dub_start_turns_away_a_language_the_chosen_voice_cannot_speak(monkeypatch):
    # Greek is MOSS-TTS-Nano's alone: with Qwen3-TTS the start says which voice
    # to choose instead of failing at the voices (owner, 2026-11-24).
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    data = {"language": "Greek", "language_code": "el", "dub_mode": "local"}
    r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")},
                    data={**data, "tts_engine": "qwen3"})
    assert r.status_code == 422 and "MOSS-TTS-Nano" in r.json()["detail"], r.text
    r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")},
                    data={**data, "tts_engine": "moss"})
    assert r.status_code == 200, r.text


def test_dub_start_turns_away_hunyuan_for_a_language_it_cannot_translate(monkeypatch):
    # Hunyuan has no Greek: named, the start says to choose another translator;
    # as the saved default, the dub goes to ChatGPT (Gemma when downloaded:
    # test_dub_start_without_a_voice_or_translator_takes_what_the_screen_would).
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    greek = {"language": "Greek", "language_code": "el", "dub_mode": "local", "tts_engine": "moss"}

    def post(data):
        return client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")}, data=data)

    r = post({**greek, "translate_engine": "hunyuan"})
    assert r.status_code == 422 and "Hunyuan" in r.json()["detail"], r.text
    real = dub_api.dub_setup.default_for
    monkeypatch.setattr(dub_api.dub_setup, "default_for", lambda stage: "hunyuan" if stage == "translator" else real(stage))
    r = post(greek)
    assert r.status_code == 200, r.text
    assert client.get(f"/api/dub/jobs/{r.json()['job_id']}").json()["translator"] == "chatgpt"
    assert post({**greek, "translate_engine": "chatgpt"}).status_code == 200
    r = post({"language": "Polish", "language_code": "pl", "dub_mode": "local", "tts_engine": "moss",
              "translate_engine": "hunyuan"})
    assert r.status_code != 422, r.text


def test_dub_start_without_a_voice_or_translator_takes_what_the_screen_would(monkeypatch):
    # An agent's dub names neither, mostly: English and Greek go to MOSS-TTS-Nano,
    # Korean to Qwen3-TTS unless MOSS alone is downloaded, a voice saved in
    # Settings stays where it can speak, and a saved Hunyuan gives Greek to
    # Gemma when downloaded (ui/src/voiceForLanguage.mjs; owner, 2026-11-24).
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    here = {"moss-nano", "qwen3-tts", "gemma"}
    monkeypatch.setattr(dub_api, "_downloaded", lambda mid: mid in here)

    def made(code, **extra):
        r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")},
                        data={"language": code, "language_code": code, "dub_mode": "local", **extra})
        assert r.status_code == 200, r.text
        job = client.get(f"/api/dub/jobs/{r.json()['job_id']}").json()
        return job["tts"], job["translator"]

    assert made("en")[0] == "moss"
    assert made("el")[0] == "moss"
    assert made("ko")[0] == "qwen3"
    here.discard("qwen3-tts")
    assert made("ko")[0] == "moss", "MOSS alone: no 4.5 GB before a dub"
    assert made("ko", tts_engine="qwen3")[0] == "qwen3", "named: as named"
    real_default = dub_api.dub_setup.default_for
    monkeypatch.setattr(dub_api.dub_setup, "saved_stages", lambda: ["voice"])
    monkeypatch.setattr(dub_api.dub_setup, "default_for",
                        lambda s: {"voice": "qwen3", "translator": "hunyuan"}.get(s) or real_default(s))
    assert made("en")[0] == "qwen3", "the voice saved in Settings"
    assert made("el") == ("moss", "gemma"), "it cannot speak Greek; nor Hunyuan translate it"
    here.discard("gemma")
    assert made("el")[1] == "chatgpt"


def test_job_record_keeps_the_chosen_source_language(monkeypatch):
    # Only auto-detect leaves a language behind in the result, so a job that was
    # TOLD its source language has to remember what it was told -- the finished
    # screen names the source column from it.
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    told = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "source_language_code": "en"},
    ).json()["job_id"]
    auto = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    ).json()["job_id"]

    assert client.get(f"/api/dub/jobs/{told}").json()["source_lang"] == "en"
    assert client.get(f"/api/dub/jobs/{auto}").json()["source_lang"] is None


def test_result_srt_answers_head(monkeypatch, tmp_path):
    # The Export dialog asks whether this job has subtitles at all. It used to
    # GET the whole file and throw it away; HEAD answers the same question.
    work = tmp_path / "job"
    work.mkdir()
    (work / "translated.srt").write_text("1\n00:00:00,000 --> 00:00:01,000\nhi\n",
                                         encoding="utf-8")

    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": str(work / "dubbed.mp4"), "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    ).json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    assert client.head(f"/api/dub/result/{jid}/srt").status_code == 200


def test_jobs_list_carries_the_finished_job_without_its_logs(monkeypatch):
    # What the Projects sidebar is built from: one row per job, newest first,
    # with just enough to name it -- never the log, which is thousands of lines.
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "project": "listme"},
    ).json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    rows = client.get("/api/dub/jobs").json()["jobs"]
    # Newest first, and this is the only job this test started.
    row = rows[0]
    assert row["id"] == jid
    assert row["status"] == "done"
    assert row["project"] == "listme"
    assert row["language_code"] == "ko"
    assert "logs" not in row
    # Nor the absolute paths: the sidebar addresses a job by id, so shipping
    # the user's home directory in every row would be for nothing.
    assert "work_dir" not in row and "result" not in row


def test_a_finished_job_writes_job_json_next_to_the_video(monkeypatch):
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "project": "onfile"},
    ).json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)

    work = client.get(f"/api/dub/jobs/{jid}").json()["work_dir"]
    # job.json is written atomically at the end of the job thread; on a slow
    # runner the in-memory status can flip to done a beat before the file lands.
    saved = None
    for _ in range(100):
        try:
            with open(os.path.join(work, "job.json"), encoding="utf-8") as f:
                saved = json.load(f)
            if saved["status"] == "done":
                break
        # PermissionError: Windows refuses to open the file while the atomic
        # replace that writes it is still holding it.
        except (FileNotFoundError, PermissionError, json.JSONDecodeError):
            pass
        time.sleep(0.02)
    assert saved["id"] == jid and saved["status"] == "done"
    assert saved["result"]["out_path"].endswith("dubbed.mp4")


def test_starting_the_app_restores_yesterdays_jobs(monkeypatch):
    # The restore hangs off the FastAPI lifespan, not the import: "with
    # TestClient(app)" is the only thing that runs it. Reading job.json at
    # import time would scan whichever workspace was current when the module
    # loaded -- before a test (or the desktop shell) can point WORKSPACE
    # anywhere else -- and Projects would come up empty for the user.
    folder = os.path.join(state.WORKSPACE, "2026-08-26", "yesterday_ko")
    os.makedirs(folder)
    with open(os.path.join(folder, "job.json"), "w", encoding="utf-8") as f:
        json.dump({"id": "restored-1", "status": "done", "project": "yesterday",
                   "day": "2026-08-26", "language_code": "ko",
                   "created": "2026-08-26T10:00:00"}, f)
    # A store of its own, so this asserts on what startup read rather than on
    # jobs other tests in this file left in the shared one.
    monkeypatch.setattr(state, "job_store", jobs.JobStore())

    with TestClient(main.app, base_url="http://127.0.0.1") as c:
        rows = c.get("/api/dub/jobs").json()["jobs"]

    assert [r["id"] for r in rows] == ["restored-1"]
    assert rows[0]["project"] == "yesterday" and rows[0]["status"] == "done"


# --- what a retry runs ON --------------------------------------------------
# Pressing "Try again" has to mean the same run the user would get by starting
# the job by hand: the app's own speech-to-text setting, the target language by
# name, and the same seconds of video.

def _restored_job(tmp_path, **fields):
    """A job as it comes back from job.json after a restart: its folder with the
    video still in it, and only the fields job.json keeps."""
    work = tmp_path / "restored"
    work.mkdir(exist_ok=True)
    (work / "input.mp4").write_bytes(b"vid")
    jid = state.job_store.create()
    state.job_store._update(jid, status="error", work_dir=str(work),
                           project="restored", **fields)
    return jid


def _wait_for(calls, n=1, secs=4):
    for _ in range(int(secs / 0.02)):
        if len(calls) >= n:
            return calls
        time.sleep(0.02)
    raise AssertionError("run_dub was never called")


def test_dub_retry_of_a_restored_job_sends_the_language_name_not_its_code(monkeypatch, tmp_path):
    # A job saved before the name was kept in job.json has only "ko" left, and
    # run_dub's language goes into the translation prompt and to the voice
    # sidecar -- both of which want "Korean".
    calls = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: calls.append(kw))
    jid = _restored_job(tmp_path, language_code="ko")

    assert client.post(f"/api/dub/jobs/{jid}/retry").status_code == 200
    assert _wait_for(calls)[0]["language"] == "Korean"


def test_dub_retry_keeps_the_language_name_the_job_was_saved_with(monkeypatch, tmp_path):
    # And a name that was saved wins over the one the code maps to.
    calls = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: calls.append(kw))
    jid = _restored_job(tmp_path, language_code="pt", language="Brazilian Portuguese")

    assert client.post(f"/api/dub/jobs/{jid}/retry").status_code == 200
    assert _wait_for(calls)[0]["language"] == "Brazilian Portuguese"


def test_dub_retry_uses_the_apps_own_speech_to_text_setting(monkeypatch, tmp_path):
    # Left out, run_dub falls back to local Whisper -- so a Perso job came back
    # transcribed by something else, with nothing on screen to say so.
    calls = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: calls.append(kw))
    monkeypatch.setattr(dub_api, "default_stt_engine", lambda: "perso")
    jid = _restored_job(tmp_path, language_code="ko")

    assert client.post(f"/api/dub/jobs/{jid}/retry").status_code == 200
    assert _wait_for(calls)[0]["stt_engine"] == "perso"


def test_dub_retry_cuts_a_link_job_whose_video_was_never_cut(monkeypatch, tmp_path):
    # A link is downloaded and cut inside the job thread, so a job that died at
    # the cut still holds the whole video -- and its second run would dub every
    # minute the user cut away.
    cuts = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: None)
    monkeypatch.setattr(dub_api, "_cut_video", lambda p, s, e: cuts.append((s, e)))
    jid = _restored_job(tmp_path, language_code="ko", from_link=True,
                        trim={"start": 5, "end": 20}, trim_pending=True)

    r = client.post(f"/api/dub/jobs/{jid}/retry")
    assert r.status_code == 200
    assert cuts == [(5, 20)]
    # And the new job owes no cut, so retrying IT does not cut a second time.
    assert client.get(f"/api/dub/jobs/{r.json()['job_id']}").json()["trim_pending"] is False


def test_dub_retry_does_not_cut_a_video_that_was_already_cut(monkeypatch, tmp_path):
    cuts = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: None)
    monkeypatch.setattr(dub_api, "_cut_video", lambda p, s, e: cuts.append((s, e)))
    jid = _restored_job(tmp_path, language_code="ko",
                        trim={"start": 5, "end": 20}, trim_pending=False)

    assert client.post(f"/api/dub/jobs/{jid}/retry").status_code == 200
    assert cuts == []


def test_dub_retry_of_a_job_saved_before_the_marker_existed_does_not_cut(monkeypatch, tmp_path):
    # Those job.json files have a trim and nothing to say whether it was made.
    # Every one of them was cut (an upload is cut before its record exists, and
    # a link job's cut is the same second as its download), and cutting a cut
    # video again gives the user the wrong seconds -- worse than not cutting.
    cuts = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: None)
    monkeypatch.setattr(dub_api, "_cut_video", lambda p, s, e: cuts.append((s, e)))
    jid = _restored_job(tmp_path, language_code="ko", from_link=True,
                        trim={"start": 5, "end": 20})   # no trim_pending at all

    assert client.post(f"/api/dub/jobs/{jid}/retry").status_code == 200
    assert cuts == []


def _dubbed_job(tmp_path, texts, edits=None, stale=()):
    """A finished job whose script, line manifest and per-line voices are on disk.

    texts are the lines the translation wrote; edits maps a 1-based line number
    to what the user rewrote it as, and stale names the lines whose voice is to
    look older than the script (which is what load_lines reads as "the words
    moved on without it").
    """
    from app.text.srt import build_srt

    work = tmp_path / "dubbed"
    work.mkdir(exist_ok=True)
    (work / "input.mp4").write_bytes(b"vid")
    cues = [{"start": i * 2.0, "end": i * 2.0 + 1.8, "text": t}
            for i, t in enumerate(texts)]
    (work / "translated.srt").write_text(build_srt(cues), encoding="utf-8")
    if edits:
        edited = [dict(c) for c in cues]
        for line, text in edits.items():
            edited[line - 1]["text"] = text
        (work / "edited.srt").write_text(build_srt(edited), encoding="utf-8")
    (work / "lines.json").write_text(json.dumps({
        "language": "Korean",
        "lines": [{"i": i, "speaker": "SPEAKER_00", "start": c["start"], "gain": 1.0}
                  for i, c in enumerate(cues)],
    }), encoding="utf-8")

    script = os.path.getmtime(dub_api.script_path(str(work)))
    for i in range(len(texts)):
        wav = work / ("qwen_line_%d.wav" % i)
        wav.write_bytes(b"")
        # Older than the script means stale; newer means this line's voice was
        # made after the last edit and has nothing to catch up on.
        os.utime(wav, (script, script + (-10 if (i + 1) in stale else 10)))

    jid = state.job_store.create()
    state.job_store._update(jid, status="done", work_dir=str(work), project="dubbed",
                           language_code="ko", language="Korean",
                           result={"out_path": str(work / "dubbed.mp4")})
    return jid


def test_stale_voices_remakes_nothing_when_every_voice_is_current(monkeypatch, tmp_path):
    said, built = [], []
    monkeypatch.setattr(script_api, "resynth_one_line",
                        lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: built.append(a))
    jid = _dubbed_job(tmp_path, ["one", "two", "three"])

    r = client.post(f"/api/dub/jobs/{jid}/voices/stale")
    assert r.status_code == 200
    assert r.json() == {"remade": [], "skipped": 3}
    # Nothing was spoken, so there is nothing to rebuild around either.
    assert said == [] and built == []


def test_stale_voices_remakes_only_the_rewritten_lines_and_rebuilds_once(monkeypatch, tmp_path):
    said, built = [], []
    monkeypatch.setattr(script_api, "resynth_one_line",
                        lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: built.append(a))
    # Lines 1 and 3 were rewritten and their voices have not caught up; line 2
    # is untouched, and line 4 was rewritten but already respoken since.
    jid = _dubbed_job(tmp_path, ["one", "two", "three", "four"],
                      edits={1: "ONE", 3: "THREE", 4: "FOUR"}, stale=(1, 3))

    r = client.post(f"/api/dub/jobs/{jid}/voices/stale")
    assert r.status_code == 200
    assert r.json() == {"remade": [1, 3], "skipped": 2}
    # The words handed to the synthesizer are the rewritten ones, not the old.
    assert [a[2] for a in said] == ["ONE", "THREE"]
    assert [a[1]["i"] for a in said] == [0, 2]
    assert len(built) == 1


# "Read it all again": every line spoken again in place, the video rebuilt once.
# Only the lines whose words changed could be remade before, so with none
# changed the Dub Agent had nothing to do (Windows test F18, 2026-10-11).
def test_all_voices_remakes_every_line_with_words_and_rebuilds_once(monkeypatch, tmp_path):
    said, built = [], []
    monkeypatch.setattr(script_api, "resynth_one_line",
                        lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: built.append(a))
    # Nothing rewritten, every voice current; line 3 was left untranslated.
    jid = _dubbed_job(tmp_path, ["one", "two", "", "four"])

    r = client.post(f"/api/dub/jobs/{jid}/voices/all")
    assert r.status_code == 200
    assert r.json() == {"remade": [1, 2, 4], "skipped": 1}
    assert [a[2] for a in said] == ["one", "two", "four"]
    assert len(built) == 1


def test_all_voices_refuses_a_job_that_is_still_running(tmp_path):
    jid = _dubbed_job(tmp_path, ["one"])
    state.job_store._update(jid, status="running")
    assert client.post(f"/api/dub/jobs/{jid}/voices/all").status_code == 409


# A sweep that stops part-way (the voice engine taken by a dub) had already
# marked its first lines up to date, but never rebuilt: the video kept their old
# voices and nothing counted them as changed any more (final review, 2026-10-12).
def test_a_sweep_that_stops_part_way_still_rebuilds_with_the_lines_it_made(monkeypatch, tmp_path):
    from app.engines.base import VoiceEngineDown
    built = []

    def say(work, entry, text, language):
        if text == "two":
            raise VoiceEngineDown("taken")
        return "made.wav"

    monkeypatch.setattr(script_api, "resynth_one_line", say)
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: built.append(a))
    monkeypatch.setattr(script_api, "dub_in_progress", lambda: True)
    jid = _dubbed_job(tmp_path, ["one", "two", "three"])

    r = client.post(f"/api/dub/jobs/{jid}/voices/all")
    assert r.status_code == 503
    assert len(built) == 1


# Two remakes of one project at once wrote the same line files and the same
# finished video together; the second is turned away while the first runs.
def test_a_second_remake_of_the_same_project_waits_its_turn(monkeypatch, tmp_path):
    monkeypatch.setattr(script_api, "resynth_one_line", lambda *a: "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: None)
    # A rewritten line, so each of the three has work to do.
    jid = _dubbed_job(tmp_path, ["one"], edits={1: "ONE"}, stale=(1,))
    script_api._remaking.add(jid)
    try:
        for path in ("voices/all", "voices/stale", "script/1/voice"):
            r = client.post(f"/api/dub/jobs/{jid}/{path}")
            assert r.status_code == 409, path
            assert "being remade" in r.json()["detail"]
    finally:
        script_api._remaking.discard(jid)
    assert client.post(f"/api/dub/jobs/{jid}/voices/all").status_code == 200


def test_stale_voices_refuses_a_job_that_is_still_running(tmp_path):
    jid = _dubbed_job(tmp_path, ["one"], edits={1: "ONE"}, stale=(1,))
    state.job_store._update(jid, status="running")

    r = client.post(f"/api/dub/jobs/{jid}/voices/stale")
    assert r.status_code == 409


def test_stale_voices_speaks_a_line_written_in_after_it_was_left_untranslated(monkeypatch, tmp_path):
    # The translator left line 2 empty, so the dub made no voice for it. Once
    # someone writes it, it is waiting for a voice like any rewritten line --
    # there is no wav to be older than the script, and the sweep passed it by.
    said, built = [], []
    monkeypatch.setattr(script_api, "resynth_one_line",
                        lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: built.append(a))
    jid = _dubbed_job(tmp_path, ["one", "", "three"], edits={2: "TWO"})
    os.remove(tmp_path / "dubbed" / "qwen_line_1.wav")

    r = client.post(f"/api/dub/jobs/{jid}/voices/stale")
    assert r.json() == {"remade": [2], "skipped": 2}
    assert [a[2] for a in said] == ["TWO"]


def test_one_line_voice_refuses_a_line_with_no_words(monkeypatch, tmp_path):
    # An untranslated line stays silent until it is written; the engine asked
    # to speak nothing gives back noise, not silence.
    said = []
    monkeypatch.setattr(script_api, "resynth_one_line", lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: None)
    jid = _dubbed_job(tmp_path, ["one", ""])

    r = client.post(f"/api/dub/jobs/{jid}/script/2/voice")
    assert r.status_code == 422
    assert "no words" in r.json()["detail"]
    assert said == []


def test_one_line_voice_still_speaks_that_line_and_rebuilds(monkeypatch, tmp_path):
    # The sweep above and this share a helper now -- one line still goes
    # through, words and all.
    said, built = [], []
    monkeypatch.setattr(script_api, "resynth_one_line",
                        lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: built.append(a))
    jid = _dubbed_job(tmp_path, ["one", "two"], edits={2: "TWO"})

    r = client.post(f"/api/dub/jobs/{jid}/script/2/voice")
    assert r.status_code == 200 and r.json() == {"line": 2, "ok": True}
    assert [a[2] for a in said] == ["TWO"]
    assert len(built) == 1


def test_an_edit_and_a_remade_voice_leave_a_line_in_the_jobs_file_without_words(monkeypatch, tmp_path):
    # Both were in no job file, only an HTTP line (Mac D, 2026-11-29).
    monkeypatch.setattr(script_api, "resynth_one_line", lambda *a: "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: None)
    jid = _dubbed_job(tmp_path, ["one", "two"])
    assert client.post(f"/api/dub/jobs/{jid}/script/2", json={"text": "비밀 문장"}).status_code == 200
    assert client.post(f"/api/dub/jobs/{jid}/script/2/voice").status_code == 200
    assert client.post(f"/api/dub/jobs/{jid}/voices/all").status_code == 200
    with open(os.path.join(state.job_store.log_dir, "job-%s.log" % jid), encoding="utf-8") as f:
        text = f.read()
    assert "SCRIPT EDIT line 2" in text and "VOICE REMADE line 2, video rebuilt (" in text
    assert "VOICES REMADE 2 of 2 lines, video rebuilt (" in text
    assert "비밀" not in text


def test_a_line_an_assistants_tool_rewrote_is_noted_in_the_jobs_file_by_its_number(tmp_path):
    # G46 (Windows, 2026-12-21): the tool writes the line into the job's folder itself, so it tells the job's file here.
    jid = _dubbed_job(tmp_path, ["one", "two"])
    assert client.post(f"/api/dub/jobs/{jid}/script/1/noted").json() == {"ok": True}
    assert client.post("/api/dub/jobs/nosuchjob/script/1/noted").status_code == 404
    with open(os.path.join(state.job_store.log_dir, "job-%s.log" % jid), encoding="utf-8") as f:
        assert f.read().count("SCRIPT EDIT line 1") == 1


# --- what a job was made with ----------------------------------------------
# The four engine choices are saved on the job (app/jobs.py SAVED_FIELDS) so a
# finished job can say what made it months later, and so "Try again" repeats
# the same choices instead of whatever the app's defaults are that day.

def _start_and_settle(monkeypatch, **form):
    # A pinned Perso workspace, so asking for Perso gets past the preflight.
    monkeypatch.setenv("PERSO_SPACE_SEQ", "1")
    monkeypatch.setattr(dub_api, "run_dub",
                        lambda **kw: {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1})
    data = {"language": "Korean", "language_code": "ko"}
    data.update(form)
    r = client.post("/api/dub/start", files={"video": ("v.mp4", b"vid", "video/mp4")}, data=data)
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        if client.get(f"/api/dub/jobs/{jid}").json()["status"] != "running":
            break
        time.sleep(0.02)
    return jid


def test_dub_start_records_the_engines_the_job_was_made_with(monkeypatch, tmp_path):
    jid = _start_and_settle(monkeypatch, stt_engine="perso", translate_engine="gemini", n_takes="4")

    job = client.get(f"/api/dub/jobs/{jid}").json()
    assert job["stt_engine"] == "perso"
    assert job["translator"] == "gemini"
    # ...and the model it translates with, which the screen names (B16).
    from app.config import GEMINI_MODEL
    assert job["translator_model"] == GEMINI_MODEL
    assert job["tts"] == "qwen3"
    assert job["quality"] == 4

    # And they are in the file beside the video, so a restart still knows them.
    # The run wrapper may still be writing that file when the status has already
    # settled, and Windows refuses a read while it is (the CI runner, 2026-10-14).
    path = os.path.join(state.job_store.get(jid)["work_dir"], "job.json")
    for _ in range(200):
        try:
            with open(path, encoding="utf-8") as f:
                saved = json.load(f)
            break
        except (PermissionError, FileNotFoundError, json.JSONDecodeError):
            time.sleep(0.01)
    else:
        raise AssertionError("job.json never became readable")
    assert saved["stt_engine"] == "perso" and saved["translator"] == "gemini"
    assert saved["translator_model"] == GEMINI_MODEL
    assert saved["tts"] == "qwen3" and saved["quality"] == 4


def test_dub_start_records_the_omnivoice_voice_it_was_asked_for(monkeypatch):
    # The remade lines and Try again read it back to pick the same engine.
    jid = _start_and_settle(monkeypatch, translate_engine="gemini", tts_engine="omnivoice")
    assert client.get(f"/api/dub/jobs/{jid}").json()["tts"] == "omnivoice"


def test_dub_start_records_what_the_defaults_resolved_to_not_the_blank(monkeypatch):
    # The form left every choice out, so what is saved has to be the answer the
    # app gave -- otherwise the finished screen has nothing to show.
    monkeypatch.setattr(dub_api, "default_stt_engine", lambda: "")
    jid = _start_and_settle(monkeypatch)

    job = client.get(f"/api/dub/jobs/{jid}").json()
    assert job["stt_engine"] == "whisper"          # local Whisper, named
    assert job["translator"] == dub_api.dub_setup.default_for("translator")
    # The quality in force, not the engine's own count (2026-09-17).
    assert job["quality"] == dub_api.dub_setup.default_n_takes()


def test_dub_start_names_the_local_engine_whisper_however_it_was_asked_for(monkeypatch):
    jid = _start_and_settle(monkeypatch, stt_engine="local")
    assert client.get(f"/api/dub/jobs/{jid}").json()["stt_engine"] == "whisper"


def test_the_jobs_list_carries_the_engines_too(monkeypatch):
    # The Projects rows show them, and none of the four is a secret.
    jid = _start_and_settle(monkeypatch, stt_engine="perso", n_takes="1")
    row = next(r for r in client.get("/api/dub/jobs").json()["jobs"] if r["id"] == jid)
    assert row["stt_engine"] == "perso" and row["tts"] == "qwen3" and row["quality"] == 1
    assert "work_dir" not in row


def test_dub_retry_repeats_the_first_runs_engines(monkeypatch, tmp_path):
    # Not today's defaults: a Perso job that failed used to come back
    # transcribed by local Whisper with nothing on screen to say the choice
    # had changed.
    calls = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: calls.append(kw))
    monkeypatch.setattr(dub_api, "default_stt_engine", lambda: "")
    jid = _restored_job(tmp_path, language_code="ko", stt_engine="perso",
                        translator="gemini", translator_model="gemini-1.5-pro", tts="qwen3", quality=4)

    r = client.post(f"/api/dub/jobs/{jid}/retry")
    assert r.status_code == 200
    kw = _wait_for(calls)[0]
    assert kw["stt_engine"] == "perso"
    assert kw["translate_engine"] == "gemini"
    assert kw["n_takes"] == 4
    # ...and the new job carries them, so its own finished screen says the same.
    new = client.get(f"/api/dub/jobs/{r.json()['job_id']}").json()
    assert new["stt_engine"] == "perso" and new["translator"] == "gemini" and new["quality"] == 4
    # Translated again today, so with today's model of that translator.
    from app.config import GEMINI_MODEL
    assert new["translator_model"] == GEMINI_MODEL


def test_dub_retry_of_a_job_saved_before_the_engines_were_kept(monkeypatch, tmp_path):
    # Nothing to inherit, so the app's own setting decides -- and the new job
    # records what that turned out to be.
    calls = []
    monkeypatch.setattr(dub_api, "run_dub", lambda **kw: calls.append(kw))
    monkeypatch.setattr(dub_api, "default_stt_engine", lambda: "perso")
    jid = _restored_job(tmp_path, language_code="ko")

    r = client.post(f"/api/dub/jobs/{jid}/retry")
    assert r.status_code == 200
    assert _wait_for(calls)[0]["stt_engine"] == "perso"
    assert client.get(f"/api/dub/jobs/{r.json()['job_id']}").json()["stt_engine"] == "perso"


def test_dub_start_sep_engine_perso_forwarded(monkeypatch):
    # The sep_engine form field must reach the pipeline and the job record
    # (the record is what "Try again" replays months later).
    captured = {}

    def fake_run_dub(**kw):
        captured.update(kw)
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "sep_engine": "perso"},
    )
    assert r.status_code == 200
    jid = r.json()["job_id"]
    for _ in range(100):
        job = client.get(f"/api/dub/jobs/{jid}").json()
        if job["status"] != "running":
            break
        time.sleep(0.02)
    assert captured["sep_engine"] == "perso"
    assert job["separation"] == "perso"


def test_dub_start_sep_engine_defaults_to_demucs(monkeypatch):
    def fake_run_dub(**kw):
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko"},
    )
    assert r.status_code == 200
    job = client.get(f"/api/dub/jobs/{r.json()['job_id']}").json()
    assert job["separation"] == "demucs"


def test_dub_start_sep_engine_unknown_is_422():
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "sep_engine": "container"},
    )
    assert r.status_code == 422


def test_dub_start_sep_perso_without_key_is_422(monkeypatch):
    monkeypatch.setattr(engines_status, "perso_available", lambda: False)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "sep_engine": "perso"},
    )
    assert r.status_code == 422
    assert "Perso separation" in r.json()["detail"]


class _FakeCloudClient:
    """Stands in for PersoClient in cloud-dub tests: writes the "dubbed" file
    the way the real dub_video does, and records what it was asked."""
    calls = []
    # The project Perso would answer the translate request with: handed to
    # on_project as the real dub_video does, before the wait.
    project_seq = None

    def __init__(self, *a, **kw):
        self.cancel_check = None

    def dub_video(self, video_path, out_path, source_code, target_code, num_speakers=None, space_seq=None, log=None,
                  tts_model=None, title=None, on_project=None):
        if self.project_seq and on_project:
            on_project(self.project_seq, 600001)
        _FakeCloudClient.calls.append({
            "video": video_path, "out": out_path, "source": source_code,
            "target": target_code, "speakers": num_speakers, "tts_model": tts_model, "title": title,
        })
        with open(out_path, "wb") as f:
            f.write(b"CLOUDMP4")
        return out_path


def _wait_done(jid):
    for _ in range(200):
        j = client.get(f"/api/dub/jobs/{jid}").json()
        if j["status"] != "running":
            return j
        time.sleep(0.02)
    return j


def test_dub_start_cloud_mode_skips_local_pipeline(monkeypatch):
    _FakeCloudClient.calls = []
    monkeypatch.setattr(perso_client, "PersoClient", _FakeCloudClient)

    def never(**kw):
        raise AssertionError("run_dub must not run in cloud mode")

    monkeypatch.setattr(dub_api, "run_dub", never)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en",
              "source_language_code": "ko", "dub_mode": "perso", "num_speakers": "2"},
    )
    assert r.status_code == 200
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "done"
    assert j["dub_mode"] == "perso"
    call = _FakeCloudClient.calls[0]
    assert call["target"] == "en" and call["source"] == "ko" and call["speakers"] == 2
    # Nobody chose a voice model: LINNET_4_LITE, which English has, and the job says so.
    assert call["tts_model"] == "LINNET_4_LITE" and j["perso_model"] == "LINNET_4_LITE"
    # Named on Perso's workspace as the project is here, not "input".
    assert call["title"] == "v"
    # and the finished file is the cloud one
    rr = client.get(f"/api/dub/result/{j['id']}")
    assert rr.content == b"CLOUDMP4"


class _FreePlanCloudClient(_FakeCloudClient):
    """A workspace on Perso's Free plan, as describe_workspace reads it."""
    def describe_workspace(self):
        return {"seq": 1, "name": "me", "tier": "Free", "credits": 60}


def test_a_free_plan_cloud_dub_nobody_chose_a_model_for_is_made_with_linnet_4(monkeypatch):
    # Perso refuses LINNET_4_LITE on a Free plan (VT40314, 2026-11-18), so the
    # plan's default is LINNET_4, and the job says the model it was made with.
    _FakeCloudClient.calls = []
    monkeypatch.setattr(perso_client, "PersoClient", _FreePlanCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    assert r.status_code == 200
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "done"
    assert _FakeCloudClient.calls[0]["tts_model"] == "LINNET_4" and j["perso_model"] == "LINNET_4"


def test_a_model_chosen_on_a_free_plan_is_never_swapped(monkeypatch):
    _FakeCloudClient.calls = []
    monkeypatch.setattr(perso_client, "PersoClient", _FreePlanCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso",
              "perso_model": "LINNET_4_LITE"},
    )
    assert r.status_code == 200
    j = _wait_done(r.json()["job_id"])
    assert _FakeCloudClient.calls[0]["tts_model"] == "LINNET_4_LITE" and j["perso_model"] == "LINNET_4_LITE"


def test_a_blank_model_is_nobody_choosing_one(monkeypatch):
    # Whitespace (an agent passing " ") is no pick: the run takes the plan's
    # default, never " ".
    _FakeCloudClient.calls = []
    monkeypatch.setattr(perso_client, "PersoClient", _FreePlanCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso", "perso_model": "  "},
    )
    assert r.status_code == 200
    j = _wait_done(r.json()["job_id"])
    assert _FakeCloudClient.calls[0]["tts_model"] == "LINNET_4" and j["perso_model"] == "LINNET_4"


def test_dub_start_cloud_mode_unknown_value_is_422():
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "dub_mode": "banana"},
    )
    assert r.status_code == 422


def test_dub_start_cloud_mode_without_key_is_422(monkeypatch):
    monkeypatch.setattr(engines_status, "perso_available", lambda: False)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "dub_mode": "perso"},
    )
    assert r.status_code == 422
    assert "Perso" in r.json()["detail"]


def test_dub_start_cloud_mode_credit_exhaustion_fails_with_notice(monkeypatch):
    from app.perso_client import PersoCreditExhaustedError

    class BrokeClient(_FakeCloudClient):
        def dub_video(self, *a, **kw):
            raise PersoCreditExhaustedError()

    monkeypatch.setattr(perso_client, "PersoClient", BrokeClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    assert r.status_code == 200
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "error"
    notices = client.get(f"/api/dub/jobs/{j['id']}").json().get("notices") or []
    assert any(n.get("type") == "perso_credit_exhausted" for n in notices)


class _ScriptedCloudClient(_FakeCloudClient):
    """Cloud fake that also carries a project seq and serves its script."""

    project_seq = 400001

    def get_project_script(self, project_seq, space_seq=None):
        assert project_seq == 400001
        return {"sentences": [
            {"seq": 1, "originalText": "안녕", "translatedText": "Hi there",
             "offsetMs": 270, "durationMs": 5940, "speakerOrderIndex": 1,
             "audioUrl": "/perso-storage/a1.wav"},
            {"seq": 2, "originalText": "잘 가", "translatedText": "Bye now",
             "offsetMs": 6500, "durationMs": 900, "speakerOrderIndex": 2,
             "audioUrl": "/perso-storage/a2.wav"},
        ], "speakers": [{"speakerOrderIndex": 1}, {"speakerOrderIndex": 2}]}


def test_cloud_job_keeps_its_project_and_serves_the_perso_script(monkeypatch):
    monkeypatch.setattr(perso_client, "PersoClient", _ScriptedCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    assert r.status_code == 200
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "done"
    assert j["perso_project_seq"] == 400001
    assert j["perso_space_seq"] == 600001

    rs = client.get(f"/api/dub/jobs/{j['id']}/script")
    assert rs.status_code == 200
    body = rs.json()
    # Read-only for now: editing Perso lines is the next stage's work.
    assert body["readonly"] is True
    lines = body["lines"]
    assert [l["text"] for l in lines] == ["Hi there", "Bye now"]
    assert lines[0]["source"] == "안녕"
    assert lines[0]["start"] == 0.27 and lines[0]["end"] == 6.21
    assert lines[0]["line"] == 1 and lines[1]["speaker"] == 2


def test_a_cloud_job_keeps_its_project_from_the_moment_perso_takes_it(monkeypatch):
    """Stored before the wait, not after the download: a download that failed
    lost the project the result was in (Windows, 2026-10-27)."""
    from app.perso_client import PersoUnavailableError
    seen = {}

    class DownloadFails(_FakeCloudClient):
        project_seq = 400002

        def dub_video(self, *a, on_project=None, **kw):
            on_project(self.project_seq, 600001)
            # Already in job.json while Perso is still dubbing.
            jid = next(j["id"] for j in state.job_store.all() if j.get("perso_project_seq") == 400002)
            with open(os.path.join(state.job_store.get(jid)["work_dir"], "job.json"), encoding="utf-8") as f:
                seen.update(json.load(f))
            raise PersoUnavailableError("Perso server error (HTTP 503)")

    monkeypatch.setattr(perso_client, "PersoClient", DownloadFails)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "error"
    assert (j["perso_project_seq"], j["perso_space_seq"]) == (400002, 600001)
    assert (seen["perso_project_seq"], seen["perso_space_seq"]) == (400002, 600001)

def test_a_cloud_jobs_script_is_read_in_the_jobs_own_workspace(monkeypatch):
    """A key with several workspaces and none picked cannot make a client by
    itself; the dubbing's script is still read, in the workspace it was made
    in (owner's Mac, 2026-12-03: "this project has no script")."""
    monkeypatch.setattr(perso_client, "PersoClient", _ScriptedCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])
    made_in = []

    class NothingPicked(_ScriptedCloudClient):
        def __init__(self, space_seq=None):
            if space_seq is None:
                raise ValueError("This Perso API key can use several workspaces")
            made_in.append(space_seq)

    monkeypatch.setattr(perso_client, "PersoClient", NothingPicked)
    rs = client.get(f"/api/dub/jobs/{j['id']}/script")
    assert rs.status_code == 200
    assert [l["text"] for l in rs.json()["lines"]] == ["Hi there", "Bye now"]
    assert made_in == [600001]


def test_a_cloud_jobs_script_is_kept_beside_the_video_and_shown_when_perso_cannot_be_asked(monkeypatch):
    monkeypatch.setattr(perso_client, "PersoClient", _ScriptedCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])

    class Offline(_ScriptedCloudClient):
        def get_project_script(self, project_seq, space_seq=None):
            raise OSError("no network")

    monkeypatch.setattr(perso_client, "PersoClient", Offline)
    rs = client.get(f"/api/dub/jobs/{j['id']}/script")
    assert rs.status_code == 200
    body = rs.json()
    assert [(l["source"], l["text"]) for l in body["lines"]] == [("안녕", "Hi there"), ("잘 가", "Bye now")]
    # Read only, said so, and nothing of Perso's is offered.
    assert body["readonly"] is True and "saved on this computer" in body["saved_copy"]
    assert body["perso_edit"]["available"] is False
    # With no copy the page is told why, not that there is no script.
    os.remove(os.path.join(os.path.dirname(j["result"]["out_path"]), "perso_script.json"))
    rs = client.get(f"/api/dub/jobs/{j['id']}/script")
    assert rs.status_code == 503 and "Could not reach Perso" in rs.json()["detail"]



def test_a_free_plan_cloud_job_ends_on_perso_with_its_project_and_no_failure(monkeypatch):
    """Perso dubbed it and will not hand a free-plan workspace the video:
    done on Perso, not failed, and the project kept for Open in Perso."""
    from app.perso_client import PersoFreePlanError

    class FreePlan(_FakeCloudClient):
        project_seq = 400002

        def dub_video(self, *a, on_project=None, **kw):
            on_project(self.project_seq, 600001)
            raise PersoFreePlanError("Perso does not let a free-plan workspace download the result")

    monkeypatch.setattr(perso_client, "PersoClient", FreePlan)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "on_perso"
    assert (j["perso_project_seq"], j["perso_space_seq"]) == (400002, 600001)
    assert not j.get("error") and not j.get("notices")
    assert any("done on Perso" in line for line in j["logs"])
    # job.json lands a beat after the in-memory status flips (the same wait as
    # test_a_finished_job_writes_job_json_next_to_the_video; a Windows runner
    # read "running" off the file, 2026-10-28).
    saved = None
    for _ in range(100):
        try:
            with open(os.path.join(state.job_store.get(j["id"])["work_dir"], "job.json"), encoding="utf-8") as f:
                saved = json.load(f)
            if saved["status"] == "on_perso":
                break
        except (FileNotFoundError, PermissionError, json.JSONDecodeError):
            pass
        time.sleep(0.02)
    assert saved["status"] == "on_perso"
    assert client.post(f"/api/dub/jobs/{j['id']}/cancel").status_code == 409


def test_cloud_job_without_a_recorded_project_404s_the_script(monkeypatch):
    monkeypatch.setattr(perso_client, "PersoClient", _FakeCloudClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])
    assert client.get(f"/api/dub/jobs/{j['id']}/script").status_code == 404


def test_perso_speaker_change_maps_the_line_and_verifies(monkeypatch):
    class SpeakerClient(_ScriptedCloudClient):
        added = []

        def add_speaker_from_sentence(self, project_seq, sentence_seq, space_seq=None):
            SpeakerClient.added.append((project_seq, sentence_seq))
            return {"ok": True}

        def get_project_script(self, project_seq, space_seq=None):
            script = super().get_project_script(project_seq, space_seq)
            if SpeakerClient.added:
                # after the write, the second line carries a fresh speaker
                script["sentences"][1]["speakerOrderIndex"] = 9
            return script

    SpeakerClient.added = []
    monkeypatch.setattr(perso_client, "PersoClient", SpeakerClient)
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])

    rs = client.post(f"/api/dub/jobs/{j['id']}/perso/speaker", json={"line": 2})
    assert rs.status_code == 200
    assert rs.json() == {"line": 2, "old_speaker": 2, "new_speaker": 9}
    # the write targeted line 2's own sentence seq
    assert SpeakerClient.added == [(400001, 2)]

    # a local job refuses: only Perso dubs have server-side speakers
    r2 = client.post("/api/dub/jobs/nope/perso/speaker", json={"line": 1})
    assert r2.status_code == 404


def test_a_free_plan_dubbing_that_came_home_is_read_only_for_good_and_says_so(monkeypatch):
    # The video plays; the parts cannot be fetched (Perso refuses a free-plan
    # workspace's downloads), so the script says so first and the fetch is
    # refused before Perso is asked (owner, 2026-11-09).
    class FreePlanHome(_ScriptedCloudClient):
        def dub_video(self, *a, **kw):
            self.free_plan = True
            return super().dub_video(*a, **kw)

    monkeypatch.setattr(perso_client, "PersoClient", FreePlanHome)
    asked = []
    monkeypatch.setattr(script_api.perso_materialize, "materialize", lambda *a, **kw: asked.append(a))
    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])
    assert j["status"] == "done" and j["free_plan"] is True
    body = client.get(f"/api/dub/jobs/{j['id']}/script").json()
    assert body["readonly"] is True and body["free_plan"] is True
    rm = client.post(f"/api/dub/jobs/{j['id']}/perso/materialize")
    assert rm.status_code == 409
    assert rm.json()["detail"] == "A free plan cannot edit this dubbing, and it cannot be downloaded."
    assert asked == []


def test_materialize_turns_a_perso_dub_editable(monkeypatch, tmp_path):
    monkeypatch.setattr(perso_client, "PersoClient", _ScriptedCloudClient)

    def fake_materialize(pc, seq, work_dir, language, **kw):
        assert seq == 400001
        with open(os.path.join(work_dir, "translated.srt"), "w", encoding="utf-8") as f:
            f.write("1\n00:00:00,270 --> 00:00:06,210\nHi there\n")
        with open(os.path.join(work_dir, "original.srt"), "w", encoding="utf-8") as f:
            f.write("1\n00:00:00,270 --> 00:00:06,210\n안녕\n")
        return {"lines": 1, "speakers": 1}

    monkeypatch.setattr(script_api.perso_materialize, "materialize", fake_materialize)

    r = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "English", "language_code": "en", "dub_mode": "perso"},
    )
    j = _wait_done(r.json()["job_id"])
    # before: the live, read-only mirror
    assert client.get(f"/api/dub/jobs/{j['id']}/script").json()["readonly"] is True

    rm = client.post(f"/api/dub/jobs/{j['id']}/perso/materialize")
    assert rm.status_code == 200
    assert rm.json()["lines"] == 1

    # after: served from the local files, editable like any other job
    body = client.get(f"/api/dub/jobs/{j['id']}/script").json()
    assert body.get("readonly") is None
    assert body["lines"][0]["text"] == "Hi there"
    assert body["lines"][0]["source"] == "안녕"


def test_a_project_named_after_the_file_loses_its_extension(monkeypatch):
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    jid = client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "project": "trump_template_org.mp4"},
    ).json()["job_id"]
    assert client.get(f"/api/dub/jobs/{jid}").json()["project"] == "trump_template_org"

# --- the name a project is shown under -------------------------------------
# A link brings its own title, long enough to fill the top bar and to be cut
# off in the Projects list; a file brings whatever it was called. The folder
# keeps the name it was made with -- the files inside it are already there --
# and the screen shows a name of the user's own (user, 2026-09-10).

def _one_job(monkeypatch, project="clip10"):
    def fake_run_dub(**kw):
        open(kw["out_path"], "wb").write(b"FAKEMP4")
        return {"job_id": "x", "out_path": kw["out_path"], "num_segments": 1}

    monkeypatch.setattr(dub_api, "run_dub", fake_run_dub)
    return client.post(
        "/api/dub/start",
        files={"video": ("v.mp4", b"vid", "video/mp4")},
        data={"language": "Korean", "language_code": "ko", "project": project},
    ).json()["job_id"]


def test_a_project_can_be_renamed_without_moving_its_folder(monkeypatch):
    jid = _one_job(monkeypatch)
    before = client.get(f"/api/dub/jobs/{jid}").json()
    r = client.post(f"/api/dub/jobs/{jid}/title", json={"title": "  마이클 잭슨 Beat It  "})
    assert r.status_code == 200, r.text
    after = client.get(f"/api/dub/jobs/{jid}").json()
    assert after["title"] == "마이클 잭슨 Beat It", "trimmed, and kept"
    assert after["project"] == before["project"], "the folder's name never moves"
    assert after["work_dir"] == before["work_dir"]


def test_an_empty_name_puts_the_folder_name_back(monkeypatch):
    jid = _one_job(monkeypatch, project="clip10")
    client.post(f"/api/dub/jobs/{jid}/title", json={"title": "something"})
    client.post(f"/api/dub/jobs/{jid}/title", json={"title": "   "})
    assert client.get(f"/api/dub/jobs/{jid}").json().get("title", "") == ""


def test_a_very_long_name_is_cut_and_a_missing_job_is_404(monkeypatch):
    jid = _one_job(monkeypatch)
    client.post(f"/api/dub/jobs/{jid}/title", json={"title": "가" * 300})
    assert len(client.get(f"/api/dub/jobs/{jid}").json()["title"]) == 80
    assert client.post("/api/dub/jobs/nope/title", json={"title": "x"}).status_code == 404


# --- remaking one voice on a Perso result, and on a busy machine -------------

def test_one_line_voice_speaks_in_the_engines_own_language_name(monkeypatch, tmp_path):
    # A Perso result made editable carries Perso's name for the language,
    # "English (US)". The voice engine knows only "English" and refused the
    # remake with "Unsupported languages" (0.6.2 full test, D5, 2026-09-16).
    said = []
    monkeypatch.setattr(script_api, "resynth_one_line", lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: None)
    jid = _dubbed_job(tmp_path, ["one"], edits={1: "ONE"})
    work = state.job_store.get(jid)["work_dir"]
    state.job_store._update(jid, language_code="en-US", language="English (US)")
    manifest = os.path.join(work, "lines.json")
    with open(manifest, encoding="utf-8") as f:
        data = json.load(f)
    data["language"] = "English (US)"
    with open(manifest, "w", encoding="utf-8") as f:
        json.dump(data, f)

    r = client.post(f"/api/dub/jobs/{jid}/script/1/voice")
    assert r.status_code == 200
    assert said[0][3] == "English"


def test_one_line_voice_of_an_omnivoice_dub_names_omnivoices_language(monkeypatch, tmp_path):
    # Cantonese is no language of Qwen3-TTS: the name comes from the job's own
    # voice engine, whatever the manifest says.
    said = []
    monkeypatch.setattr(script_api, "resynth_one_line", lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: None)
    jid = _dubbed_job(tmp_path, ["one"], edits={1: "ONE"})
    state.job_store._update(jid, language_code="yue", tts="omnivoice")

    assert client.post(f"/api/dub/jobs/{jid}/script/1/voice").status_code == 200
    assert said[0][3] == "Cantonese"


def test_one_line_voice_says_the_engine_was_busy_instead_of_crashing(monkeypatch, tmp_path):
    # Another dub was running, the voice clone outlived its timeout, and the
    # route answered 500 -- which the agent read as "still waiting" (F18).
    import httpx

    def slow(*a):
        raise httpx.ReadTimeout("timed out")
    monkeypatch.setattr(script_api, "resynth_one_line", slow)
    jid = _dubbed_job(tmp_path, ["one"], edits={1: "ONE"})

    r = client.post(f"/api/dub/jobs/{jid}/script/1/voice")
    assert r.status_code == 503
    assert "busy" in r.json()["detail"]


def test_one_line_voice_says_the_engine_is_not_running_when_nothing_answers(monkeypatch, tmp_path):
    # Connection refused with no dubbing running: there is nothing to wait for,
    # and "wait for the running dubbing to finish" would never come true.
    import httpx

    def refused(*a):
        raise httpx.ConnectError("connection refused")
    monkeypatch.setattr(script_api, "resynth_one_line", refused)
    # The store is shared by every test in the run; say outright that nothing
    # is dubbing rather than lean on what the tests before this one left.
    monkeypatch.setattr(script_api, "dub_in_progress", lambda: False)
    jid = _dubbed_job(tmp_path, ["one"], edits={1: "ONE"})

    r = client.post(f"/api/dub/jobs/{jid}/script/1/voice")
    assert r.status_code == 503
    assert r.json()["detail"] == "The voice engine is not running. Quit and reopen PersoDub."

    # While another video is dubbing, a refused connection is still the wait.
    monkeypatch.setattr(script_api, "dub_in_progress", lambda: True)
    r = client.post(f"/api/dub/jobs/{jid}/script/1/voice")
    assert r.status_code == 503 and "busy" in r.json()["detail"]


def test_remaking_voices_on_a_full_disk_is_a_507_before_any_voice_is_made(monkeypatch, tmp_path):
    # The rebuild writes the whole dub again: the same 3 GB floor a new dub
    # starts with, said with both numbers, before the voice engine is asked.
    from app import models
    said = []
    monkeypatch.setattr(script_api, "resynth_one_line", lambda *a: said.append(a) or "made.wav")
    monkeypatch.setattr(script_api, "rebuild_dub", lambda *a: None)
    monkeypatch.setattr(models, "free_bytes_at", lambda path: int(0.5 * 1024 ** 3))
    jid = _dubbed_job(tmp_path, ["one", "two"], edits={1: "ONE"}, stale=(1,))

    for url in (f"/api/dub/jobs/{jid}/script/1/voice", f"/api/dub/jobs/{jid}/voices/stale"):
        r = client.post(url)
        assert r.status_code == 507, url
        assert r.json()["detail"] == "Not enough space. Needs 3.0 GB, 0.5 GB free."
    assert said == []


def test_script_reports_the_lines_the_latest_assembly_cut_short(tmp_path):
    jid = _dubbed_job(tmp_path, ["one", "two"])
    work = tmp_path / "dubbed"
    r = client.get(f"/api/dub/jobs/{jid}/script")
    assert r.json()["clipped"] is None      # nothing recorded: unknown
    (work / "clipped_lines.json").write_text(
        json.dumps({"clipped": [{"line": 2, "cut_s": 0.4}], "clipped_count": 1}))
    r = client.get(f"/api/dub/jobs/{jid}/script")
    assert r.json()["clipped"] == [{"line": 2, "cut_s": 0.4}]
