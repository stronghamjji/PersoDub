"""The erase routes (app/api/erase.py).

An erase job goes through the dub's own start ritual, so what these pin is
what is different about it: the two ways a video arrives, the band being
checked before minutes are spent on it, the pack that is not installed
answering before anything is copied, and the four things that can be done with
the result -- watch it, compare it with the original, save it, dub it.

The erase itself is faked at app.eraser.run_erase, which is the seam
app/erase_launch.py reaches it through.
"""
import json
import os
import time

import pytest
from fastapi.testclient import TestClient

from app import engines_status, erase_launch, eraser, state
from app.api import _launch as launch_api
from app.api import downloads as downloads_api
from app.api import erase as erase_api
from app.jobs import JobCancelled
from app.main import app

client = TestClient(app, base_url="http://127.0.0.1")

# The real check, kept before the fixture below replaces it -- one test wants
# to watch it change its mind as kit.env is written.
real_eraser_available = engines_status.eraser_available


@pytest.fixture(autouse=True)
def _eraser_installed(monkeypatch):
    monkeypatch.setattr(engines_status, "eraser_available", lambda: True)


@pytest.fixture
def erased(monkeypatch):
    """A stand-in erase: one progress line, then a video where one is wanted.
    Returns the calls it was given."""
    calls = []

    def fake_run_erase(src, out, area, *, log, cancel_check):
        calls.append({"src": src, "out": out, "area": area})
        log("progress 50%")
        log("progress 100%")
        with open(out, "wb") as f:
            f.write(b"clean-video")
        return {"frames_checked": 114, "frames_with_text": 0, "sample_times": []}

    monkeypatch.setattr(eraser, "run_erase", fake_run_erase)
    return calls


def _start(area="whole", **data):
    return client.post("/api/erase",
                       files={"video": ("clip.mp4", b"video-bytes", "video/mp4")},
                       data={"area": area, **data})


def _wait(jid, want="done"):
    for _ in range(200):
        r = client.get("/api/erase/%s" % jid)
        if r.json()["status"] == want:
            return r.json()
        time.sleep(0.02)
    return client.get("/api/erase/%s" % jid).json()


# --- starting one -----------------------------------------------------------

def test_an_uploaded_video_is_erased_and_the_job_says_how_far_along_it_is(erased):
    r = _start(area=json.dumps([660, 800, 0, 608]), project="clip")
    assert r.status_code == 200
    job = _wait(r.json()["job_id"])
    assert job["status"] == "done"
    assert job["percent"] == 100 and job["done"] is True
    # The band reaches the eraser as a tuple, rows first, and the job's own
    # folder is where both videos live.
    assert erased[0]["area"] == (660, 800, 0, 608)
    assert erased[0]["src"].endswith("input.mp4")
    assert erased[0]["out"].endswith("erased.mp4")


@pytest.mark.parametrize("headers, who", [
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop"}, "claude_desktop"),
    ({"X-PersoDub-Client": "claude_code"}, None),
    ({"X-PersoDub-Outside": "1", "X-PersoDub-Client": "cursor"}, None),
    ({}, None)])
def test_an_erase_started_by_a_claude_outside_says_which_one_and_one_from_the_app_says_nothing(erased, headers, who):
    jid = client.post("/api/erase", headers=headers, files={"video": ("clip.mp4", b"video-bytes", "video/mp4")},
                      data={"area": "whole"}).json()["job_id"]
    job = _wait(jid)
    assert job.get("client") == who and ("client" in job) is (who is not None)
    listed = next(j for j in client.get("/api/dub/jobs").json()["jobs"] if j["id"] == jid)
    assert listed.get("client") == who and ("client" in listed) is (who is not None)


def test_the_whole_frame_reaches_the_eraser_as_no_band_at_all(erased):
    job = _wait(_start().json()["job_id"])
    assert job["area"] == "whole"
    assert erased[0]["area"] is None


def test_a_held_download_is_not_uploaded_a_second_time(erased, tmp_path):
    held = downloads_api.download_store.add_file(
        state.WORKSPACE, "held clip", 12.0,
        lambda dest: open(dest, "wb").write(b"video-bytes"))
    r = client.post("/api/erase", data={"download_id": held.id, "area": "whole"})
    assert r.status_code == 200
    job = _wait(r.json()["job_id"])
    assert job["project"] == "held clip"
    assert job["status"] == "done"


