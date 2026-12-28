"""Everything a finished job hands back, and the subtitles that go on it:
the /api/dub/result downloads (dub, original, srt, subtitled, preview), the
per-job subtitle style, and the standalone /api/subtitles routes the Dub Agent
uses on any video file.

One module because they are one job: the burn helpers below (_norm_preset,
_write_burn_ass, _filter_path) draw the subtitles for the standalone burn, the
subtitled export and the Export dialog's preview alike.

Lifted out of app/main.py unchanged (2026-09-06). The names it shares with
other routers come from the module that owns each: the job store from
app/state.py, the Perso client from app.perso_client, the key check from
app.engines_status, the ffprobe call from app/media.py, and work_dir_of from
app/api/_shared.py. All but the last are imported as MODULES and read at call
time -- the tests fake them by setting attributes on the module object, which
every importer sees because there is only ever one module object.
"""
import contextlib
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
from typing import Optional

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app import engines_status, media, perso_client, state
from app import ratio as ratio_lib
from app.api._shared import free_path, ratio_errors_as_http, require_video, work_dir_of
from app.i18n import t
from app.jobs import JobKind, JobStatus, kind_of
from app.perso_client import (
    PersoCreditExhaustedError,
    PersoInvalidKeyError,
    PersoUnavailableError,
    perso_to_cues,
)
from app.stt_local import transcribe_local
from app.subtitle_ass import PRESETS as SUBTITLE_PRESETS
from app.subtitle_ass import build_ass
from app.text.srt import build_srt

logger = logging.getLogger("persodub.api.results")

router = APIRouter()


# ---------------------------------------------------------------------------
# Subtitles out of a plain video file, through Perso STT. These two routes are
# the agent's extract_subtitles tool: /estimate names the price (nothing is
# spent), /extract does the paid work. The .srt lands next to the video and an
# existing file is never written over.
# ---------------------------------------------------------------------------

class SubtitleExtractRequest(BaseModel):
    video_path: str
    # "perso" (paid, better quality) or "local" (free Whisper on this machine).
    engine: str = "perso"


def _subtitle_video(video_path: str, engine: str) -> str:
    """The checks both routes share, ending in the file's real path."""
    if engine not in ("perso", "local"):
        raise HTTPException(status_code=422, detail=t("Unknown engine: {engine}", engine=engine))
    if engine == "perso" and not engines_status.perso_available():
        raise HTTPException(status_code=422,
                            detail=t("Perso is not set up. Add the API key in Settings first."))
    path = os.path.expanduser(video_path)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=t("No such video: {path}", path=video_path))
    return path


@router.get("/api/subtitles/estimate")
def subtitles_estimate(video_path: str, engine: str = "perso"):
    """What extracting this video's subtitles would cost, before spending it.

    Perso: 0.05 credits per second -- Perso's price table (perso.ai/pricing),
    read 2026-11-10 -- quoted up to a tenth, never under what is taken.
    Local Whisper is free, so its estimate is 0.
    The balance is best-effort: a workspace that will not answer must not
    block the question.
    """
    path = _subtitle_video(video_path, engine)
    try:
        seconds = media.video_duration(path)
    except Exception:
        raise HTTPException(status_code=422,
                            detail=t("That file does not look like a video."))
    if engine == "local":
        return {"seconds": seconds, "credits_estimate": 0, "credits_balance": None}
    balance = tier = None
    try:
        ws = perso_client.PersoClient().describe_workspace()
        balance = ws.get("credits") if ws else None
        tier = ws.get("tier") if ws else None
    except Exception as e:
        # An estimate without a balance still answers the question that was
        # asked; the type is all a bug report needs, and a Perso error's text
        # can carry the request (and so the key).
        logger.debug("No Perso credit balance for this estimate (%s)", type(e).__name__)
    # The plan prices a Perso dubbing nobody chose a model for
    # (app/mcp_server.py _dub_question, app/languages.py model_for).
    return {"seconds": seconds,
            "credits_estimate": math.ceil(round(seconds * 0.5, 6)) / 10,
            "credits_balance": balance, "tier": tier}


