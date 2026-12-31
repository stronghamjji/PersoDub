"""Going on from a finished result to another tool (owner, 2026-11-27: any
order, one Home card).

Whatever a job made -- the erased video, the dubbed one, a video with the
user's subtitles laid on -- goes into the holding area a fetched link lands in
(app/api/downloads.py), and the screen opens a draft on it on the tool asked
for. What that draft starts carries the card's id (project_id), so Home shows
the whole run as one card.
"""
import os
import shutil

from fastapi import APIRouter, HTTPException

from app import state
from app.api import downloads as downloads_api
from app.api import results as results_api
from app.api._shared import same_media, work_dir_of
from app.i18n import t
from app.jobs import JobKind, JobStatus, kind_of

router = APIRouter()


def burned_video(jid: str) -> str:
    """A burn-in project's video with its subtitles laid on, in the look picked:
    built the way its download is (results.py), and kept there."""
    return results_api.dub_result_subtitled(jid).path


def result_file(jid: str, job: dict) -> str:
    kind = kind_of(job)
    if kind == JobKind.ERASE:
        return os.path.join(work_dir_of(job), "erased.mp4")
    if kind == JobKind.CAPTIONS:
        return burned_video(jid)
    return (job.get("result") or {}).get("out_path") or ""


@router.post("/api/jobs/{jid}/continue")
def job_continue(jid: str):
    job = state.job_store.get(jid)
    if job is None:
        raise HTTPException(404, t("Unknown job: {jid}", jid=jid))
    if job.get("status") != JobStatus.DONE:
        raise HTTPException(409, t("Job not finished yet"))
    path = result_file(jid, job)
    if not path or not os.path.exists(path):
        raise HTTPException(404, t("Result file not found"))
    title = job.get("title") or job.get("project") or "video"
    # An audio project's result is sound alone, and is held as that.
    held = downloads_api.download_store.add_file(
        state.WORKSPACE, title, downloads_api.seconds_of(path), lambda dest: shutil.copyfile(path, dest),
        media=job.get("media"))
    return {"download_id": held.id, "title": held.title, "duration_sec": held.duration_sec,
            "project_id": job.get("project_id") or jid, **same_media(job)}