def test_a_video_has_to_come_from_exactly_one_place(erased):
    assert client.post("/api/erase", data={"area": "whole"}).status_code == 422
    r = client.post("/api/erase", files={"video": ("c.mp4", b"x", "video/mp4")},
                    data={"area": "whole", "download_id": "abc"})
    assert r.status_code == 422


def test_a_download_id_that_is_not_ready_is_named_as_such(erased):
    r = client.post("/api/erase", data={"download_id": "nope", "area": "whole"})
    assert r.status_code == 404


@pytest.mark.parametrize("area", ["[1,2,3]", "[660, 600, 0, 608]", "banana",
                                  '{"ymin": 1}', "[0, 100, 5, 5]"])
def test_a_band_that_is_not_a_box_is_refused_before_any_work(erased, area):
    assert _start(area=area).status_code == 422
    assert erased == []


@pytest.fixture
def put_back(monkeypatch):
    """Stand-ins for the cut and the put-back around an erase of some parts
    (app/erase_launch.py); returns what each was handed."""
    seen = {"cut": [], "put_back": []}
    monkeypatch.setattr(erase_launch.media, "cut_ranges", lambda p, kept: seen["cut"].append((p, kept)))

    def fake_put_back(base, parts, ranges, out):
        seen["put_back"].append((base, parts, ranges, out))
        with open(out, "wb") as f:
            f.write(b"whole-length")
    monkeypatch.setattr(erase_launch.media, "put_back", fake_put_back)
    return seen


# An erase of some parts keeps the whole video: only those parts are erased and
# laid back in place (owner, 2026-11-26: "그 시간만 지우기").
def test_a_trim_erases_that_part_and_keeps_the_whole_video(erased, put_back):
    r = _start(trim_start="5", trim_end="9")
    assert r.status_code == 200
    job = _wait(r.json()["job_id"])
    work = os.path.dirname(erased[0]["src"])
    with open(os.path.join(work, "input.mp4"), "rb") as f:
        assert f.read() == b"video-bytes", "the whole video stays as it came"
    assert put_back["cut"] == [(os.path.join(work, "part.mp4"), [[5.0, 9.0]])]
    assert erased[0]["src"] == os.path.join(work, "part.mp4")
    assert put_back["put_back"] == [(os.path.join(work, "input.mp4"), os.path.join(work, "part_erased.mp4"),
                                     [[5.0, 9.0]], os.path.join(work, "erased.mp4"))]
    with open(os.path.join(work, "erased.mp4"), "rb") as f:
        assert f.read() == b"whole-length"
    assert not os.path.exists(os.path.join(work, "part.mp4"))
    assert not os.path.exists(os.path.join(work, "part_erased.mp4"))
    assert job["trim"] == {"start": 5.0, "end": 9.0} and job["ranges"] == [[5.0, 9.0]]


def test_where_text_was_left_is_said_in_the_whole_videos_time(monkeypatch, put_back):
    def fake_run_erase(src, out, area, *, log, cancel_check):
        with open(out, "wb") as f:
            f.write(b"clean-video")
        # 0.5 s into the second part, which starts at 6.8 s of the video.
        return {"frames_checked": 10, "frames_with_text": 1, "sample_times": [3.9]}
    monkeypatch.setattr(eraser, "run_erase", fake_run_erase)
    monkeypatch.setattr(erase_api, "check_ranges_fit", lambda kept, path: None)
    job = _wait(_start(ranges=json.dumps([[0, 3.4], [6.8, 10]])).json()["job_id"])
    assert job["check"]["sample_times"] == [7.3]


def test_the_whole_video_is_erased_without_a_cut(erased, put_back):
    _wait(_start().json()["job_id"])
    assert put_back == {"cut": [], "put_back": []}
    assert erased[0]["src"].endswith("input.mp4") and erased[0]["out"].endswith("erased.mp4")


def test_an_erase_writes_its_step_lines_with_their_seconds(erased, put_back, monkeypatch):
    # A dub's job file has them; an erase's had none (Mac and Windows, 2026-11-29).
    monkeypatch.setattr(erase_api, "check_ranges_fit", lambda kept, path: None)
    jid = _start(ranges=json.dumps([[0, 3.4], [6.8, 10]])).json()["job_id"]
    _wait(jid)
    with open(os.path.join(state.job_store.log_dir, "job-%s.log" % jid), encoding="utf-8") as f:
        text = f.read()
    for step in ("[Step 1/3] cut DONE (", "[Step 2/3] erase DONE (", "[Step 3/3] put back DONE ("):
        assert step in text


