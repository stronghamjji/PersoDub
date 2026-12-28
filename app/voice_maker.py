"""Voice maker: a script the user wrote, spoken line by line in one of a
model's own voices. No video and no copied voice.

A job's folder holds the script (voice_lines.json), one wav a line, and all of
them joined (voice.wav) once every line is made. A line remembers what it was
made from -- its words, the model, the voice and the language -- so a change to
any of them shows as a line to make again, and only those are made.
"""
import audioop
import html
import io
import json
import logging
import os
import re
import time
import wave
import zipfile

import httpx

from app import engines_status, media, perso_tts
from app.config import LANGUAGE_NAMES, MOSS_LANGUAGE_NAMES
from app.dub_script import DUB_NAME, MISFIT
from app.engines.base import SynthesisCut, SynthesisRequest
from app.engines.preset import QwenCustomEngine, SupertonicEngine
from app.i18n import both, t
from app.jobs import JobCancelled, shown_error
from app.qwen_assemble import _trim_lead_tail_silence
from app.separate_launch import STEMS, separate
from app.text.srt import build_srt, parse_srt

logger = logging.getLogger("persodub.voice_maker")

LINES_NAME = "voice_lines.json"
OUT_NAME = "voice.wav"
# The video a voice is laid onto and that video with the voice on it, under the names a dubbing's files
# have (with the script, dub_script.DUB_NAME): the work screen's routes play and draw them as they are.
VIDEO_NAME = "input.mp4"
MIX_NAME = "dubbed.mp4"
GAP_SECONDS = 0.3      # the quiet between two lines
LINE_CHARS = 200       # a longer sentence is cut at a comma or a space: one line is one breath
TEXT_CHARS = 20000     # a script longer than this is refused
VOICES_MOST = 5        # how many voices one script is said in (owner, 2026-12-09)
SPEEDS = (0.5, 2.0)    # how much slower or faster a take is played: ffmpeg atempo's range in one pass

# How a line is said (Perso's TTS plan has these five, owner 2026-12-09), as the words Qwen3-TTS CustomVoice is
# told. In English: told in Korean the same voice changed far less (sad: 6.8 s and 176 Hz in English, 5.6 s and
# 222 Hz in Korean, against 4.8 s and 225 Hz with none; Mac, 2026-12-09).
MOODS = {"bright": "Speak in a bright, cheerful tone.", "lively": "Speak in a lively, energetic tone.",
         "whisper": "Speak in a whisper.", "playful": "Speak in a playful, teasing tone.", "sad": "Speak in a sad tone."}

# A language's English name, for every language a model here or Perso's makes a voice in.
PERSO_LANGUAGE_NAMES = {**MOSS_LANGUAGE_NAMES, **perso_tts.MORE_LANGUAGES}
# The languages Supertonic 3 speaks (its config.py, 1.3.1) that this app has a name for.
_SUPERTONIC = ("en", "ko", "ja", "ar", "cs", "da", "de", "el", "es", "fr", "hu", "it", "pl", "pt", "ru", "sv", "tr")
# model -> its catalog entry (app/models_catalog.json), its engine, its voices,
# and its languages as {the app's code: the word its engine takes}.
MODELS = {
    "supertonic": {"name": "Supertonic 3", "catalog": "supertonic-3", "engine": SupertonicEngine(),
                   "voices": ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"],
                   "languages": {c: c for c in MOSS_LANGUAGE_NAMES if c in _SUPERTONIC}},
    # Each voice with the language it grew up in (the model card: best in its own, able in all ten).
    "custom": {"name": "Qwen3-TTS CustomVoice", "catalog": "qwen3-tts-customvoice", "engine": QwenCustomEngine(),
               "voices": ["sohee", "ono_anna", "ryan", "aiden", "vivian", "serena", "uncle_fu", "dylan", "eric"],
               "native": {"sohee": "ko", "ono_anna": "ja", "ryan": "en", "aiden": "en", "vivian": "zh",
                          "serena": "zh", "uncle_fu": "zh", "dylan": "zh", "eric": "zh"},
               "languages": dict(LANGUAGE_NAMES), "moods": MOODS},
    # Perso's own text to speech (app/perso_tts.py): made at Perso with credits, nothing on this computer. Its
    # voices are Perso's list for a language, read when the screen asks, so none are named here.
    # Every language Perso lists voices under: the nineteen a model here speaks first, then Perso's fifty more.
    "perso": {"name": "Perso", "paid": True, "voices": (), "languages": {c: c for c in PERSO_LANGUAGE_NAMES}},
}
# An audio tag as Perso's model acts it ("[laughs]", "[whispers]", "[British accent]"): English words in square
# brackets. A model on this computer reads them aloud as words (Supertonic and Qwen, heard 2026-12-18), so
# there they are left out of what is said.
AUDIO_TAG = re.compile(r"\[[A-Za-z][A-Za-z ,'-]{0,38}\]")