@router.post("/api/subtitles/extract")
def subtitles_extract(body: SubtitleExtractRequest):
    """Transcribe one video on Perso and write the result beside it as .srt.

    THIS SPENDS PERSO CREDITS. The confirmation lives in the agent tool (the
    same needs_confirmation pattern as change_speaker); by the time this route
    is called the user has already said yes.
    """
    path = _subtitle_video(body.video_path, body.engine)
    # A paid call that left no line anywhere, done or failed (2026-12-08). No name of the video: its engine only.
    logger.info("SUBTITLES extract START engine=%s", body.engine)
    ws = pc = None
    try:
        if body.engine == "local":
            cues = transcribe_local(path)
            if not cues:
                raise RuntimeError(t("Whisper heard no speech in this video."))
        else:
            pc = perso_client.PersoClient()
            ws = perso_client.begin_credit_watch(pc)
            cues = perso_to_cues(pc.transcribe(path))
            perso_client.note_credits(ws, pc, logger.info, "Perso subtitles")
            if not cues:
                raise RuntimeError(t("Perso heard no speech in this video."))
    except (PersoCreditExhaustedError, PersoInvalidKeyError, PersoUnavailableError) as e:
        # The sentences a dub says for the same three, in the user's language;
        # Perso's own English, with its HTTP code, is for the log.
        logger.warning("Subtitles through Perso refused: %s", e)
        said = (t("Perso credits are used up. Recharge to continue.") if isinstance(e, PersoCreditExhaustedError)
                else t("Perso rejected the API key. Open Settings and check the key.")
                if isinstance(e, PersoInvalidKeyError)
                else t("Perso's server is temporarily unavailable. Try again in a few minutes."))
        raise HTTPException(status_code=409, detail=said)
    except Exception as e:
        logger.warning("SUBTITLES extract FAILED engine=%s (%s)", body.engine, type(e).__name__)
        raise HTTPException(status_code=503,
                            detail=t("Could not transcribe this video ({reason}).", reason=str(e)[:120]))
    finally:
        perso_client.end_credit_watch(ws, pc, logger.info)   # a call that failed says what it spent too
    out = free_path(os.path.splitext(path)[0], ".srt")
    with open(out, "w", encoding="utf-8") as f:
        f.write(build_srt(cues))
    logger.info("SUBTITLES extract DONE engine=%s lines=%d", body.engine, len(cues))
    return {"srt_path": out, "lines": len(cues)}


class SubtitleBurnRequest(BaseModel):
    video_path: str
    srt_path: str = ""
    preset: str = "clean"
    pos: Optional[float] = None
    size: Optional[float] = None


# The font must hold Korean: each platform's own gothic, with Noto for the
# Linux server case. The presets themselves are the official plugin's ten,
# ported in app/subtitle_ass.py.
_BURN_FONT = ("Apple SD Gothic Neo" if sys.platform == "darwin"
              else "Malgun Gothic" if sys.platform == "win32"
              else "Noto Sans CJK KR")
# The first three styles shipped under our own names for a day (2026-09-01);
# anything stored or asked for under those keeps working.
_PRESET_ALIASES = {"variety": "neon-yellow", "box": "sticker"}


def _norm_preset(preset: str) -> str:
    preset = _PRESET_ALIASES.get(preset, preset)
    if preset not in SUBTITLE_PRESETS:
        raise HTTPException(status_code=422,
                            detail=t("preset must be one of: {presets}",
                                     presets=", ".join(sorted(SUBTITLE_PRESETS))))
    return preset


def _video_dims(path: str):
    """The video's width and height, for drawing subtitles in its own
    coordinates. Unreadable file: a plain 1080p canvas -- fractions keep
    everything proportional."""
    try:
        w, h = media.probe_size(path, timeout=30)
        if w > 0 and h > 0:
            return w, h
    except Exception as e:
        logger.debug("Could not read the video's size, falling back to 1920x1080 (%s)",
                     type(e).__name__)
    return 1920, 1080


# One srt timing line, e.g. "00:00:01,500 --> 00:00:03,000". Both readers
# below use it: _srt_cues to pull the cues out, _retimed_srt to write new ones
# back in.
_SRT_TIMING = re.compile(
    r"(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)")