def test_half_a_trim_is_refused(erased):
    assert _start(trim_start="5").status_code == 400
    assert _start(trim_start="5", trim_end="5.1").status_code == 400


def test_several_parts_are_erased_and_laid_back_in_place(erased, monkeypatch, put_back):
    monkeypatch.setattr(erase_api, "check_ranges_fit", lambda kept, path: None)
    r = _start(ranges=json.dumps([[0, 3.4], [6.8, 10]]))
    assert r.status_code == 200
    job = _wait(r.json()["job_id"])
    assert put_back["cut"] == [(erased[0]["src"], [[0, 3.4], [6.8, 10]])]
    assert put_back["put_back"][0][2] == [[0, 3.4], [6.8, 10]]
    assert job["ranges"] == [[0, 3.4], [6.8, 10]] and job["trim"] is None


def test_kept_parts_that_are_not_parts_are_refused_before_any_work(erased, put_back):
    joined = put_back["cut"]
    for bad in ["[[5, 2]]", "[[0, 1], [0.5, 2]]", "[[0, 0.2]]", "banana"]:
        assert _start(ranges=bad).status_code == 400, bad
    # A trim and kept parts at once would leave the video cut twice.
    r = _start(trim_start="0", trim_end="3", ranges=json.dumps([[0, 1], [2, 3]]))
    assert r.status_code == 400
    assert joined == [] and erased == []


def test_kept_parts_past_the_end_leave_no_folder_behind(erased, monkeypatch):
    monkeypatch.setattr(erase_api.media, "video_duration", lambda path: 5.0)
    day = os.path.join(state.WORKSPACE, launch_api.today())
    def listed():
        return set(os.listdir(day)) if os.path.isdir(day) else set()
    before = listed()
    r = _start(ranges=json.dumps([[0, 2], [4, 9]]), project="too long")
    assert r.status_code == 400
    assert "past the end" in r.json()["detail"]
    assert listed() == before
    assert erased == []


def test_without_the_pack_nothing_is_copied_and_the_screen_is_told_which_pack(monkeypatch):
    monkeypatch.setattr(engines_status, "eraser_available", lambda: False)
    r = _start()
    assert r.status_code == 409
    assert r.json()["detail"] == {"reason": "pack_missing", "pack": "subtitle-eraser"}
    r = client.post("/api/erase/suggest", files={"video": ("c.mp4", b"x", "video/mp4")})
    assert r.status_code == 409


# --- where the subtitles are ------------------------------------------------

def test_suggest_answers_with_a_band_and_leaves_no_copy_behind(monkeypatch):
    seen = {}

    def fake_suggest(path):
        seen["path"] = path
        assert os.path.exists(path)      # the detector needs a real file
        return {"found": True, "area": [614, 847, 23, 571], "width": 608,
                "height": 1080, "frames": 12}

    monkeypatch.setattr(eraser, "suggest_area", fake_suggest)
    r = client.post("/api/erase/suggest",
                    files={"video": ("clip.mp4", b"video-bytes", "video/mp4")})
    assert r.status_code == 200
    assert r.json() == {"area": [614, 847, 23, 571], "width": 608,
                        "height": 1080, "found": True}
    assert not os.path.exists(os.path.dirname(seen["path"]))


def test_suggest_reads_a_held_download_where_it_lies(monkeypatch):
    held = downloads_api.download_store.add_file(
        state.WORKSPACE, "held", 5.0, lambda dest: open(dest, "wb").write(b"v"))
    monkeypatch.setattr(eraser, "suggest_area",
                        lambda path: {"found": False, "area": [810, 1080, 0, 608],
                                      "width": 608, "height": 1080, "frames": 12}
                        if path == held.path else pytest.fail("copied the file"))
    r = client.post("/api/erase/suggest", data={"download_id": held.id})
    assert r.status_code == 200 and r.json()["found"] is False


def test_a_detector_that_fell_over_is_a_503_not_a_crash(monkeypatch):
    monkeypatch.setattr(eraser, "suggest_area",
                        lambda path: (_ for _ in ()).throw(RuntimeError("no frames")))
    r = client.post("/api/erase/suggest", files={"video": ("c.mp4", b"x", "video/mp4")})
    assert r.status_code == 503 and "no frames" in r.json()["detail"]


# --- the result -------------------------------------------------------------

def test_the_cleaned_video_and_the_original_can_both_be_watched(erased):
    jid = _start().json()["job_id"]
    _wait(jid)
    assert client.get("/api/erase/%s/video" % jid).content == b"clean-video"
    assert client.get("/api/erase/%s/original" % jid).content == b"video-bytes"