def has_voice(model: str, voice) -> bool:
    """The model can say it in this voice: one of its own, or for Perso any voice of Perso's list (its number and name)."""
    if MODELS[model].get("paid"):
        return bool(perso_tts.VOICE_ID.fullmatch(voice or ""))
    return voice in MODELS[model]["voices"]

_SENTENCE_END = re.compile(r"(?<=[.!?。！？])\s+|(?<=[。！？])|\n+")


def speakable(text: str) -> bool:
    """There is something to say: a letter or a digit. Of "..." or an emoji alone the model makes a word of its
    own ("And", "You": Mac, 2026-12-11)."""
    return any(ch.isalnum() for ch in text)


# A script file, as Perso's own page takes one (its Import script: these four kinds, up to 10 MB; read 2026-12-18).
SCRIPT_FILES = (".srt", ".txt", ".md", ".docx")
SCRIPT_FILE_BYTES = 10 * 1024 * 1024
_SRT_MARKUP = re.compile(r"</?[A-Za-z][^>]*>|\{\\[^}]*\}")            # <i>, <font color=..>, {\an8}: looks, not words
_MD_FENCE_OR_RULE = re.compile(r"\s*(```|~~~).*|\s*([-*_]\s*){3,}")
_MD_LINE_MARK = re.compile(r"^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+")
_MD_LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
_MD_EMPHASIS = re.compile(r"\*+|`+|~~|(?<!\w)_+|_+(?!\w)")
# Word's document as its text: a run's words, a line break, a tab, a paragraph's end. Read as text, not as XML.
_DOCX_PIECE = re.compile(r"<w:t(?:\s[^>]*)?>([^<]*)</w:t>|<w:(?:br|cr)\b[^>]*/>|<w:tab\b[^>]*/>|</w:p>")


def _decoded(data: bytes) -> str:
    """A text file's letters: UTF-8 or UTF-16 by its mark, UTF-8 without one, and what is not UTF-8 as a Korean
    Windows wrote it (cp949: an older subtitle file)."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp949", "replace")


def _docx(data: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            inside = z.getinfo("word/document.xml")
            if inside.file_size > 20 * SCRIPT_FILE_BYTES:   # a small file that unpacks into a huge one is not a script
                raise ValueError(inside.file_size)
            xml = z.read(inside).decode("utf-8", "replace")
    except (zipfile.BadZipFile, KeyError) as e:
        raise ValueError(str(e))
    return html.unescape("".join(m.group(1) if m.group(1) is not None else " " if m.group(0).startswith("<w:tab") else "\n"
                                 for m in _DOCX_PIECE.finditer(xml)))


def script_text(name: str, data: bytes) -> str:
    """A script file as the words for the box, a line of the script a line. As Perso's page reads each kind: a
    subtitle's cue is one line without its number and times, a document's paragraph or table cell is one, markdown
    goes without its marks. Beyond the page: a subtitle's looks (<i>, {\\an8}) and a markdown link's address are left
    out, since a voice would read them aloud. ValueError for a file that is none of the four, too big, or without a word."""
    kind = os.path.splitext(name or "")[1].lower()
    if kind not in SCRIPT_FILES or len(data) > SCRIPT_FILE_BYTES:
        raise ValueError(kind)
    text = _docx(data) if kind == ".docx" else _decoded(data).replace("\r\n", "\n").replace("\r", "\n")
    if kind == ".srt":
        text = _SRT_MARKUP.sub("", "\n".join(cue["text"] for cue in parse_srt(text)))
    if kind == ".md":
        text = "\n".join(_MD_EMPHASIS.sub("", _MD_LINK.sub(r"\1", _MD_LINE_MARK.sub("", line)))
                         for line in text.split("\n") if not _MD_FENCE_OR_RULE.fullmatch(line))
    lines = [" ".join(line.split()) for line in text.split("\n")]
    if not any(speakable(line) for line in lines):
        raise ValueError("nothing to say")
    return "\n".join(line for line in lines if line)


def split_sentences(text: str) -> list:
    """A script as its lines: one sentence a line, and a line break always a new line.
    shortcut: "Mr. Kim" is two lines (the full stop ends one); the user joins them by editing, a list of abbreviations if it comes up."""
    lines = []
    for part in _SENTENCE_END.split(text or ""):
        part = " ".join(part.split())
        while len(part) > LINE_CHARS:
            cut = max(part.rfind(",", 0, LINE_CHARS), part.rfind("，", 0, LINE_CHARS), part.rfind("、", 0, LINE_CHARS))
            cut = cut + 1 if cut > 0 else (part.rfind(" ", 0, LINE_CHARS) if part.rfind(" ", 0, LINE_CHARS) > 0 else LINE_CHARS)
            lines.append(part[:cut].strip())
            part = part[cut:].strip()
        lines.append(part)
    return [line for line in lines if speakable(line)]


def line_wav(work: str, n: int) -> str:
    """Where line n (from 1) keeps its sound."""
    return os.path.join(work, "voice_line_%03d.wav" % n)


def heard_wav(work: str, n: int, line: dict) -> str:
    """Line n's sound as it is heard: the take itself, or that take at the speed the line was given."""
    fit = line_wav(work, n)[:-4] + ".fit.wav"
    return fit if line.get("speed") and os.path.isfile(fit) else line_wav(work, n)


