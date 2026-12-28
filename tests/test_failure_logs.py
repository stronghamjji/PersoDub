"""A failure leaves its cause in the app's log, and the log can leave the computer without a file name in it."""
import logging
import sys

import pytest

from app import eraser, media
from app.jobs import JobStore
from app.report_mask import mask_text


@pytest.mark.parametrize("given, said", [
    ("/Volumes/My Disk/가족 영상.mp4", "Error opening input file '/Volumes/My Disk/가족 영상.mp4'.\n/Volumes/My Disk/가족 영상.mp4: Invalid data found"),
    ("D:\\영상\\회의.mov", "D:\\영상\\회의.mov: Invalid data found\nError opening 'D:/영상/회의.mov'\nd:\\영상\\회의.MOV again"),
    ("{home}/clips/My Holiday Trip.mp4", "Error opening {home}/clips/My Holiday Trip.mp4: Invalid data found"),
])
def test_a_failed_ffmpeg_run_logs_its_stderr_without_the_names_of_the_files_it_was_given(tmp_path, caplog, monkeypatch, given, said):
    home = str(tmp_path)
    given, said = given.format(home=home), said.format(home=home)
    script = "import os, sys; sys.stderr.write(os.environ['SAID'] + '\\n'); sys.exit(1)"
    monkeypatch.setenv("SAID", said)
    with caplog.at_level(logging.WARNING, logger="persodub.media"), pytest.raises(RuntimeError):
        media.run_new_file([sys.executable, "-c", script, "-i", given, str(tmp_path / "out.mp3")], 0, "Could not save the audio")
    line = caplog.records[-1].getMessage()
    assert line.startswith("FFMPEG FAILED what=Could not save the audio tool=") and "exit=1" in line
    assert "Invalid data found" in line or "Error opening" in line
    for name in ("My Disk", "가족", "영상", "회의", "Holiday", "Trip"):
        assert name not in mask_text(line, home=home), name


def test_a_failed_erase_logs_its_stderr_without_the_video_name(tmp_path, caplog):
    video = "/Volumes/My Disk/가족 영상.mp4"
    with caplog.at_level(logging.WARNING, logger="persodub.eraser"):
        eraser._fail("Could not look for subtitles in this video",
                     ["Traceback (most recent call last):", "ValueError: cannot read '%s'" % video], code=1, files=(video,))
    line = caplog.records[-1].getMessage()
    assert "ERASE FAILED" in line and "exit=1" in line and "ValueError: cannot read '*.mp4'" in line
    assert "가족" not in line and "My Disk" not in line


def test_a_job_the_app_died_under_says_so_in_its_own_log_and_the_app_log(tmp_path, caplog):
    (tmp_path / "x").mkdir()
    store = JobStore(log_dir=str(tmp_path))
    jid = store.create()
    store.persist(jid, str(tmp_path / "x"))
    with caplog.at_level(logging.WARNING, logger="persodub.jobs"):
        store2 = JobStore(log_dir=str(tmp_path))
        store2.restore(str(tmp_path))
    assert any("JOB INTERRUPTED" in r.getMessage() and jid in r.getMessage() for r in caplog.records)
    assert "JOB INTERRUPTED" in (tmp_path / ("job-%s.log" % jid)).read_text(encoding="utf-8")
    assert store2.get(jid)["logs"] == []   # the screen's list is as it was


def test_a_voice_route_that_fails_logs_the_kind_and_never_a_runtime_errors_words(caplog):
    from fastapi import HTTPException

    from app.api import voice as voice_api

    def boom():
        raise RuntimeError("could not save My Holiday.mp3")
    with caplog.at_level(logging.WARNING, logger="persodub.api.voice"), pytest.raises(HTTPException):
        voice_api._perso(boom)
    assert caplog.records[-1].getMessage() == "VOICE PERSO FAILED (RuntimeError)"


def test_a_perso_edit_that_fails_logs_the_call_and_what_perso_answered(caplog):
    import httpx

    from app.api import script as script_api
    request = httpx.Request("POST", "https://api.perso.ai/video-translator/api/v1/projects/12/spaces/3/proofread?x=1")
    error = httpx.HTTPStatusError("bad", request=request, response=httpx.Response(409, request=request))
    with caplog.at_level(logging.WARNING, logger="persodub.api.script"):
        status, _ = script_api._perso_says(error)
    assert status == 409
    assert caplog.records[-1].getMessage().startswith(
        "PERSO EDIT FAILED HTTPStatusError POST /video-translator/api/v1/projects/12/spaces/*/proofread http=409")
    assert "bad" not in caplog.records[-1].getMessage()


def test_a_path_the_caller_did_not_name_is_cut_too():
    """A filter's key=value holds a path of its own (subtitles=...), and ffmpeg names files it found itself:
    neither is among the given paths, and both would leave the computer in a report (security review, 2026-12-20)."""
    from app.media import without_names
    text = ("[Parsed_subtitles_0 @ 0x1] Unable to open /Volumes/Disk/family/trip.ass\n"
            "Error opening filter subtitles=D:\\clips\\meeting.srt: No such file\n"
            "Input/output error")
    out = without_names(text, [])
    for word in ("Volumes", "family", "trip", "clips", "meeting"):
        assert word not in out, out
    assert "*.ass" in out and "*.srt" in out and "Input/output error" in out
