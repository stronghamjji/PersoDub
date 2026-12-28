"""Voice maker: a script into speech, as a job of its own -- starting one,
following it, changing a line or the voice, hearing it, and saving it.

The ritual is every other job's (app/api/separate.py): the free-space floor, a
folder named the same way, and launch_job to make the record and set the work
going. The work is app/voice_maker.py, and the record's kind is "voice".

Each model is a download of its own; a start without it answers 409 with the
payload a dubbing's start does, and the screen offers the download.
"""
import asyncio
import contextlib
import logging
import os
import shutil
from typing import Literal, Optional

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app import media, perso_tts, state, voice_maker
from app import models as model_store
from app.api import _launch as launch_api
from app.api import chain as chain_api
from app.api._launch import check_space, job_dir, launch_job
from app.api._shared import free_path, work_dir_of
from app.api.dub import _require_voice_engine_running
from app.downloads import save_folder
from app.i18n import t
from app.jobs import JobKind, JobStatus, kind_of
from app.separate_launch import STEMS
from app.settings_env import current_value
from app.text.naming import project_name

router = APIRouter()
logger = logging.getLogger("persodub.api.voice")


def _why(e: Exception) -> str:
    """An exception for the log: its kind, and the HTTP status or the network's own words; never a RuntimeError's,
    which may be a file's name or a line of the script, and the log leaves with the report."""
    if isinstance(e, httpx.HTTPStatusError):
        return "%s %d" % (type(e).__name__, e.response.status_code)
    return "%s: %s" % (type(e).__name__, str(e)[:200]) if isinstance(e, httpx.HTTPError) else type(e).__name__


class Setting(BaseModel):
    """Which voice says it. Left out on a job that has one: as it is."""
    model: Optional[str] = None
    voice: Optional[str] = None
    language: Optional[str] = None


class Start(Setting):
    text: str
    mood: Optional[str] = None      # every line's, to begin with


class LineText(BaseModel):
    text: str


class Mood(BaseModel):
    mood: Optional[str] = None      # one of voice_maker.MOODS; none: said plainly
    line: Optional[int] = None      # none: every line


class Voice(BaseModel):
    voice: str                      # one of the job's model's voices
    line: Optional[int] = None      # none: every line


class Speed(BaseModel):
    speed: float = Field(ge=voice_maker.SPEEDS[0], le=voice_maker.SPEEDS[1])   # times as fast as the take was made
    line: Optional[int] = None      # none: every line


class LineStart(BaseModel):
    start: Optional[float] = None   # seconds on the video; none: right after the line before


class LineLength(BaseModel):
    seconds: Optional[float] = None   # how long the line is heard for; none: as long as it was made


class Place(BaseModel):
    """What a user's Claude sends in one call: a video on this computer, and where lines begin on it."""
    video_path: Optional[str] = None
    from_job: Optional[str] = None   # or what a finished job made: the erased video, back from Erase subtitles
    starts: dict[int, Optional[float]] = {}   # line number -> second; none: right after the line before
    sound: Optional[Literal["background", "none"]] = None   # what of the video's own sound stays under the voice


class SaveRequest(BaseModel):
    dir: Optional[str] = None       # default: the user's Downloads folder
    audio: str = "wav"              # or "mp3", or "mp4": the job's video with the voice on it
    sound: Optional[Literal["background", "none"]] = None  # for mp4: what of the video's own sound stays; none given: as the job has it


def _voice_job(jid: str) -> dict:
    job = state.job_store.get(jid)
    if job is None or kind_of(job) != JobKind.VOICE:
        raise HTTPException(404, t("Unknown job: {jid}", jid=jid))
    return job


def _setting(s: Setting, was: Optional[dict] = None) -> dict:
    """The record's three fields for this choice, or 422 for one the model does not have."""
    was = was or {}
    model = (s.model or was.get("voice_model") or "supertonic").strip().lower()
    m = voice_maker.MODELS.get(model)
    language = (s.language or was.get("language_code") or "").strip().lower()
    # A model changed without a voice named takes its first; the same model keeps the voice it had.
    voice = (s.voice or (was.get("voice_name") if model == was.get("voice_model") else None) or next(iter((m or {}).get("voices", ())), ""))
    if m is None or language not in m["languages"] or not voice_maker.has_voice(model, voice):
        raise HTTPException(422, t("That model, voice or language cannot be chosen here."))
    return {"voice_model": model, "voice_name": voice, "language_code": language}