def _srt_cues(path: str):
    """The srt as [{start, end, text}], in block order."""
    with open(path, encoding="utf-8-sig") as f:
        blocks = f.read().split("\n\n")
    cues = []
    for block in blocks:
        m = _SRT_TIMING.search(block)
        if not m:
            continue
        h1, m1, s1, ms1, h2, m2, s2, ms2 = (int(g) for g in m.groups())
        text = block[m.end():].strip()
        cues.append({"start": h1 * 3600 + m1 * 60 + s1 + ms1 / 1000.0,
                     "end": h2 * 3600 + m2 * 60 + s2 + ms2 / 1000.0,
                     "text": text})
    return cues


def _write_burn_ass(srt: str, preset: str, pos, size, work: str, video: str,
                    box_width=None, line_widths=None, layout=None) -> str:
    """The styled .ass beside the job, rebuilt for every burn (cheap)."""
    w, h = _video_dims(video)
    ass = build_ass(_srt_cues(srt), preset, width=w, height=h,
                    pos=pos, size=size, font=_BURN_FONT,
                    box_width=box_width, line_widths=line_widths, layout=layout)
    out = os.path.join(work, "subtitle_render.ass")
    with open(out, "w", encoding="utf-8") as f:
        f.write(ass)
    return out


def _filter_path(path: str) -> str:
    """A file path as ffmpeg's filter parser wants it.

    Inside -vf, backslash starts an escape, colon ends the argument and an
    apostrophe ends the quoted run -- all three appear in real paths (Windows
    drives, "it's.srt")."""
    return path.replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def _check_pos_size(pos: Optional[float], size: Optional[float]) -> None:
    if pos is not None and not 0 <= pos <= 100:
        raise HTTPException(status_code=422, detail=t("pos must be between 0 and 100"))
    if size is not None and not 50 <= size <= 300:
        raise HTTPException(status_code=422, detail=t("size must be between 50 and 300"))


def _pos_size_suffix(pos: Optional[float], size: Optional[float]) -> str:
    """The cache-name tail: every position and size is its own file."""
    return (("" if pos is None else "-p%d" % round(pos))
            + ("" if size is None else "-s%d" % round(size)))


@router.post("/api/subtitles/burn")
def subtitles_burn(body: SubtitleBurnRequest):
    """Lay an .srt onto a video as a new file beside the original.

    The srt defaults to the video's own name next to it -- exactly where
    /api/subtitles/extract leaves one. Rendering text onto frames forces a
    re-encode (same x264 settings as the clip route); the audio is untouched
    and copied through. An audio file (a dubbing takes those) has no picture
    to lay them on and is refused with 422.
    """
    preset = _norm_preset(body.preset)
    path = os.path.expanduser(body.video_path)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=t("No such video: {path}", path=body.video_path))
    require_video(path)
    base, ext = os.path.splitext(path)
    srt = os.path.expanduser(body.srt_path) if body.srt_path else base + ".srt"
    if not os.path.isfile(srt):
        raise HTTPException(status_code=404,
                            detail=t("No subtitle file to lay on. Extract subtitles "
                                     "first, or name an .srt file."))
    out = free_path("%s-sub-%s" % (base, preset), ext or ".mp4")
    _check_pos_size(body.pos, body.size)
    work = os.path.dirname(path)
    ass = _write_burn_ass(srt, preset, body.pos, body.size, work, path)
    vf = "ass=filename='%s'" % _filter_path(ass)
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
           "-i", path, "-vf", vf,
           *media.x264_args("20", ["-c:a", "copy"]), out]
    try:
        run = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    finally:
        # It is written beside the user's own video: only the result stays there (F42, 2026-11-29).
        with contextlib.suppress(OSError):
            os.remove(ass)
    if run.returncode != 0:
        raise HTTPException(status_code=503,
                            detail=media._failure(t("ffmpeg could not subtitle this video"), run.stderr,
                                                  (path, ass, out)))
    return {"out_path": out, "preset": preset}


def _target_code(job: dict) -> str:
    return job.get("language_code") or "out"


def _sound_stem(job: dict) -> str:
    """"dub_<code>", or "voice_<code>" for a voice made from text: no dubbing is in it. The header's name is the
    one a download is saved under, whatever the link asked for (Windows, 2026-12-11)."""
    return ("voice_" if kind_of(job) == JobKind.VOICE else "dub_") + _target_code(job)


