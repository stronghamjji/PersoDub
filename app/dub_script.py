# -*- coding: utf-8 -*-
"""Reading, measuring and editing one job's dubbing script.

Knows nothing about MCP or HTTP -- app/mcp_server.py only calls these functions.
That keeps the tests pure logic over files, with no external service running
(docs/development.md).

The files this works with, all inside one job's work dir:
  original.srt    the source script, kept by app/pipeline.py just before the
                  translation overwrites it in place
  translated.srt  the script the dub actually read. Never edited.
  edited.srt      the edited script. Absent until something is edited.
  speakers.json   who speaks when, as [{start, end, speaker}], written beside
                  original.srt. Absent on jobs made before 2026-08-26.
"""
import json
import os
import wave
from typing import List, Optional

from app.i18n import t
from app.text.cues import match_cue_index
from app.text.length_fit import in_window
from app.text.srt import Cue, build_srt, estimate_seconds, parse_srt

# Half a second over its slot or more is "too long"; under it a line fits. The
# same figure as the screen's (ui/src/scriptTable.mjs MISFIT; owner, 2026-12-03).
MISFIT = 0.5

ORIGINAL_NAME = "original.srt"
DUB_NAME = "translated.srt"
EDITED_NAME = "edited.srt"
SPEAKERS_NAME = "speakers.json"


def _read_cues(path: str) -> List[Cue]:
    """Parse an SRT file, or return nothing at all if it is not there."""
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8-sig") as f:
        return parse_srt(f.read())


def _read_speakers(work_dir: str) -> List[dict]:
    """The speaker spans, or nothing at all if this job never recorded them."""
    path = os.path.join(work_dir, SPEAKERS_NAME)
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def line_wav_path(work_dir: str, line: int) -> str:
    """Where the voice made for script line `line` (1-based) lives.

    Script lines are numbered from 1 and the synthesizer writes them from 0
    (app/qwen_pipeline.py: qwen_line_<i>.wav), so line N is file N-1. One place
    says so, because two copies of an off-by-one rule drift apart.
    """
    return os.path.join(work_dir, "qwen_line_%d.wav" % (line - 1))


def _audio_seconds(path: str) -> Optional[float]:
    """How long a voice wav runs, or None if it is missing or unreadable.

    A wav that is still being written back (a line being remade) has no
    readable length yet.
    """
    if not os.path.exists(path):
        return None
    try:
        with wave.open(path, "rb") as w:
            return round(w.getnframes() / float(w.getframerate()), 2)
    except (wave.Error, EOFError):
        return None


# Which words each remade voice was made from: {"3": "text", ...}. Written by
# the remake (app/api/script.py), read to tell a voice that caught up with an
# edit from one that did not. Voices the dub itself made need no entry: their
# words are translated.srt's.
VOICE_TEXTS_NAME = "voice_texts.json"