def _mood(mood: Optional[str]) -> Optional[str]:
    if mood and mood not in voice_maker.MOODS:
        raise HTTPException(422, t("That model, voice or language cannot be chosen here."))
    return mood or None


def _require_ready(model: str) -> None:
    """Refuse before a job is made, not at its first line: the model's files, then the engine itself.
    Perso's model has neither: it needs a Perso API key."""
    if voice_maker.MODELS[model].get("paid"):
        if not current_value("PERSO_API_KEY"):
            raise HTTPException(409, t("Add your Perso API key in Settings first."))
        return
    missing = launch_api.missing_models(False, None, need_tts=True, need_engine=True, voice=model)
    if missing:
        try:
            launch_api.raise_models_needed(missing)
        except HTTPException as e:
            raise HTTPException(409, {**e.detail, "purpose": "making a voice"})
    _require_voice_engine_running()


def _require_idle(job: dict) -> None:
    if job.get("status") in (JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.CANCELLING):
        raise HTTPException(409, t("This project is still running."))


_changing = asyncio.Lock()


async def _alone():
    """One change to a voice at a time. The page sends a drag's PUT while the last one is still laying the video,
    and both wrote the same new file; a line made inside its request (a minute) saved the list it had read over an
    edit made meanwhile; two presses of Make both passed _require_idle (review, 2026-12-12).
    Waited for on the event loop, in the order asked: a thread a waiter (a threading.Lock) left none to let the
    lock go once 40 waited, and the whole app stopped answering (review, 2026-12-12).
    shortcut: one lock for every voice job, a lock a job if two are ever worked on at once."""
    async with _changing:
        yield


def _line(lines: list, n: int) -> dict:
    if not 1 <= n <= len(lines):
        raise HTTPException(404, t("No such line."))
    return lines[n - 1]


def _launch(jid_or_none, work, fields):
    def target(jid, log):
        # The record under the fields: what was set on the job since (its video's sound) is the work's too.
        return voice_maker.work_for({**(state.job_store.get(jid) or {}), **fields, "id": jid},
                                    cancel_check=lambda: state.job_store.is_cancel_requested(jid),
                                    on_notice=lambda n: state.job_store.append_notice(jid, n))(log)
    if jid_or_none is None:
        return launch_job(work, fields, "%s (making a voice)" % fields["project"], target)
    # The same job again, for the lines changed since: its record and folder stay. A Stop pressed on its last
    # run is over with that run: left standing, it stopped every run after it at once (Mac, 2026-12-11).
    # Running in its file before it starts (start() writes "queued" itself when it waits): an app closed on it finds
    # it interrupted, not "done" with nothing made. Written before the start, not beside the job's own writes.
    state.job_store.update(jid_or_none, **fields, status=JobStatus.RUNNING, error=None, result=None, cancel_requested=False)
    state.job_store.persist(jid_or_none, work)
    state.job_store.start(jid_or_none, lambda log: target(jid_or_none, log))
    return jid_or_none


def _view(job: dict) -> dict:
    """The job with its script: each line's words, whether its sound is made
    from them, and how long that sound is."""
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    rows = []
    starts = voice_maker.starts(work, lines)
    for n, line in enumerate(lines, 1):
        made = voice_maker.fresh(job, work, n, line)
        rows.append({"n": n, "text": line["text"], "made": made, "mood": line.get("mood"), "voice": voice_maker.voice_of(job, line),
                     # Where it begins on the video, and whether a person put it there.
                     "start": starts[n - 1], "placed": line.get("start") is not None,
                     # Made once, and then its words or the voice changed.
                     "stale": not made and bool(line.get("made")),
                     # As it is heard: the take at the line's speed (1: as it was made).
                     "speed": line.get("speed") or 1.0,
                     "seconds": round(voice_maker.seconds_of(voice_maker.heard_wav(work, n, line)), 2) if made else None})
    whole = os.path.join(work, voice_maker.OUT_NAME)
    video = os.path.join(work, voice_maker.VIDEO_NAME)
    return {**job, "lines": rows,
            # The speech is still to take out of the video's sound: what a running job with every line made is doing.
            "separating": voice_maker.needs_bed(job, work),
            "video_seconds": round(media.video_duration(video), 2) if os.path.isfile(video) else None,
            "seconds": round(voice_maker.seconds_of(whole), 2) if os.path.isfile(whole) else None}