def _file_stem(job: dict) -> str:
    """The downloads' name before the look: "dub_<code>" for a dubbing ("voice_<code>" for a voice), plain
    "video" for a video with the user's own subtitles (kind "captions")."""
    return "video" if kind_of(job) == JobKind.CAPTIONS else _sound_stem(job)


# The file at these two addresses changes (a line made again, a voice put on another video) and the browser,
# told nothing, kept the one before by its own guess: the work screen played the old video after Change the video
# (Windows and Mac, 2026-12-12). Asked again each time, an unchanged file is still answered 304.
_ASK_AGAIN = {"Cache-Control": "no-cache"}


def _is_audio(job: dict) -> bool:
    """An audio project: sound with no picture, as its record says (`media`,
    written once when the file came in). Its result is dubbed.wav and its
    input.mp4 holds an audio file, so neither is served as a video."""
    return job.get("media") == "audio"


def _only_with_a_video() -> HTTPException:
    """What an audio project answers to anything that needs a picture."""
    return HTTPException(status_code=409, detail=t("Only for projects with a video."))


def _listed(value: str, allowed) -> Optional[str]:
    """`value` as `allowed` itself spells it, or None when it is not listed.
    What goes into a file name below is then the list's own word, never the
    caller's."""
    return next((own for own in allowed if own == value), None)


@router.get("/api/dub/result/{jid}")
def dub_result(jid: str, ratio: Optional[str] = None):
    """Return the finished dubbed file -- inside a canvas of `ratio` when one
    is asked for (app/ratio.py), exactly as it is otherwise."""
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    if j["status"] != JobStatus.DONE:
        raise HTTPException(status_code=409, detail=t("Job not finished yet"))
    out = (j.get("result") or {}).get("out_path")
    if not out or not os.path.exists(out):
        raise HTTPException(status_code=404, detail=t("Result file not found"))
    if _is_audio(j):
        # The dubbed sound itself. There is no picture to put in a canvas.
        with ratio_errors_as_http():
            if ratio_lib.wanted(ratio):
                raise _only_with_a_video()
        return FileResponse(out, media_type=media.AUDIO_MIME["wav"], headers=_ASK_AGAIN,
                            filename=_sound_stem(j) + ".wav")
    with ratio_errors_as_http():
        out = ratio_lib.padded_copy(out, os.path.dirname(out), ratio)
    return FileResponse(out, media_type="video/mp4", headers=_ASK_AGAIN,
                        filename=_sound_stem(j) + ".mp4")


@router.get("/api/dub/result/{jid}/audio")
def dub_result_audio(jid: str, format: str = "mp3", download: int = 0):
    """The dubbed video's sound alone, in one of the four formats of
    media.AUDIO_CODECS (mp3, wav, flac, m4a), built on first ask. An audio
    project's is its result in that format.

    Kept in the job's folder as dub-audio.<format> and made again when a remade
    line has changed the video it came from.
    """
    fmt = _listed(format, media.AUDIO_CODECS)
    if fmt is None:
        raise HTTPException(status_code=422, detail=t("Audio is saved as MP3, WAV, FLAC or M4A."))
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    if j["status"] != JobStatus.DONE:
        raise HTTPException(status_code=409, detail=t("Job not finished yet"))
    out = (j.get("result") or {}).get("out_path")
    if not out or not os.path.exists(out):
        raise HTTPException(status_code=404, detail=t("Result file not found"))
    built = os.path.join(os.path.dirname(out), "dub-audio." + fmt)
    if _stale(built, out):
        try:
            media.run_new_file(media.audio_command(out, built, fmt), 0, t("Could not save the audio"))
        except RuntimeError as e:
            raise HTTPException(status_code=503, detail=str(e))
    filename = "%s.%s" % (_sound_stem(j), fmt)
    headers = ({"Content-Disposition": 'attachment; filename="%s"' % filename}
               if download else None)
    return FileResponse(built, media_type=media.AUDIO_MIME[fmt], headers=headers)


# What the separation stage left in the job's folder (app/separate.py and
# Perso's separation both write these two names), by the word each goes out
# under. They are the sound of the video the dubbing was made from, which is
# already the kept parts only.
_STEMS = {"voice": "vocals.wav", "background": "background.wav"}