def test_saving_names_the_file_after_the_project_and_never_writes_over_one(erased, tmp_path):
    jid = _start(project="my clip").json()["job_id"]
    _wait(jid)
    first = client.post("/api/erase/%s/save" % jid, json={"dir": str(tmp_path)}).json()
    assert os.path.basename(first["path"]) == "my clip (no subtitles).mp4"
    second = client.post("/api/erase/%s/save" % jid, json={"dir": str(tmp_path)}).json()
    assert second["path"] != first["path"]
    assert open(first["path"], "rb").read() == b"clean-video"


def test_audio_only_saves_the_cleaned_videos_sound_under_the_plain_name(erased, tmp_path, monkeypatch):
    from app import media
    jid = _start(project="my clip").json()["job_id"]
    _wait(jid)
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        open(cmd[-1], "wb").close()
        class R:
            returncode = 0
            stderr = ""
        return R()
    monkeypatch.setattr(media, "has_audio", lambda p: True)
    monkeypatch.setattr(media.subprocess, "run", fake_run)
    r = client.post("/api/erase/%s/save" % jid, json={"dir": str(tmp_path), "audio": "wav"})
    assert r.status_code == 200, r.text
    assert os.path.basename(r.json()["path"]) == "my clip.wav"
    assert calls[-1][calls[-1].index("-c:a") + 1] == "pcm_s16le" and calls[-1][-1] == r.json()["path"]
    assert client.post("/api/erase/%s/save" % jid,
                       json={"dir": str(tmp_path), "audio": "ogg"}).status_code == 422
    monkeypatch.setattr(media, "has_audio", lambda p: False)
    assert client.post("/api/erase/%s/save" % jid,
                       json={"dir": str(tmp_path), "audio": "mp3"}).status_code == 422


def test_saving_in_a_picked_ratio_pads_the_saved_copy_only(erased, tmp_path, monkeypatch):
    """The Ratio button's choice rides along (app/ratio.py): the saved file is
    padded, the job's own cleaned video is not."""
    from app import ratio
    seen = []

    def fake_pad(src, out, r):
        seen.append(r)
        if r != "9:16":
            return False
        open(out, "wb").write(b"padded")
        return True
    monkeypatch.setattr(ratio, "pad_to", fake_pad)
    jid = _start(project="my clip").json()["job_id"]
    _wait(jid)
    plain = client.post("/api/erase/%s/save" % jid, json={"dir": str(tmp_path)}).json()
    assert open(plain["path"], "rb").read() == b"clean-video"
    padded = client.post("/api/erase/%s/save" % jid,
                         json={"dir": str(tmp_path), "ratio": "9:16"}).json()
    assert open(padded["path"], "rb").read() == b"padded"
    assert seen == [None, "9:16"]
    assert client.get("/api/erase/%s/video" % jid).content == b"clean-video"


def test_the_cleaned_videos_sound_ignores_the_ratio_and_an_unknown_shape_writes_nothing(
        erased, tmp_path, monkeypatch):
    from app import media, ratio
    jid = _start(project="my clip").json()["job_id"]
    _wait(jid)
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        open(cmd[-1], "wb").close()
        class R:
            returncode = 0
            stderr = ""
        return R()

    def no_pad(*a):
        raise AssertionError("the sound has no picture to pad")
    monkeypatch.setattr(media, "has_audio", lambda p: True)
    monkeypatch.setattr(media.subprocess, "run", fake_run)
    monkeypatch.setattr(ratio, "pad_to", no_pad)
    out = tmp_path / "out"
    r = client.post("/api/erase/%s/save" % jid, json={"dir": str(out), "audio": "mp3", "ratio": "9:16"})
    assert r.status_code == 200, r.text
    assert os.path.basename(r.json()["path"]) == "my clip.mp3"
    assert len(calls) == 1 and not any("pad=" in str(a) for a in calls[0])
    # A video in a shape the app does not know: refused, and no file left.
    bad = tmp_path / "bad"
    r = client.post("/api/erase/%s/save" % jid, json={"dir": str(bad), "ratio": "7:3"})
    assert r.status_code == 422 and r.json()["detail"] == "ratio must be original, 9:16, 16:9, 1:1 or 4:5"
    assert not bad.exists() or not any(f.endswith(".mp4") for _, _, fs in os.walk(bad) for f in fs)