@router.get("/api/voice/models")
def voice_models():
    """What the screen chooses from: each model with its voices, its
    languages, its size and whether it is on this computer."""
    kit = model_store.kit_dir()
    out = []
    for mid, m in voice_maker.MODELS.items():
        paid = bool(m.get("paid"))
        entry = {} if paid else model_store.find(m["catalog"]) or {}
        out.append({"id": mid, "name": m["name"], "voices": list(m["voices"]), "native": m.get("native", {}), "paid": paid,
                    "moods": list(m.get("moods", ())),
                    "languages": [{"code": c, "name": voice_maker.PERSO_LANGUAGE_NAMES[c]} for c in m["languages"]],
                    "bytes": entry.get("bytes", 0),
                    "ready": paid or bool(kit and entry) and model_store.model_state(entry, kit) == "ready"})
    return {"models": out}


def _perso(ask):
    """Perso's answer, or its refusal as the screen says one: 409 with the sentence."""
    try:
        return ask()
    except (RuntimeError, httpx.HTTPError) as e:
        logger.warning("VOICE PERSO FAILED (%s)", _why(e))
        raise HTTPException(409, getattr(e, "shown", None) or str(e) or t("Could not make the voice."))


@router.get("/api/voice/perso/voices")
def voice_perso_voices(language: str):
    """Perso's voices for a language: read from Perso, not kept in the app."""
    if language not in voice_maker.MODELS["perso"]["languages"]:
        raise HTTPException(422, t("That model, voice or language cannot be chosen here."))
    return {"voices": _perso(lambda: perso_tts.voices(language))}


class Quote(BaseModel):
    text: Optional[str] = None                             # a script not made yet: counted as the lines it becomes
    chars: list[int] = Field(default=[], max_length=200)   # or lengths, one a button that makes


@router.post("/api/voice/perso/quote")
def voice_perso_quote(body: Quote):
    """The credits Perso says each length takes: what Make says before it is pressed. Asked of Perso for every
    length, never worked out here (owner, 2026-12-18)."""
    chars = list(body.chars)
    if body.text is not None:
        chars.append(sum(len(line) for line in voice_maker.split_sentences(body.text[:voice_maker.TEXT_CHARS])))
    return {"chars": chars[-1] if chars else 0,
            "credits": _perso(lambda: {str(n): perso_tts.quote(n) for n in sorted(set(chars)) if n > 0})}


@router.post("/api/voice/preview")
def voice_preview(body: Start):
    """A few words in one voice, to choose by ear: nothing is kept."""
    s = _setting(body)
    text = " ".join((body.text or "").split())[:voice_maker.LINE_CHARS]
    # Perso's voices are heard by their own samples (perso_tts.voices): a few words to choose by ear would cost credits.
    if not voice_maker.speakable(text) or voice_maker.MODELS[s["voice_model"]].get("paid"):
        raise HTTPException(422, t("Write something to make a voice from."))
    _require_ready(s["voice_model"])
    try:
        return Response(voice_maker.speak(s["voice_model"], s["voice_name"], s["language_code"], text), media_type="audio/wav")
    except (RuntimeError, httpx.HTTPError) as e:
        logger.warning("VOICE PREVIEW FAILED model=%s (%s)", s["voice_model"], _why(e))
        raise HTTPException(503, getattr(e, "shown", None) or str(e) or t("Could not make the voice."))


@router.post("/api/voice")
def voice_start(body: Start):
    """Queue a script: every sentence a line, each made in the chosen voice.
    Answers as soon as the job is on the queue; GET /api/voice/{job_id} follows it."""
    if len(body.text or "") > voice_maker.TEXT_CHARS:
        raise HTTPException(422, t("This script is too long. Keep it under {n} characters.", n=voice_maker.TEXT_CHARS))
    lines = voice_maker.split_sentences(body.text)
    if not lines:
        raise HTTPException(422, t("Write something to make a voice from."))
    s = _setting(body)
    if not voice_maker.MODELS[s["voice_model"]].get("paid"):
        # A model on this computer leaves tags out, so a line that is only a tag says nothing: left out of the
        # script, and a script of nothing else is refused here. Queued, it was a failed card on Home (Windows, 2026-12-18).
        lines = [line for line in lines if voice_maker.speakable(voice_maker.AUDIO_TAG.sub(" ", line))]
        if not lines:
            raise HTTPException(422, t("Write something to make a voice from."))
    mood = _mood(body.mood)
    _require_ready(s["voice_model"])
    # By its words: a tag at its start was in the card's name and in the saved file's, "[whispers] ….wav" (K65).
    project = project_name(" ".join(voice_maker.AUDIO_TAG.sub(" ", lines[0]).split())[:30]) or "voice"
    check_space(state.WORKSPACE)
    work = job_dir(project, "voice")
    voice_maker.save(work, [{"text": line, "made": None, **({"mood": mood} if mood else {})} for line in lines])
    fields = {"kind": JobKind.VOICE, "project": project, "day": launch_api.today(), "work_dir": work,
              "from_link": False, **s}
    jid = _launch(None, work, fields)
    return {"job_id": jid, "status": state.job_store.get(jid)["status"]}