def _stem_job(jid: str):
    """The finished dubbing and its folder, or the HTTPException that says why
    not. A finished Separate audio job has the same two files and answers the
    same way: they are the whole of what it made."""
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    if kind_of(j) not in (JobKind.DUB, JobKind.SEPARATE):
        raise HTTPException(status_code=409, detail=t("Only a dubbing has these."))
    if j["status"] != JobStatus.DONE:
        raise HTTPException(status_code=409, detail=t("Job not finished yet"))
    return j, work_dir_of(j)


@router.get("/api/dub/result/{jid}/stems")
def dub_result_stems(jid: str):
    """Which of the two the job still has: the Export dialog shows a row for
    each that is there. A dubbing made wholly on Perso has neither."""
    _, work = _stem_job(jid)
    return {which: os.path.isfile(os.path.join(work, name)) for which, name in _STEMS.items()}


@router.get("/api/dub/result/{jid}/stem/{which}")
def dub_result_stem(jid: str, which: str, format: str = "mp3"):
    """The original video's speech alone ("voice") or everything but the
    speech ("background"), in one of the four formats of media.AUDIO_CODECS,
    built on first ask and kept in the job's folder as stem-<which>.<format>."""
    fmt = _listed(format, media.AUDIO_CODECS)
    if fmt is None:
        raise HTTPException(status_code=422, detail=t("Audio is saved as MP3, WAV, FLAC or M4A."))
    stem = _listed(which, _STEMS)
    if stem is None:
        raise HTTPException(status_code=404, detail=t("No such audio."))
    j, work = _stem_job(jid)
    src = os.path.join(work, _STEMS[stem])
    if not os.path.isfile(src):
        raise HTTPException(status_code=404, detail=t("This project no longer has that audio."))
    built = os.path.join(work, "stem-%s.%s" % (stem, fmt))
    if _stale(built, src):
        try:
            media.run_new_file(media.audio_command(src, built, fmt), 0, t("Could not save the audio"))
        except RuntimeError as e:
            raise HTTPException(status_code=503, detail=str(e))
    return FileResponse(built, media_type=media.AUDIO_MIME[fmt],
                        filename="%s_%s.%s" % (j.get("project") or "project", stem, fmt))


@router.get("/api/dub/result/{jid}/original")
def dub_result_original(jid: str, download: int = 0):
    """Return this job's source video.

    Served for every job, running or finished: the running screen plays it
    blurred behind the progress card, and the finished screen puts it beside
    the dub. Read from the job's own workspace folder, which exists from the
    moment the job starts -- long before there is any result to look next to.

    ?download=1 (the "Download original" button) stays link-only: a file the
    user uploaded is already on their machine, so offering it back is noise;
    a video pulled from a link is the only original they cannot otherwise get.
    """
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    if download and not j.get("from_link"):
        raise HTTPException(status_code=404,
                            detail=t("This project started from a file you already have"))
    work_dir = work_dir_of(j)
    original = os.path.join(work_dir, "input.mp4") if work_dir else ""
    if not original or not os.path.exists(original):
        raise HTTPException(status_code=404, detail=t("Original file not found"))
    if _is_audio(j):
        # input.mp4 keeps that name whatever it holds: the user's own file,
        # or FLAC once it has been cut. A browser told video/mp4 that finds a
        # WAV may refuse to play it, so the file is asked what it is.
        fmt = media.audio_format(original)
        if fmt:
            return FileResponse(original, media_type=media.AUDIO_MIME[fmt], filename="org." + fmt,
                                headers=_ASK_AGAIN)
    return FileResponse(original, media_type="video/mp4", filename="org.mp4", headers=_ASK_AGAIN)


