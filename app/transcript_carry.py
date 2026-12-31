"""A dubbing's next language takes over the first one's transcript and
separation (owner, 2026-11-24: on the free model a video is transcribed once,
then translated and dubbed for each language).

Strict, as reusing a separation is (app/separate_launch.py stems_for): the
first dubbing finished, was a free one, and dubbed the very same video cut to
the very same parts. The same video is the same held one, or, for a video
put in as a file (no held id), an input.mp4 of the very same bytes.
Anything else transcribes again.
"""
import filecmp
import os
import shutil

from app import pipeline, state
from app.jobs import JobKind, JobStatus, kind_of
from app.separate_launch import _same_parts, parts_of


def _same_video(job: dict, work: str, download_id) -> bool:
    if download_id or job.get("download_id"):
        return job.get("download_id") == download_id
    mine, theirs = (os.path.join(d, "input.mp4") for d in (work, job.get("work_dir") or ""))
    return os.path.isfile(mine) and os.path.isfile(theirs) and filecmp.cmp(mine, theirs, shallow=False)


def carry(work: str, from_jid, download_id, parts) -> bool:
    """Copy dubbing `from_jid`'s separation and transcript into `work` when it
    may be reused; True when they were copied, so the run resumes from them."""
    job = state.job_store.get(from_jid or "")
    if (not job or kind_of(job) != JobKind.DUB or job.get("status") != JobStatus.DONE
            or job.get("dub_mode") == "perso" or not _same_parts(parts_of(job), parts)
            or not _same_video(job, work, download_id)):
        return False
    src = job.get("work_dir") or ""
    stems = pipeline._saved_separation(src)
    if not stems or not pipeline._saved_transcript(src):
        return False
    for path in (*stems, os.path.join(src, pipeline.SEPARATED_NAME), os.path.join(src, pipeline.TRANSCRIPT_NAME)):
        shutil.copyfile(path, os.path.join(work, os.path.basename(path)))
    return True