@router.get("/api/voice/{jid}")
def voice_job(jid: str):
    return _view(_voice_job(jid))


@router.put("/api/voice/{jid}/lines/{n}", dependencies=[Depends(_alone)])
def voice_edit_line(jid: str, n: int, body: LineText):
    """Change one line's words. Its sound stays the old one until it is made again."""
    job = _voice_job(jid)
    _require_idle(job)
    text = " ".join((body.text or "").split())[:voice_maker.LINE_CHARS]
    if not voice_maker.speakable(text):
        raise HTTPException(422, t("Write something to make a voice from."))
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    _line(lines, n)["text"] = text
    voice_maker.save(work, lines)
    voice_maker.join(job, work, lines)   # the whole is no longer these words
    return _view(job)


@router.put("/api/voice/{jid}/mood", dependencies=[Depends(_alone)])
def voice_mood(jid: str, body: Mood):
    """How one line, or every line, is said. Its sound stays the old one until it is made again."""
    job = _voice_job(jid)
    _require_idle(job)
    mood = _mood(body.mood)
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    for line in lines if body.line is None else [_line(lines, body.line)]:
        line.pop("mood", None)
        if mood:
            line["mood"] = mood
    voice_maker.save(work, lines)
    voice_maker.join(job, work, lines)   # the whole is no longer said this way
    return _view(job)


@router.put("/api/voice/{jid}/lines/{n}/start", dependencies=[Depends(_alone)])
def voice_place_line(jid: str, n: int, body: LineStart):
    """Put one line at a second of the video. Its sound is not made again."""
    job = _voice_job(jid)
    _require_idle(job)
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    line = _line(lines, n)
    if body.start is not None:
        # The others stay where they stand: on the timeline one block is dragged, and the ones after it do not follow.
        for other, start in zip(lines, voice_maker.starts(work, lines)):
            other["start"] = start
    line["start"] = None if body.start is None else max(0.0, round(body.start, 2))
    voice_maker.save(work, lines)
    return _relay(jid)


@router.put("/api/voice/{jid}/lines/{n}/length", dependencies=[Depends(_alone)])
def voice_pace_line(jid: str, n: int, body: LineLength):
    """Make one line longer or shorter: the take it has is played slower or faster (pitch kept, between
    half and twice its speed), not made again."""
    job = _voice_job(jid)
    _require_idle(job)
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    line = _line(lines, n)
    if not voice_maker.fresh(job, work, n, line):
        raise HTTPException(409, t("This voice is not made yet."))
    if job.get("video_name"):
        # The others stay where they stand, as when a block is moved.
        for other, start in zip(lines, voice_maker.starts(work, lines)):
            other["start"] = start
    made = voice_maker.seconds_of(voice_maker.line_wav(work, n))
    try:
        voice_maker.pace(work, n, line, made / body.seconds if (body.seconds or 0) > 0 else 1.0)
    except RuntimeError as e:
        logger.warning("VOICE PACE FAILED job=%s line=%d (%s)", jid, n, _why(e))
        raise HTTPException(503, str(e))
    voice_maker.save(work, lines)
    voice_maker.join(job, work, lines)   # the whole is heard at the new pace too
    return _relay(jid)