@router.get("/api/dub/result/{jid}/srt")
@router.head("/api/dub/result/{jid}/srt", include_in_schema=False)
def dub_result_srt(jid: str, download: int = 0):
    """Return the translated subtitles used for the dub, as plain text.

    HEAD as well as GET: the Export dialog only needs to know whether this job
    has subtitles at all, and asking with GET downloaded the whole file to throw
    it away. FastAPI does not add HEAD to a GET route by itself.

    run_dub()'s result dict doesn't carry the srt path, but it
    always writes/copies it into the same job workspace folder as out_path, under
    one of two fixed names: "translated.srt" (auto-translated) or "sub.srt" (the
    caller's own pre-translated subtitles, see app/api/dub.py's dub_start). Looked up by
    filename here rather than changing run_dub's return shape.
    """
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    if j["status"] != JobStatus.DONE:
        raise HTTPException(status_code=409, detail=t("Job not finished yet"))
    out = (j.get("result") or {}).get("out_path")
    if not out:
        raise HTTPException(status_code=404, detail=t("Result file not found"))
    work_dir = os.path.dirname(out)
    # edited.srt first: once the user has fixed lines, THAT is the script the
    # remade voices speak, and the one every export should carry (2026-09-01).
    for name in ("edited.srt", "translated.srt", "sub.srt"):
        candidate = os.path.join(work_dir, name)
        if os.path.exists(candidate):
            with open(candidate, encoding="utf-8-sig") as f:
                text = f.read()
            headers = None
            if download:
                headers = {"Content-Disposition":
                           f'attachment; filename="{_file_stem(j)}.srt"'}
            return Response(content=text,
                            media_type="text/plain; charset=utf-8",
                            headers=headers)
    raise HTTPException(status_code=404, detail=t("Subtitle file not found"))


def _subtitled_sources(jid: str):
    """The finished video and the script to lay on it, or the HTTPException
    that says why not. Shared by the subtitled export and its preview. An
    audio project has no video to lay it on."""
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    if _is_audio(j):
        raise _only_with_a_video()
    if j["status"] != JobStatus.DONE:
        raise HTTPException(status_code=409, detail=t("Job not finished yet"))
    out = (j.get("result") or {}).get("out_path")
    if not out or not os.path.exists(out):
        raise HTTPException(status_code=404, detail=t("Result file not found"))
    work = os.path.dirname(out)
    for name in ("edited.srt", "translated.srt", "sub.srt"):
        srt = os.path.join(work, name)
        if os.path.exists(srt):
            return j, out, srt, work
    raise HTTPException(status_code=404, detail=t("Subtitle file not found"))


def _stale(built: str, *sources: str) -> bool:
    """The built file is missing, or something it was built from is newer."""
    if not os.path.exists(built):
        return True
    made = os.path.getmtime(built)
    return any(os.path.getmtime(src) > made for src in sources)


def _drawn_differently(built: str, ass: str) -> bool:
    """The .ass a file was burned from is kept beside it (<built>.ass); the
    .ass we would burn today being different means an update changed how the
    subtitles are drawn, and the file must be made again -- the sources'
    clocks alone called it fresh after the 2026-09-08 font-size fix."""
    try:
        with open(built + ".ass", encoding="utf-8") as f:
            kept = f.read()
    except OSError:
        return True
    with open(ass, encoding="utf-8") as f:
        return f.read() != kept


@router.get("/api/dub/result/{jid}/subtitled")
def dub_result_subtitled(jid: str, preset: Optional[str] = None, download: int = 0,
                         pos: Optional[float] = None, size: Optional[float] = None,
                         ratio: Optional[str] = None):
    """The dubbed video with its subtitles laid on, built on first ask.

    Lives in the job's own folder as subtitled-<preset>.mp4 and is served from
    there afterwards; a remade video or an edited script makes it stale and it
    is built again. The edited script wins over the original -- it is what the
    remade voices actually say.
    """
    j, out, srt, work, preset, pos, size, sources, stored = _resolved_burn_inputs(
        jid, preset, pos, size)
    # A picked ratio pads the picture AFTER the subtitles are drawn on it, so
    # they sit where the player showed them; each ratio is a file of its own.
    with ratio_errors_as_http():
        pad = ratio_lib.pad_filter_for(out, ratio)
    built = os.path.join(work, "subtitled-%s%s%s.mp4" % (
        preset, _pos_size_suffix(pos, size), "-r" + ratio.replace(":", "x") if pad else ""))
    ass = _write_burn_ass(srt, preset, pos, size, work, out,
                          stored["boxWidth"], stored["widths"], stored["layout"])
    if _stale(built, *sources) or _drawn_differently(built, ass):
        run = subprocess.run(
            ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
             "-i", out, "-vf", "ass=filename='%s'" % _filter_path(ass) + ("," + pad if pad else ""),
             *media.x264_args("20", ["-c:a", "copy"]), built],
            capture_output=True, text=True, encoding="utf-8", errors="replace")
        if run.returncode != 0:
            raise HTTPException(status_code=503,
                                detail=media._failure(t("ffmpeg could not subtitle this video"), run.stderr,
                                                      (out, ass, built)))
        shutil.copyfile(ass, built + ".ass")
    filename = "%s-sub-%s.mp4" % (_file_stem(j), preset)
    headers = ({"Content-Disposition": 'attachment; filename="%s"' % filename}
               if download else None)
    return FileResponse(built, media_type="video/mp4", headers=headers)