def pace(work: str, n: int, line: dict, speed: float) -> None:
    """Play line n's take `speed` times faster (pitch kept, the take itself untouched), so the line is that
    much shorter on the video. Speed 1 is the take as it was made."""
    fit = line_wav(work, n)[:-4] + ".fit.wav"
    speed = min(SPEEDS[1], max(SPEEDS[0], round(speed, 2)))
    if speed == 1.0:
        line.pop("speed", None)
        if os.path.exists(fit):
            _again(lambda: os.remove(fit))
        return
    media.run_new_file(["ffmpeg", "-y", "-v", "error", "-i", line_wav(work, n), "-filter:a", "atempo=%.2f" % speed,
                        fit + ".new.wav"], seconds_of(line_wav(work, n)), t("Could not save the audio"))
    _again(lambda: os.replace(fit + ".new.wav", fit))
    line["speed"] = speed


def _again(do):
    """do(), tried again for a second when Windows refuses it: a file one thread has open (the screen asking a
    line's length) cannot be replaced by another there, nor opened while it is being replaced. On five runs of
    the tests it failed four different ones (Windows, 2026-12-11)."""
    for _ in range(50):
        try:
            return do()
        except PermissionError:
            time.sleep(0.02)
    return do()


def _read_lines(work: str) -> list:
    with open(os.path.join(work, LINES_NAME), encoding="utf-8") as f:
        return json.load(f)


def load(work: str) -> list:
    return _again(lambda: _read_lines(work))