@router.put("/api/voice/{jid}/voice", dependencies=[Depends(_alone)])
def voice_voice(jid: str, body: Voice):
    """Who says one line, or every line: a script is a talk between up to five voices (owner, 2026-12-09).
    The line's sound stays the old one until it is made again."""
    job = _voice_job(jid)
    _require_idle(job)
    if not voice_maker.has_voice(job["voice_model"], body.voice):
        raise HTTPException(422, t("That model, voice or language cannot be chosen here."))
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    for line in lines if body.line is None else [_line(lines, body.line)]:
        line["voice"] = body.voice
    if len({voice_maker.voice_of(job, line) for line in lines}) > voice_maker.VOICES_MOST:
        raise HTTPException(422, t("A script can be said in up to {n} voices.", n=voice_maker.VOICES_MOST))
    voice_maker.save(work, lines)
    voice_maker.join(job, work, lines)   # the whole is no longer said by them
    return _view(job)


@router.put("/api/voice/{jid}/speed", dependencies=[Depends(_alone)])
def voice_speed(jid: str, body: Speed):
    """One line, or every line, heard that many times as fast as it was made (pitch kept, nothing made again):
    a number to press, where dragging each block's end is many hands (owner, 2026-12-09)."""
    job = _voice_job(jid)
    _require_idle(job)
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    chosen = list(enumerate(lines, 1)) if body.line is None else [(body.line, _line(lines, body.line))]
    if job.get("video_name"):
        # Every block stays where it stands, as when one is made longer by its end.
        for other, start in zip(lines, voice_maker.starts(work, lines)):
            other["start"] = start
    try:
        for n, line in chosen:
            if os.path.isfile(voice_maker.line_wav(work, n)):
                voice_maker.pace(work, n, line, body.speed)
            else:
                # No take yet: kept, and the take is paced when it is made (voice_maker.make_line).
                line.pop("speed", None)
                if body.speed != 1.0:
                    line["speed"] = body.speed
    except RuntimeError as e:
        logger.warning("VOICE SPEED FAILED job=%s (%s)", jid, _why(e))
        raise HTTPException(503, str(e))
    voice_maker.save(work, lines)
    voice_maker.join(job, work, lines)
    return _relay(jid)


def _relay(jid: str) -> dict:
    """After the video, a line's place or the sound kept changed: the video with the voice on it is made
    again, and the record's result is that file -- what the work screen plays (app/api/results.py)."""
    job = state.job_store.get(jid)
    work = work_dir_of(job)
    if voice_maker.needs_bed(job, work):
        # Taking the speech out of a video is minutes, not a request's worth: the job runs again
        # (no line to make), separates, and lays the voice itself.
        _launch(jid, work, {})
        return _view(state.job_store.get(jid))
    try:
        mixed = voice_maker.lay(job, work, voice_maker.load(work))
    except RuntimeError as e:
        logger.warning("VOICE LAY FAILED job=%s (%s)", jid, _why(e))
        raise HTTPException(503, str(e))
    if mixed:
        # DONE: a job whose separating failed or was stopped is whole again once the sound kept is "none".
        state.job_store.update(jid, status=JobStatus.DONE, error=None, error_shown=None,
                               result={**(job.get("result") or {}), "out_path": mixed})
        state.job_store.persist(jid, work)
    return _view(state.job_store.get(jid))


def _keep_video(job: dict, name: str, write) -> None:
    """The video this voice is laid onto: a copy is kept in the job's folder, in place of the one before."""
    _require_idle(job)
    check_space(state.WORKSPACE)
    path = os.path.join(work_dir_of(job), voice_maker.VIDEO_NAME)
    with open(path + ".tmp", "wb") as f:
        write(f)
    try:
        # The picture's own length (media.video_duration answers a sound file's too, and this must be a video).
        try:
            seconds = media.stream_duration(path + ".tmp", "v:0")
        except ValueError:
            # Matroska and WebM say no length for the stream (the picker offers .mkv, and both were refused as
            # "no video"): the same pictures and sound in an mp4 do.
            media.run_new_file(["ffmpeg", "-y", "-v", "error", "-i", path + ".tmp", "-map", "0:v:0", "-map", "0:a:0?",
                                "-c", "copy", "-f", "mp4", path + ".tmp.mp4"], 0, "mp4")
            os.replace(path + ".tmp.mp4", path + ".tmp")
            seconds = media.stream_duration(path + ".tmp", "v:0")
    except Exception as e:
        logger.warning("VOICE VIDEO UNREADABLE job=%s (%s)", job["id"], _why(e))
        seconds = 0
    if not seconds or seconds <= 0:
        os.remove(path + ".tmp")
        raise HTTPException(422, t("This file has no video in it."))
    voice_maker._again(lambda: os.replace(path + ".tmp", path))   # Windows: the work screen may still be playing the one before
    for stem in STEMS.values():   # the video before's sound, taken apart
        with contextlib.suppress(FileNotFoundError):
            os.remove(os.path.join(work_dir_of(job), stem))
    state.job_store.update(job["id"], video_name=os.path.basename(name or "video.mp4"))
    state.job_store.persist(job["id"], work_dir_of(job))