# Off until the user turns them on (owner, 2026-10-23): a dub plays clean.
_SUBTITLE_STYLE_DEFAULTS = {"enabled": False, "preset": "clean",
                            "pos": None, "size": None, "cues": {},
                            "boxWidth": None, "widths": {}, "layout": {}}


def _check_layout(layout) -> None:
    """The player's measurement of each line -- the words it measured, the
    lines they broke into, and the box in em of the font size. Shape only:
    the burn ignores an entry whose words the script no longer says."""
    if not isinstance(layout, dict):
        raise HTTPException(status_code=422, detail=t("layout must be an object"))
    for k, lay in layout.items():
        ok = (isinstance(lay, dict) and isinstance(lay.get("text"), str)
              and isinstance(lay.get("lines"), list)
              and all(isinstance(l, str) for l in lay["lines"])
              and isinstance(lay.get("w"), (int, float)) and isinstance(lay.get("h"), (int, float))
              # A line with no words ("Not translated") measures 0 wide; the
              # burn draws nothing for it, so it must not refuse the whole
              # style (Windows D12, 2026-10-07).
              and (lay["w"] > 0 or not lay["text"].strip()) and lay["w"] <= 1000
              and 0 < lay["h"] <= 1000
              and (lay.get("weight") is None
                   or (isinstance(lay["weight"], int) and 100 <= lay["weight"] <= 900)))
        if not ok:
            raise HTTPException(status_code=422,
                                detail=t("layout {field} needs text, lines, a box (w, h) in em,"
                                         " and a weight of 100..900 if any", field=k))


def _subtitle_style_file(jid: str) -> str:
    j = state.job_store.get(jid)
    if j is None:
        raise HTTPException(status_code=404, detail=t("Unknown job: {jid}", jid=jid))
    out = (j.get("result") or {}).get("out_path")
    if not out:
        raise HTTPException(status_code=404, detail=t("Result file not found"))
    return os.path.join(os.path.dirname(out), "subtitle_style.json")


def _load_subtitle_style(work: str) -> dict:
    try:
        with open(os.path.join(work, "subtitle_style.json"), encoding="utf-8") as f:
            return {**_SUBTITLE_STYLE_DEFAULTS, **json.load(f)}
    except (OSError, ValueError):
        return dict(_SUBTITLE_STYLE_DEFAULTS)


@router.get("/api/dub/jobs/{jid}/subtitle_style")
def subtitle_style_get(jid: str):
    """How this job's subtitles should look -- one truth shared by the player
    overlay, the timeline's subtitle lane and the Export dialog."""
    return _load_subtitle_style(os.path.dirname(_subtitle_style_file(jid)))