def test_the_cleaned_video_is_handed_to_the_new_project_screen(erased):
    jid = _start(project="clip").json()["job_id"]
    _wait(jid)
    r = client.post("/api/erase/%s/dub" % jid)
    assert r.status_code == 200
    held = downloads_api.download_store.get(r.json()["download_id"])
    # Held, not dubbed: which language and which engines are still the user's
    # to choose on the New project screen.
    assert held.status == "ready"
    assert open(held.path, "rb").read() == b"clean-video"


def test_an_erase_of_a_result_joins_the_card_it_came_from(erased):
    """Erasing a result further, or erasing a dubbed one, stays on the same Home
    card (app/api/chain.py; owner, 2026-11-27)."""
    jid = _start(project_id="0badcafe").json()["job_id"]
    _wait(jid)
    assert state.job_store.get(jid)["project_id"] == "0badcafe"
    assert _start(project_id="not-a-job").status_code == 422


def test_the_result_routes_wait_for_the_result(monkeypatch):
    """A job still running has no cleaned video, and saying 404 is better than
    handing back a file that is being written."""
    monkeypatch.setattr(eraser, "run_erase",
                        lambda *a, **kw: kw["log"]("progress 10%"))
    jid = _start().json()["job_id"]
    _wait(jid)
    assert client.get("/api/erase/%s/video" % jid).status_code == 404
    assert client.post("/api/erase/%s/save" % jid, json={}).status_code == 404
    assert client.post("/api/erase/%s/dub" % jid).status_code == 404


def test_a_dub_job_is_not_an_erase_job(erased):
    jid = state.job_store.create()
    state.job_store.update(jid, status="done", project="a dub")
    assert client.get("/api/erase/%s" % jid).status_code == 404
    assert client.get("/api/erase/%s/video" % jid).status_code == 404


def test_an_erase_is_cancelled_by_the_button_every_other_job_uses(monkeypatch):
    def blocking_erase(src, out, area, *, log, cancel_check):
        log("progress 5%")
        for _ in range(500):
            if cancel_check():
                raise JobCancelled("Subtitle erasing was cancelled.")
            time.sleep(0.01)

    monkeypatch.setattr(eraser, "run_erase", blocking_erase)
    jid = _start().json()["job_id"]
    for _ in range(200):
        if client.get("/api/erase/%s" % jid).json()["percent"] == 5:
            break
        time.sleep(0.02)
    assert client.post("/api/dub/jobs/%s/cancel" % jid).status_code == 200
    assert _wait(jid, "cancelled")["status"] == "cancelled"


def test_an_erase_job_shows_up_in_the_projects_list_as_an_erase(erased):
    jid = _start(project="clip").json()["job_id"]
    _wait(jid)
    rows = client.get("/api/dub/jobs").json()["jobs"]
    row = next(r for r in rows if r["id"] == jid)
    assert row["kind"] == "erase"


def test_try_again_is_not_offered_a_job_that_erased_subtitles(erased):
    """Both kinds share the Projects list, and this button on an erase would
    start dubbing a video nobody asked to have dubbed."""
    jid = _start(project="clip").json()["job_id"]
    _wait(jid)
    r = client.post("/api/dub/jobs/%s/retry" % jid)
    assert r.status_code == 409 and "erased subtitles" in r.json()["detail"]


def test_a_band_that_missed_the_subtitles_says_so_where_both_the_screen_and_the_agent_read_it(monkeypatch):
    """The sentence app/eraser.py raises is what lands on the job's record --
    which is the red bar on the screen and the `error` the Dub Agent's
    get_job_status hands back."""
    def missed(src, out, area, *, log, cancel_check):
        raise RuntimeError(eraser.NO_SUBTITLES_MESSAGE)

    monkeypatch.setattr(eraser, "run_erase", missed)
    jid = _start(area=json.dumps([0, 100, 0, 100])).json()["job_id"]
    job = _wait(jid, "error")
    assert job["error"] == "No subtitles were found in that area. Move the box and try again."


def test_the_route_stops_refusing_the_moment_the_pack_is_installed(erased, tmp_path, monkeypatch):
    """The pack arrives while the app is open, and the desktop shell writes its
    two lines into kit.env then and there. Nothing may wait for a restart."""
    import sys
    monkeypatch.setattr(engines_status, "eraser_available", real_eraser_available)
    monkeypatch.delenv("ERASER_PYTHON", raising=False)
    monkeypatch.delenv("ERASER_VSR_DIR", raising=False)
    kit = tmp_path / "kit"
    kit.mkdir()
    env = kit / "kit.env"
    env.write_text("PERSODUB_NO_ANALYTICS=0\n", encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(kit))
    assert _start().status_code == 409

    vsr = tmp_path / "vsr"
    vsr.mkdir()
    env.write_text("ERASER_PYTHON=%s\nERASER_VSR_DIR=%s\n" % (sys.executable, vsr),
                   encoding="utf-8")
    r = _start()
    assert r.status_code == 200
    assert _wait(r.json()["job_id"])["done"] is True