@router.post("/api/voice/script-file")
def voice_script_file(file: UploadFile = File(...)):
    """A script file's words for the box (srt, txt, md, docx): the screen's Import script."""
    try:
        return {"text": voice_maker.script_text(file.filename, file.file.read(voice_maker.SCRIPT_FILE_BYTES + 1))}
    except ValueError:
        raise HTTPException(422, t("This file cannot be opened as a script. Use an srt, txt, md or docx file of up to 10 MB."))


@router.post("/api/voice/{jid}/video", dependencies=[Depends(_alone)])
def voice_video(jid: str, video: UploadFile = File(...), sound: Optional[Literal["background", "none"]] = Form(None)):
    """The screen's Put on a video: the file, and what the user chose to keep of its own sound before it began."""
    _keep_video(_voice_job(jid), video.filename, lambda f: shutil.copyfileobj(video.file, f))
    if sound is not None:
        state.job_store.update(jid, video_sound=sound)
    return _relay(jid)


@router.post("/api/voice/{jid}/place", dependencies=[Depends(_alone)])
def voice_place(jid: str, body: Place):
    """A video by its path and any number of lines' seconds, in one call (app/mcp_server.py put_voice_on_video)."""
    job = _voice_job(jid)
    _require_idle(job)
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    for n in body.starts:
        _line(lines, n)   # a line that is not there is refused before anything is changed
    if body.video_path:
        path = os.path.expanduser(body.video_path)
        if not os.path.isfile(path):
            raise HTTPException(404, t("No such video: {path}", path=body.video_path))
        with open(path, "rb") as src:
            _keep_video(job, path, lambda f: shutil.copyfileobj(src, f))
    if body.from_job:
        made = state.job_store.get(body.from_job)
        if made is None:
            raise HTTPException(404, t("Unknown job: {jid}", jid=body.from_job))
        if made.get("status") != JobStatus.DONE:
            raise HTTPException(409, t("Job not finished yet"))
        path = chain_api.result_file(body.from_job, made)
        if not path or not os.path.isfile(path):
            raise HTTPException(404, t("Result file not found"))
        with open(path, "rb") as src:
            _keep_video(job, path, lambda f: shutil.copyfileobj(src, f))
    for n, start in body.starts.items():
        _line(lines, n)["start"] = None if start is None else max(0.0, round(start, 2))
    voice_maker.save(work, lines)
    if body.sound is not None:
        state.job_store.update(jid, video_sound=body.sound)
    return _relay(jid)


@router.get("/api/voice/{jid}/video")
def voice_video_file(jid: str):
    path = os.path.join(work_dir_of(_voice_job(jid)), voice_maker.VIDEO_NAME)
    if not os.path.isfile(path):
        raise HTTPException(404, t("No video is attached to this voice."))
    return FileResponse(path, media_type="video/mp4")


@router.post("/api/voice/{jid}/lines/{n}/make", dependencies=[Depends(_alone)])
def voice_make_line(jid: str, n: int, body: Optional[Setting] = None):
    """Make this one line again, now, in the voice sent; in the job's when none is. A voice that is not
    the job's becomes the job's once the line is made in it, and the other lines are then ones to make again:
    the line came back in the old model and still read "changed" (checklist K61, 2026-12-19)."""
    job = _voice_job(jid)
    _require_idle(job)
    work = work_dir_of(job)
    lines = voice_maker.load(work)
    _line(lines, n)
    s = _setting(body, job) if body else {}
    job = {**job, **s}
    _require_ready(job["voice_model"])
    try:
        voice_maker.make_line(job, work, n, lines)
    except (RuntimeError, httpx.HTTPError) as e:   # the engine failed the line: said, not "PersoDub had a problem"
        logger.warning("VOICE LINE FAILED job=%s line=%d model=%s (%s)", jid, n, job["voice_model"], _why(e))
        raise HTTPException(503, getattr(e, "shown", None) or str(e) or t("Could not make the voice."))
    if s:
        state.job_store.update(jid, **s)
        state.job_store.persist(jid, work)
    if voice_maker.join(job, work, lines) and not job.get("video_name"):
        # Stopped or closed on, and now made line by line: whole, and no longer a failure on its card.
        state.job_store.update(jid, status=JobStatus.DONE, error=None, error_shown=None)
        state.job_store.persist(jid, work)
    if voice_maker.needs_bed(job, work):   # minutes of taking a video's speech out are not begun by one line's Make
        return _view(state.job_store.get(jid))
    # Onto its video again: the work screen played, and Download gave, the take from before (review, 2026-12-12).
    return _relay(jid)