@router.put("/api/dub/jobs/{jid}/subtitle_style")
def subtitle_style_put(jid: str, body: dict):
    path = _subtitle_style_file(jid)
    merged = {**_SUBTITLE_STYLE_DEFAULTS,
              **{k: v for k, v in (body or {}).items() if k in _SUBTITLE_STYLE_DEFAULTS}}
    merged["preset"] = _norm_preset(merged["preset"])
    _check_pos_size(merged["pos"], merged["size"])
    if merged["boxWidth"] is not None and not 10 <= merged["boxWidth"] <= 100:
        raise HTTPException(status_code=422, detail=t("boxWidth must be between 10 and 100"))
    if not isinstance(merged["widths"], dict):
        raise HTTPException(status_code=422, detail=t("widths must be an object"))
    for k, w in merged["widths"].items():
        try:
            w = float(w)
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail=t("width {field} must be a number", field=k))
        if not 10 <= w <= 100:
            raise HTTPException(status_code=422, detail=t("width {field} must be between 10 and 100", field=k))
    if not isinstance(merged["cues"], dict):
        raise HTTPException(status_code=422, detail=t("cues must be an object"))
    for k, cue in merged["cues"].items():
        try:
            start, end = float(cue["start"]), float(cue["end"])
        except (KeyError, TypeError, ValueError):
            raise HTTPException(status_code=422, detail=t("cue {field} needs start and end", field=k))
        if not 0 <= start < end:
            raise HTTPException(status_code=422, detail=t("cue {field} must start before it ends", field=k))
    _check_layout(merged["layout"])
    with open(path, "w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False)
    return merged


def _fmt_srt_time(sec: float) -> str:
    ms = round(sec * 1000)
    return "%02d:%02d:%02d,%03d" % (ms // 3600000, ms // 60000 % 60,
                                    ms // 1000 % 60, ms % 1000)


def _retimed_srt(srt: str, cues: dict, work: str) -> str:
    """The srt with the user's own timings on the lines they stretched or
    trimmed on the timeline (keyed 1-based, in block order). Written beside
    the original, which stays the record of what the dub said."""
    with open(srt, encoding="utf-8-sig") as f:
        blocks = f.read().split("\n\n")
    n = 0
    for i, block in enumerate(blocks):
        if not _SRT_TIMING.search(block):
            continue
        n += 1
        cue = cues.get(str(n))
        if cue:
            blocks[i] = _SRT_TIMING.sub(
                "%s --> %s" % (_fmt_srt_time(float(cue["start"])),
                               _fmt_srt_time(float(cue["end"]))), block, count=1)
    out = os.path.join(work, "subtitle_timed.srt")
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n\n".join(blocks))
    return out


def _resolved_burn_inputs(jid, preset, pos, size):
    """Query params when given, the stored settings where not -- plus the srt
    (retimed if lines were), and every file the built result depends on."""
    _check_pos_size(pos, size)
    j, out, srt, work = _subtitled_sources(jid)
    stored = _load_subtitle_style(work)
    preset = _norm_preset(preset or stored["preset"])
    pos = stored["pos"] if pos is None else pos
    size = stored["size"] if size is None else size
    _check_pos_size(pos, size)
    style_file = os.path.join(work, "subtitle_style.json")
    sources = [out, srt] + ([style_file] if os.path.exists(style_file) else [])
    if stored["cues"]:
        srt = _retimed_srt(srt, stored["cues"], work)
    return j, out, srt, work, preset, pos, size, sources, stored


def _first_srt_second(srt: str) -> float:
    """When the first line appears, so the preview frame has words on it."""
    with open(srt, encoding="utf-8-sig") as f:
        m = re.search(r"(\d+):(\d+):(\d+)[,.](\d+)", f.read())
    if not m:
        return 0.0
    h, mnt, sec, ms = (int(g) for g in m.groups())
    return h * 3600 + mnt * 60 + sec + ms / 1000.0


@router.get("/api/dub/result/{jid}/subtitle_preview")
def dub_result_subtitle_preview(jid: str, preset: Optional[str] = None,
                                pos: Optional[float] = None,
                                size: Optional[float] = None):
    """One frame of the subtitled video, for the Export dialog's style cards.

    Seeked into the first subtitle line; -copyts keeps the original clock so
    the subtitles filter still knows a line is on screen at that moment.
    """
    j, out, srt, work, preset, pos, size, sources, stored = _resolved_burn_inputs(
        jid, preset, pos, size)
    built = os.path.join(work, "subtitle-preview-%s%s.jpg" % (preset, _pos_size_suffix(pos, size)))
    ass = _write_burn_ass(srt, preset, pos, size, work, out,
                          stored["boxWidth"], stored["widths"], stored["layout"])
    if _stale(built, *sources) or _drawn_differently(built, ass):
        at = _first_srt_second(srt) + 0.5
        run = subprocess.run(
            ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
             "-ss", "%.3f" % at, "-copyts", "-i", out,
             "-vf", "ass=filename='%s',scale=480:-2" % _filter_path(ass),
             "-frames:v", "1", "-q:v", "5", built],
            capture_output=True, text=True, encoding="utf-8", errors="replace")
        if run.returncode != 0:
            raise HTTPException(status_code=503,
                                detail=media._failure(t("ffmpeg could not draw the preview"), run.stderr,
                                                      (out, ass, built)))
        shutil.copyfile(ass, built + ".ass")
    return FileResponse(built, media_type="image/jpeg")