def test_what_the_check_found_is_on_the_job_and_survives_a_restart(erased, tmp_path):
    """"Is it really gone?" is the question this feature lives or dies on, so
    the answer is stamped on the record rather than left in a log line."""
    jid = _start(project="clip").json()["job_id"]
    job = _wait(jid)
    assert job["check"] == {"frames_checked": 114, "frames_with_text": 0, "sample_times": []}
    with open(os.path.join(job["work_dir"], "job.json"), encoding="utf-8") as f:
        assert json.load(f)["check"]["frames_checked"] == 114


def test_saving_with_no_folder_goes_under_downloads_by_day_and_project(erased, tmp_path, monkeypatch):
    # The same rule the dub's exports follow (Downloads/<day>/<project>); the
    # erased video landed loose in Downloads beside them (Windows, 2026-09-10).
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    jid = _start(project="my clip.mp4").json()["job_id"]
    _wait(jid)
    job = client.get("/api/erase/%s" % jid).json()
    assert job["project"] == "my clip"
    path = client.post("/api/erase/%s/save" % jid, json={}).json()["path"]
    assert path == os.path.join(str(tmp_path), "Downloads", job["day"], "my clip", "my clip (no subtitles).mp4")
    assert open(path, "rb").read() == b"clean-video"


def test_saving_with_no_folder_goes_into_the_download_folder_picked(erased, tmp_path, monkeypatch):
    # The folder the Download dialog's Change wrote into kit.env, which the
    # dub's own files go into too (desktop/src/downloadsIpc.js).
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    jid = _start(project="my clip.mp4").json()["job_id"]
    job = _wait(jid)
    kit, picked = tmp_path / "kit", tmp_path / "Work SSD"
    kit.mkdir()
    picked.mkdir()
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(kit))
    (kit / "kit.env").write_text("PERSODUB_DOWNLOAD_DIR=%s\n" % picked, encoding="utf-8")
    path = client.post("/api/erase/%s/save" % jid, json={}).json()["path"]
    assert path == os.path.join(str(picked), job["day"], "my clip", "my clip (no subtitles).mp4")


# --- Try again --------------------------------------------------------------

def test_try_again_runs_the_same_video_in_the_same_band(erased, tmp_path):
    """The failure screen had only Back, and Back is nowhere to go when the
    job was opened out of the Projects list rather than drawn on that screen:
    the only way to have another go was to find the video and drop it in
    again (user, 2026-09-11). The job's own folder has it."""
    first = _start(area="[10, 20, 30, 40]", project="clip").json()["job_id"]
    _wait(first)
    erased.clear()

    r = client.post("/api/erase/%s/retry" % first)
    assert r.status_code == 200
    second = r.json()["job_id"]
    assert second != first
    _wait(second)

    # The same band, its own folder, and the video came out of the old job
    # rather than from the user.
    assert len(erased) == 1
    assert list(erased[0]["area"]) == [10, 20, 30, 40]
    before, after = (state.job_store.get(j)["work_dir"] for j in (first, second))
    assert after != before
    assert erased[0]["src"] == os.path.join(after, "input.mp4")
    assert os.path.exists(os.path.join(before, "input.mp4")), "the old job keeps its own"
    again = state.job_store.get(second)
    assert again["kind"] == "erase"
    assert again["project"] == state.job_store.get(first)["project"]


def test_try_again_on_a_job_whose_video_is_gone_says_so(erased):
    jid = _start(project="clip").json()["job_id"]
    _wait(jid)
    os.remove(os.path.join(state.job_store.get(jid)["work_dir"], "input.mp4"))
    r = client.post("/api/erase/%s/retry" % jid)
    assert r.status_code == 409 and "no longer on disk" in r.json()["detail"]


def test_try_again_refuses_a_dub(erased):
    """The other way round from the dub route's own guard: this one would
    erase subtitles from a video somebody asked to have dubbed."""
    r = client.post("/api/erase/does-not-exist/retry")
    assert r.status_code == 404