@router.post("/api/voice/{jid}/make", dependencies=[Depends(_alone)])
def voice_make(jid: str, body: Setting):
    """Make every line that is not made from its words in this voice: all of
    them after the voice, the model or the language changed, else the changed ones."""
    job = _voice_job(jid)
    _require_idle(job)
    s = _setting(body, job)
    _require_ready(s["voice_model"])
    work = work_dir_of(job)
    fields = {"kind": JobKind.VOICE, "project": job.get("project") or "voice", "work_dir": work, **s}
    # The whole made in the voice before is gone now, not when the new one is done: stopped half way, it was
    # still played and saved as this script's voice.
    voice_maker.join({**job, **s}, work, voice_maker.load(work))
    _launch(jid, work, fields)
    return {"job_id": jid, "status": state.job_store.get(jid)["status"]}


def _sound(path: str):
    if not os.path.isfile(path):
        raise HTTPException(404, t("This voice is not made yet."))
    return FileResponse(path, media_type="audio/wav")


@router.get("/api/voice/{jid}/lines/{n}/audio")
def voice_line_audio(jid: str, n: int):
    work = work_dir_of(_voice_job(jid))
    return _sound(voice_maker.heard_wav(work, n, _line(voice_maker.load(work), n)))


@router.get("/api/voice/{jid}/audio")
def voice_audio(jid: str):
    return _sound(os.path.join(work_dir_of(_voice_job(jid)), voice_maker.OUT_NAME))


@router.post("/api/voice/{jid}/save", dependencies=[Depends(_alone)])
def voice_save(jid: str, body: SaveRequest):
    """Save the whole voice as one wav or mp3 where the user keeps their files,
    named after the project and never written over an existing one."""
    job = _voice_job(jid)
    _require_idle(job)
    work = work_dir_of(job)
    out = os.path.join(work, voice_maker.OUT_NAME)
    if not os.path.isfile(out):
        raise HTTPException(404, t("This voice is not made yet."))
    video = os.path.join(work, voice_maker.VIDEO_NAME)
    if body.audio == "mp4" and not os.path.isfile(video):
        raise HTTPException(404, t("No video is attached to this voice."))
    if body.audio != "mp4" and body.audio not in media.AUDIO_CODECS:
        raise HTTPException(422, t("Audio is saved as MP3, WAV, FLAC or M4A."))
    project = job.get("project") or "voice"
    folder = save_folder(body.dir or "", job.get("day") or launch_api.today(), project)
    try:
        os.makedirs(folder, exist_ok=True)
    except OSError as e:   # a folder a user's Claude named that cannot be: said, not "PersoDub had a problem"
        raise HTTPException(422, t("Could not open the folder: {reason}", reason=e.strerror or str(e)))
    dest = free_path(os.path.join(folder, project), "." + body.audio)
    if body.audio == "mp4":
        lines = voice_maker.load(work)
        placed = list(zip((voice_maker.heard_wav(work, n, line) for n, line in enumerate(lines, 1)), voice_maker.starts(work, lines)))
        kept = {**job, **({"video_sound": body.sound} if body.sound else {})}
        if voice_maker.needs_bed(kept, work):
            raise HTTPException(409, t("The video's background sound is not made yet."))
        length = media.video_duration(video)
        command = voice_maker.video_command(video, [(voice_maker.track(work, placed, length), 0.0)], dest, voice_maker.bed(kept, work), length)
    else:
        command = media.audio_command(out, dest, body.audio)
    try:
        media.run_new_file(command, 0, t("Could not save the audio"))
    except RuntimeError as e:
        logger.warning("VOICE EXPORT FAILED job=%s audio=%s (%s)", jid, body.audio, _why(e))
        raise HTTPException(503, str(e))
    return {"path": dest}