def _voice_texts(work_dir: str) -> dict:
    try:
        with open(os.path.join(work_dir, VOICE_TEXTS_NAME), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def note_voice_text(work_dir: str, line: int, text: str) -> None:
    """Record that line `line`'s voice was just made from `text`."""
    data = _voice_texts(work_dir)
    data[str(line)] = text
    with open(os.path.join(work_dir, VOICE_TEXTS_NAME), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)


def _voice_is_older_than(wav_path: str, script: str) -> bool:
    """True when this line's voice was made before the script was last written.

    The script file is rewritten whole on every edit, so this answers "has
    anything been rewritten since this voice was made" -- it is the caller's job
    to ask it only about lines whose words actually changed. Neither file there
    means there is nothing to compare, which counts as not stale.
    """
    if not os.path.exists(wav_path) or not os.path.exists(script):
        return False
    return os.path.getmtime(wav_path) < os.path.getmtime(script)


# A Perso dubbing's script as Perso last gave it, kept beside the video: shown
# when Perso cannot be asked (another key saved, no workspace picked,
# offline), so the project never opens empty (owner, 2026-12-03).
PERSO_SCRIPT_NAME = "perso_script.json"
_PERSO_KEPT = ("originalText", "translatedText", "offsetMs", "durationMs", "speakerOrderIndex")


def keep_perso_script(work_dir: str, script: dict) -> None:
    sentences = [{k: s.get(k) for k in _PERSO_KEPT} for s in script.get("sentences") or []]
    if not sentences:
        return
    try:
        with open(os.path.join(work_dir, PERSO_SCRIPT_NAME), "w", encoding="utf-8") as f:
            json.dump({"sentences": sentences}, f, ensure_ascii=False)
    except OSError:
        pass  # a copy only: the script itself is on Perso


def kept_perso_script(work_dir: str) -> Optional[dict]:
    try:
        with open(os.path.join(work_dir, PERSO_SCRIPT_NAME), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def script_path(work_dir: str) -> str:
    """The script that currently counts: the edited one if it exists, else the dubbed one."""
    edited = os.path.join(work_dir, EDITED_NAME)
    if os.path.exists(edited):
        return edited
    return os.path.join(work_dir, DUB_NAME)


def load_lines(work_dir: str, lang: str) -> List[dict]:
    """One entry per script line, each carrying the source line that overlaps it in time.

    Pairing is by time, not by line number: sentence splitting and time borrowing run
    after translation (app/pipeline.py:235-237), so the two files can have different
    line counts. app.text.cues.match_cue_index finds the source line a given line's
    midpoint falls inside -- one source split into two translated lines leaves both
    halves pointing at the same source.

    voice_stale is true for a line whose words differ from what the dub read
    (translated.srt) and whose voice has not been made from the new words
    since: the remake records the words it spoke (voice_texts.json), and a
    line remade before that record existed falls back to file times. A line
    left untranslated and written in since, with no voice yet, is stale too.
    Until 2026-09-29 the file times alone decided, and the script file is
    rewritten whole on every edit -- so translating one line again marked
    every other edited line's fresh voice stale (Windows, six-bundle test).
    """
    path = script_path(work_dir)
    if not os.path.exists(path):
        raise FileNotFoundError("this job has no script: %s" % path)

    cues = _read_cues(path)
    # What the dub read, line for line (edit_line never changes the count).
    dubbed = _read_cues(os.path.join(work_dir, DUB_NAME))
    originals = _read_cues(os.path.join(work_dir, ORIGINAL_NAME))
    speakers = _read_speakers(work_dir)
    made_from = _voice_texts(work_dir)

    def stale(n: int, text: str, wav: str) -> bool:
        # The record first: a line remade from edited words and then put back
        # as it was reads like the dub's own line, and its voice is not.
        spoken = made_from.get(str(n))
        if spoken is not None:
            return spoken != text
        if n <= len(dubbed) and dubbed[n - 1]["text"] == text:
            return False    # the dub's own voice: made from these words
        return _voice_is_older_than(wav, path)

    lines = []
    for n, c in enumerate(cues, start=1):
        slot = round(c["end"] - c["start"], 2)
        estimated = round(estimate_seconds(c["text"], lang), 2)
        k = match_cue_index(c, originals) if originals else None
        # The speaker spans carry the same timings as the source lines, so they
        # are paired the same way -- by midpoint, not by line number.
        s = match_cue_index(c, speakers) if speakers else None
        wav = line_wav_path(work_dir, n)
        audio_sec = _audio_seconds(wav)
        fits_estimate = in_window(estimated, slot)
        # The screen's one rule for "too long" (ui/src/scriptTable.mjs
        # lineOverBy): the voice on disk if there is one, else the estimate,
        # measured against the slot and forgiven a hair. Until 2026-09-17 fits
        # was the estimate's verdict even once a voice existed, so the agent
        # and the screen named different lines (0.6.2 full test, F9).
        over = 0.0
        if audio_sec is not None or not fits_estimate:
            over = round((audio_sec if audio_sec is not None else estimated) - slot, 2)
            over = over if over >= MISFIT else 0.0
        # Short of its slot by the same half second, which the screen marks as it does an overrun (lineVerdict):
        # with `over` alone the agent named 2 lines where the screen had 7 in red (checklist F9, 2026-12-19).
        short = round(slot - (audio_sec if audio_sec is not None else estimated), 2)
        short = short if short >= MISFIT else 0.0
        lines.append({
            "line": n,
            "start": round(c["start"], 2),
            "end": round(c["end"], 2),
            "slot": slot,
            "source": originals[k]["text"] if k is not None else None,
            # Which source line, by number: a sentence the dub split over
            # several lines shares one, and the same words said twice do not.
            "source_line": k + 1 if k is not None else None,
            "text": c["text"],
            "estimated": estimated,
            "fits": (over == 0.0) if audio_sec is not None else fits_estimate,
            "over": over,
            "short": short,
            "speaker": speakers[s]["speaker"] if s is not None else None,
            "audio_sec": audio_sec,
            # A line written in after being left untranslated has never had a
            # voice: that one IS waiting for its voice, and without this the
            # remake of "the lines whose words changed" (app/api/script.py)
            # passed it by. Only that line -- a job whose wavs were never kept
            # still shows nothing waiting.
            "voice_stale": stale(n, c["text"], wav)
                           or (n <= len(dubbed) and not dubbed[n - 1]["text"].strip()
                               and bool(c["text"].strip()) and not os.path.exists(wav)),
            # The translator gave this line nothing (app/text/dub_prompt.py
            # UNTRANSLATED): no words and so no voice. The screen marks it
            # "Not translated". Read off the words rather than kept in a file
            # of its own, so writing the line in clears it and nothing can go
            # stale.
            "untranslated": not c["text"].strip(),
        })
    return lines


def edit_line(work_dir: str, line: int, text: str, lang: str) -> dict:
    """Rewrite line number `line` (1-based) as `text`, and report that line back.

    Always writes to edited.srt. translated.srt is the record of what the dub actually
    read -- overwrite it and there is nothing left to compare an edit against.
    Timing is never touched: shifting a line pulls the voice out of sync with the mouth.
    """
    cues = _read_cues(script_path(work_dir))
    if not cues:
        raise FileNotFoundError("this job has no script: %s" % work_dir)
    if not 1 <= line <= len(cues):
        raise ValueError(t(
            "there is no line {line} -- this script runs from line 1 to {last}", line=line, last=len(cues)
        ))

    cues[line - 1]["text"] = text
    with open(os.path.join(work_dir, EDITED_NAME), "w", encoding="utf-8") as f:
        f.write(build_srt(cues))

    return load_lines(work_dir, lang)[line - 1]


def _inside_job(work_dir: str, out_path: str) -> str:
    """out_path as an absolute path, refused if it lands outside the job folder.

    This is the one tool the assistant has that names its own destination, and
    an assistant reaches it through MCP -- a separate process, so nothing the
    CLI's own sandbox does can see this write. A relative name is taken as
    relative to the job; an absolute one is allowed only if it is still in
    there. "../../.zshrc" and "/etc/hosts" are not.
    """
    base = os.path.realpath(work_dir)
    # join leaves an absolute out_path alone, which is what makes the check
    # cover both spellings.
    full = os.path.realpath(os.path.join(base, out_path))
    if full == base:
        raise ValueError(
            "give a file name for the script, such as script.srt -- %r names the "
            "job folder itself" % out_path
        )
    if not full.startswith(base + os.sep):
        raise ValueError(
            "a script can only be written inside its own job folder, and %s is "
            "outside it -- give a plain file name instead" % out_path
        )
    return full


def export_srt(work_dir: str, out_path: str) -> str:
    """Copy the script that currently counts to out_path, and return that path.

    Feeding this file back in as a ready-made translated SRT (the `srt` upload
    on app/api/dub.py's POST /api/dub/start) skips transcription and
    translation, so only the voices are made again.
    """
    out_path = _inside_job(work_dir, out_path)
    # A folder that is not there is not made here: writing into it would raise
    # a FileNotFoundError whose message reads like a crash and carries the job's
    # whole path on screen. Name the missing folder the way the job sees it, so
    # the answer says what to do without printing where the job lives.
    parent = os.path.dirname(out_path)
    if not os.path.isdir(parent):
        raise ValueError(
            "there is no %s folder in this job -- give a plain file name, or a "
            "folder that already exists"
            # Forward slashes in the message on every OS, so the same words show
            # on Windows (relpath would otherwise read "sub\dir").
            % os.path.relpath(parent, os.path.realpath(work_dir)).replace(os.sep, "/")
        )
    src = script_path(work_dir)
    if not os.path.exists(src):
        # A ValueError like the two above, because it reaches the same readers:
        # the assistant's export_script tool showed the bare exception name, and
        # "FileNotFoundError" tells the user nothing about what to do.
        raise ValueError("this job has no script yet. Finish dubbing first, then export")
    with open(src, encoding="utf-8-sig") as f:
        body = f.read()
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(body)
    return out_path
