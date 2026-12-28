"""One builder for the work a subtitle-erase job runs.

The dub's builder is app/dub_launch.py; this is its much smaller twin, and it
exists for the same reason: the boot re-arm has nothing but job.json to go on,
so a job's record has to be the whole description of its work. An erase is one
stage -- there is no download and no engine choice. When only some parts are to
be erased (the record's `ranges`), they are cut out, erased, and laid back over
the whole video, which keeps its length and its sound (owner, 2026-11-26).

Its own file rather than a branch inside dub_launch.py: the two share nothing
but the shape (a record in, work(log) out), and that shape is what lets
app/api/dub.py's rearm_queued_jobs start either kind without knowing which.

Domain only, like dub_launch: nothing here knows about FastAPI or a request,
and run_erase comes in as an argument so the tests can hand it a stand-in.
"""
import os
import shutil

from app import eraser, media, state
from app.jobs import timed_step


def _whole_time(at, ranges):
    """A time in the joined parts, as a time in the whole video."""
    for a, b in ranges:
        if at <= b - a:
            return round(a + at, 2)
        at -= b - a
    return ranges[-1][1]


def work_for(job, *, cancel_check):
    """The work one erase job runs, built from its record and its folder.

    Returns work(log) -- what JobStore.start wants. The video is input.mp4 in
    the job's folder and the result is erased.mp4 beside it, the same way a dub
    keeps input.mp4 and dubbed.mp4. `area` is the band the user picked, or
    "whole" for the whole frame (slower, but it catches writing anywhere).

    The erase itself is reached through the module, not imported by name --
    that is the seam the tests replace, the way dub_launch takes run_dub as an
    argument.
    """
    work = job["work_dir"]
    input_path = os.path.join(work, "input.mp4")
    out_path = os.path.join(work, "erased.mp4")
    area = job.get("area")
    band = None if not area or area == "whole" else tuple(area)
    ranges = job.get("ranges")

    def work_now(log):
        # Step lines with their seconds, as a dub's job file has (Mac and
        # Windows, 2026-11-29: an erase's file had none).
        if not ranges:
            with timed_step(log, "1/1", "erase", area="whole" if band is None else "band"):
                check = eraser.run_erase(input_path, out_path, band, log=log, cancel_check=cancel_check)
        else:
            part, part_out = os.path.join(work, "part.mp4"), os.path.join(work, "part_erased.mp4")
            with timed_step(log, "1/3", "cut", parts=len(ranges)):
                shutil.copyfile(input_path, part)
                media.cut_ranges(part, ranges)
            with timed_step(log, "2/3", "erase", area="whole" if band is None else "band"):
                check = eraser.run_erase(part, part_out, band, log=log, cancel_check=cancel_check)
            with timed_step(log, "3/3", "put back"):
                media.put_back(input_path, part_out, ranges, out_path)
            for p in (part, part_out):
                os.remove(p)
            if check and check.get("sample_times"):
                check["sample_times"] = [_whole_time(at, ranges) for at in check["sample_times"]]
        if check:
            # What the eraser found when it looked at its own work. Stamped on
            # the record rather than returned, so it is in job.json and outlives
            # the run -- the screen and the agent both read it there.
            state.job_store.update(job["id"], check=check)
            state.job_store.persist(job["id"], work)
        # Same shape a dub's result has: out_path is how every reader --
        # Projects, the delete route, the agent -- finds a job's folder.
        return {"out_path": out_path}

    return work_now