def save(work: str, lines: list) -> None:
    tmp = os.path.join(work, LINES_NAME + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(lines, f, ensure_ascii=False)
    _again(lambda: os.replace(tmp, os.path.join(work, LINES_NAME)))


def mood_of(job: dict, line: dict):
    """The line's mood when the job's model can say it: a line keeps its mood under a model that cannot."""
    return line.get("mood") if line.get("mood") in MODELS[job["voice_model"]].get("moods", ()) else None


def voice_of(job: dict, line: dict) -> str:
    """Who says the line: its own voice when the job's model has it (a line keeps its voice under a model
    that has not), else the script's."""
    return line["voice"] if has_voice(job["voice_model"], line.get("voice")) else job["voice_name"]


def made_from(job: dict, line: dict) -> list:
    # The mood only when there is one: a line made before moods were is still made.
    return [line["text"], job["voice_model"], voice_of(job, line), job["language_code"]] + [m for m in [mood_of(job, line)] if m]


def fresh(job: dict, work: str, n: int, line: dict) -> bool:
    """Line n's sound is there and is what its words and the job's voice make."""
    return line.get("made") == made_from(job, line) and os.path.isfile(line_wav(work, n))


def speak(model: str, voice: str, language_code: str, text: str, mood: str = None) -> bytes:
    """One line as a wav, in one of the model's own voices, in a mood the model has."""
    m = MODELS[model]
    text = " ".join(AUDIO_TAG.sub(" ", text).split())
    if not speakable(text):
        raise RuntimeError(t("Write something to make a voice from."))
    # The length is a guess that errs long (Hangul, kana and Han four a second, other letters twelve):
    # the engine's cap and wait grow with it, and a line that runs past the cap is made again.
    wide = sum(1 for ch in text if ch >= "\u1100")
    seconds = max(3.0, wide / 4 + (len(text) - wide) / 12)
    for seed in (None, 1, 2):
        try:
            return _worded(m["engine"].synthesize(SynthesisRequest(
                text=text, voice_id=voice, language=m["languages"][language_code], duration=seconds, seed=seed,
                instruct=m.get("moods", {}).get(mood))).audio_bytes)
        except SynthesisCut as e:
            cut = e
            logger.info("VOICE CUT model=%s seed=%s: %s", model, seed, e)   # the engine ran away; the next seed is tried
        except httpx.TransportError as e:
            # The engine is gone (killed, or closed with the app): the same sentence as a line made with none running (app/api/script.py).
            raise shown_error(*both("The voice engine is not running. Quit and reopen {app}.")) from e
    raise cut


def _worded(data: bytes) -> bytes:
    """A take without the quiet before and after its words, cut as a dubbing's lines are before they are placed.
    All of the quiet before: no slot here holds a line in its place. Qwen3-TTS CustomVoice at times ends a
    Japanese line on seconds of nothing, under the cap that would have it made again (2 lines in 36, K56)."""
    with wave.open(io.BytesIO(data), "rb") as src:
        params, frames = src.getparams(), src.readframes(src.getnframes())
    out = io.BytesIO()
    with wave.open(out, "wb") as dest:
        dest.setparams(params)
        dest.writeframes(_trim_lead_tail_silence(frames, params.sampwidth, params.nchannels, params.framerate, float("inf")))
    return out.getvalue()


def make_line(job: dict, work: str, n: int, lines: list, cancel_check=lambda: False) -> None:
    line = lines[n - 1]
    if MODELS[job["voice_model"]].get("paid"):
        # One project at Perso for the script: the first line made opens it, the others find it on a line.
        project = next((other["perso"][0] for other in lines if other.get("perso")), None)
        data, line["perso"] = perso_tts.speak(line["text"], voice_of(job, line), job.get("project") or "PersoDub",
                                              (project, (line.get("perso") or [None, None])[1]), cancel_check)
    else:
        data = speak(job["voice_model"], voice_of(job, line), job["language_code"], line["text"], mood_of(job, line))
    with open(line_wav(work, n) + ".tmp", "wb") as f:
        f.write(data)
    # whole or not there: the screen reads its length while lines are made
    _again(lambda: os.replace(line_wav(work, n) + ".tmp", line_wav(work, n)))
    line["made"] = made_from(job, line)
    if line.get("speed"):
        pace(work, n, line, line["speed"])   # the new take at the pace the line was given
    save(work, lines)


def _wav_seconds(path: str) -> float:
    with wave.open(path, "rb") as w:
        return w.getnframes() / float(w.getframerate())


def seconds_of(path: str) -> float:
    return _again(lambda: _wav_seconds(path))


def join(job: dict, work: str, lines: list):
    """All the lines as one wav with a short quiet between, and its length in
    seconds; None, and no file, while a line is still to make."""
    out = os.path.join(work, OUT_NAME)
    if not lines or not all(fresh(job, work, n, line) for n, line in enumerate(lines, 1)):
        if os.path.exists(out):
            _again(lambda: os.remove(out))   # the page may still be playing it
        return None
    tmp = out + ".tmp"
    with wave.open(tmp, "wb") as dest:
        for n, line in enumerate(lines, 1):
            with wave.open(heard_wav(work, n, line), "rb") as src:
                if n == 1:
                    dest.setparams(src.getparams())
                    gap = b"\0" * (int(src.getframerate() * GAP_SECONDS) * src.getsampwidth() * src.getnchannels())
                else:
                    dest.writeframes(gap)
                dest.writeframes(src.readframes(src.getnframes()))
    _again(lambda: os.replace(tmp, out))
    return round(seconds_of(out), 2)


def starts(work: str, lines: list) -> list:
    """The second each line begins at on the video: where it was put, or right
    after the line before it and the short quiet."""
    out, at = [], 0.0
    for n, line in enumerate(lines, 1):
        start = at if line.get("start") is None else line["start"]
        out.append(round(start, 2))
        path = heard_wav(work, n, line)
        at = start + (seconds_of(path) if os.path.isfile(path) else 0.0) + GAP_SECONDS
    return out


def script_lines(job: dict, work: str, lines: list) -> list:
    """The lines as the work screen takes a dubbing's (app/dub_script.py load_lines): each on the video from
    its start for as long as its sound, or until another line begins or the video ends, and by how much it
    runs past that (the timeline draws that red)."""
    length = media.video_duration(os.path.join(work, VIDEO_NAME))
    begins = starts(work, lines)
    # A script said in several voices has a lane a voice on the timeline (Speaker 1, 2...: ui/src/speakers.mjs numbers them as they come).
    several = len({voice_of(job, line) for line in lines}) > 1
    out = []
    for n, (line, start) in enumerate(zip(lines, begins), 1):
        seconds = round(seconds_of(heard_wav(work, n, line)), 2) if fresh(job, work, n, line) else None
        room = min([b for b in begins if b > start] + [length])
        end = round(max(start + 0.1, min(start + (seconds or 1.0), room)), 2)
        slot = round(end - start, 2)
        over = round((seconds or 0) - slot, 2)
        out.append({"line": n, "start": start, "end": end, "slot": slot, "source": None, "text": line["text"],
                    "estimated": seconds or slot, "fits": over < MISFIT, "over": over if over >= MISFIT else 0.0,
                    "speaker": voice_of(job, line) if several else None, "audio_sec": seconds, "speed": line.get("speed") or 1.0, "voice_stale": False, "edited": False, "was": None})
    return out


def bed(job: dict, work: str):
    """What of the video's own sound stays under the voice: its background, the speech taken out
    (job video_sound "background", and so until the user says), or None for none of it ("none")."""
    path = os.path.join(work, STEMS["background"])
    return path if job.get("video_sound") != "none" and os.path.isfile(path) else None


def needs_bed(job: dict, work: str) -> bool:
    """The video's speech is still to take out: its background is wanted, it has sound, and that is not made.
    A sound track of silence from end to end is no sound: nothing to take out, as with no track (checklist K57)."""
    video = os.path.join(work, VIDEO_NAME)
    return (job.get("video_sound") != "none" and not os.path.isfile(os.path.join(work, STEMS["background"]))
            and os.path.isfile(video) and media.has_audio(video) and not media.is_silent(video))


def lay(job: dict, work: str, lines: list):
    """The job's video with every line on it where it stands, and the script beside it as subtitles. None,
    and nothing written, without a video, while a line is still to make or the video's speech still to take out."""
    video = os.path.join(work, VIDEO_NAME)
    if (not os.path.isfile(video) or not lines or needs_bed(job, work)
            or not all(fresh(job, work, n, line) for n, line in enumerate(lines, 1))):
        return None
    rows = script_lines(job, work, lines)
    out = os.path.join(work, MIX_NAME)
    length = media.video_duration(video)
    # shortcut: the whole file is written again at every move (picture copied, sound mixed), seconds for a
    # long video; mix the sound in the page instead when that wait is felt.
    media.run_new_file(video_command(video, [(track(work, [(heard_wav(work, r["line"], lines[r["line"] - 1]), r["start"]) for r in rows], length), 0.0)],
                                     out + ".new.mp4", bed(job, work), length), length, t("Could not save the audio"))
    _again(lambda: os.replace(out + ".new.mp4", out))
    with open(os.path.join(work, DUB_NAME), "w", encoding="utf-8") as f:
        f.write(build_srt([{"start": r["start"], "end": r["end"], "text": r["text"]} for r in rows]))
    return out


def track(work: str, placed: list, seconds: float) -> str:
    """Every (wav, second) of `placed` in one wav as long as the video: each at its second, those that overlap
    both heard, what runs past the end left out. One sound for ffmpeg: an input a line met the length a command
    may have on Windows near 200 lines, and the files a Mac app may have open near 250 (review, 2026-12-12).
    shortcut: the whole track in memory (53 MB for ten minutes), written in pieces if hours-long videos come."""
    with wave.open(placed[0][0], "rb") as first:
        params = first.getparams()
    size = params.sampwidth * params.nchannels
    buf = bytearray(int(seconds * params.framerate) * size)
    for path, start in placed:
        with wave.open(path, "rb") as w:
            if w.getparams()[:3] != params[:3]:   # laid as it is, it would be heard at another pitch
                raise RuntimeError(t("Could not save the audio"))
            frames = w.readframes(w.getnframes())
        a = int(start * params.framerate) * size
        frames = frames[:max(0, len(buf) - a)]
        if frames:
            buf[a:a + len(frames)] = audioop.add(bytes(buf[a:a + len(frames)]), frames, params.sampwidth)
    out = os.path.join(work, "voice_track.wav")
    with wave.open(out, "wb") as w:
        w.setparams(params)
        w.writeframes(buf)
    return out


def video_command(video: str, placed: list, out: str, under, seconds: float) -> list:
    """ffmpeg's arguments for the video with the voice on it: the picture
    untouched, the sound file `under` beneath the voice (bed(); None: the voice
    alone, nothing of the video's own sound), each (wav, second) of `placed`
    laid at its second. Lines that overlap are both heard; the video keeps its length."""
    args = ["ffmpeg", "-y", "-v", "error", "-i", video] + (["-i", under] if under else [])
    parts, mixed = [], ["[1:a]"] if under else []
    for i, (path, start) in enumerate(placed, len(mixed) + 1):
        args += ["-i", path]
        parts.append("[%d:a]adelay=%d:all=1[l%d]" % (i, round(start * 1000), i))
        mixed.append("[l%d]" % i)
    parts.append("%samix=inputs=%d:normalize=0:dropout_transition=0[out]" % ("".join(mixed), len(mixed)))
    return args + ["-filter_complex", ";".join(parts), "-map", "0:v:0", "-map", "[out]",
                   "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-t", "%.3f" % seconds, out]


def work_for(job: dict, cancel_check, on_notice=lambda notice: None):
    """The job's work: every line that is not made yet, then the whole, then (with a video whose
    background is wanted) the speech taken out of the video's sound, once a video."""
    def work_now(log):
        # Here, not where a press starts it: a job that waited behind another is begun again as the app starts,
        # before the engine has an address (review, 2026-12-12).
        if not MODELS[job["voice_model"]].get("paid"):
            engines_status.wait_for_voice_engine(on_notice)
        work = job["work_dir"]
        lines = load(work)
        todo = [n for n, line in enumerate(lines, 1) if not fresh(job, work, n, line)]
        log("Making %d of %d lines (%s, %s, %s)" % (len(todo), len(lines), MODELS[job["voice_model"]]["name"],
                                                    job["voice_name"], job["language_code"]))
        for n in todo:
            if cancel_check():
                raise JobCancelled("Making the voice was stopped.")
            try:
                make_line(job, work, n, lines, cancel_check)
            except Exception as e:
                if not isinstance(e, JobCancelled):   # which line, for a log that names only what broke
                    logger.warning("VOICE LINE %d of %d FAILED model=%s (%s)", n, len(lines), job["voice_model"], type(e).__name__)
                raise
            log("Line %d of %d made (%.1f s of sound)" % (n, len(lines), seconds_of(line_wav(work, n))))
        duration = join(job, work, lines)
        if needs_bed(job, work):
            video = os.path.join(work, VIDEO_NAME)
            # The dubbing's own first stage, on this computer: free, and the same two files a dubbing keeps.
            separate(video, work, None, cancel_check=cancel_check, on_notice=on_notice, log=log,
                     seconds=media.video_duration(video))
            if cancel_check():   # through Perso it cannot be stopped half way; a Stop pressed meanwhile still stops the job
                raise JobCancelled("Making the voice was stopped.")
        return {"out_path": lay(job, work, lines) or os.path.join(work, OUT_NAME), "duration": duration}
    return work_now
