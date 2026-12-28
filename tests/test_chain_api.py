"""Going on from a finished result (app/api/chain.py): whatever a job made --
an erased video, a dubbed one, a video with subtitles laid on -- is held for
the next tool, and what comes of that joins the same Home card (owner,
2026-11-27: any order, one card)."""
import os

import pytest
from fastapi.testclient import TestClient

from app import media, state
from app.api import chain as chain_api
from app.api import downloads as downloads_api
from app.jobs import JobKind, JobStatus
from app.main import app

client = TestClient(app, base_url="http://127.0.0.1")


@pytest.fixture(autouse=True)
def _ten_seconds(monkeypatch):
    monkeypatch.setattr(media, "video_duration", lambda path: 10.0)


def _done(tmp_path, kind, name, data=b"RESULT", **extra):
    work = tmp_path / ("w-" + name)
    work.mkdir()
    (work / name).write_bytes(data)
    jid = state.job_store.create()
    state.job_store.update(jid, kind=kind, status=JobStatus.DONE, project="paris", title="paris",
                           work_dir=str(work), result={"out_path": str(work / name)}, **extra)
    return jid


def _held(r):
    assert r.status_code == 200, r.text
    return downloads_api.download_store.get(r.json()["download_id"])


def test_an_erased_video_is_held_for_the_next_tool_on_its_card(tmp_path):
    jid = _done(tmp_path, JobKind.ERASE, "erased.mp4", b"clean")
    r = client.post("/api/jobs/%s/continue" % jid)
    assert open(_held(r).path, "rb").read() == b"clean"
    # The first result of a card is the card: the next one joins it by this id.
    assert r.json()["project_id"] == jid
    assert r.json()["title"] == "paris"


def test_a_dubbed_video_is_held_and_keeps_the_card_it_is_on(tmp_path):
    jid = _done(tmp_path, JobKind.DUB, "dubbed.mp4", b"dubbed", project_id="0badcafe")
    r = client.post("/api/jobs/%s/continue" % jid)
    assert open(_held(r).path, "rb").read() == b"dubbed"
    assert r.json()["project_id"] == "0badcafe"


def test_an_audio_projects_dubbing_is_held_as_audio(tmp_path):
    jid = _done(tmp_path, JobKind.DUB, "dubbed.wav", b"sound", media="audio")
    r = client.post("/api/jobs/%s/continue" % jid)
    assert _held(r).media == "audio" and r.json()["media"] == "audio"
    # A video's answer says nothing about it, as its record does.
    assert "media" not in client.post("/api/jobs/%s/continue" % _done(tmp_path, JobKind.DUB, "dubbed.mp4")).json()


def test_a_burn_in_project_hands_on_its_video_with_the_subtitles_laid_on(tmp_path, monkeypatch):
    jid = _done(tmp_path, JobKind.CAPTIONS, "input.mp4", b"plain")
    burned = tmp_path / "subtitled.mp4"
    burned.write_bytes(b"with words")
    asked = []
    monkeypatch.setattr(chain_api, "burned_video", lambda j: asked.append(j) or str(burned))
    r = client.post("/api/jobs/%s/continue" % jid)
    assert open(_held(r).path, "rb").read() == b"with words"
    assert asked == [jid]


def test_nothing_to_hand_on_until_the_job_is_done(tmp_path):
    jid = _done(tmp_path, JobKind.ERASE, "erased.mp4")
    state.job_store.update(jid, status=JobStatus.RUNNING)
    assert client.post("/api/jobs/%s/continue" % jid).status_code == 409
    assert client.post("/api/jobs/deadbeef/continue").status_code == 404


def test_a_result_no_longer_on_disk_says_so(tmp_path):
    jid = _done(tmp_path, JobKind.DUB, "dubbed.mp4")
    os.remove(state.job_store.get(jid)["result"]["out_path"])
    assert client.post("/api/jobs/%s/continue" % jid).status_code == 404


def test_a_burn_in_project_made_from_a_result_joins_its_card():
    held = downloads_api.download_store.add_file(
        state.WORKSPACE, "paris", 10, lambda dest: open(dest, "wb").write(b"VIDEO"))
    srt = b"1\n00:00:00,500 --> 00:00:02,000\nBonjour\n"
    r = client.post("/api/captions/import", data={"download_id": held.id, "project_id": "0badcafe"},
                    files={"srt": ("a.srt", srt, "application/x-subrip")})
    assert r.status_code == 200, r.text
    assert state.job_store.get(r.json()["job_id"])["project_id"] == "0badcafe"
    bad = client.post("/api/captions/import", data={"download_id": held.id, "project_id": "../x"},
                      files={"srt": ("a.srt", srt, "application/x-subrip")})
    assert bad.status_code == 422
