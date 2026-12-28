"""ffmpeg helpers: probe durations, mux, pad/trim to length, cut a clip.

Lowest layer -- imports nothing from app/ except config/logging and the
timeout formula (app/timeouts.py, itself a leaf).
"""
import functools
import json
import logging
import os
import re
import subprocess
import time
from typing import Callable, Optional

from app.timeouts import scaled_timeout

logger = logging.getLogger("persodub.media")


def stream_duration(path: str, stream: str) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", stream,
         "-show_entries", "stream=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    # ffmpeg 7.x appends a trailing comma to csv output -> strip it and convert to number
    return float(out.stdout.strip().splitlines()[0].rstrip(","))


def video_duration(path: str) -> float:
    """How long the file a job works on is, in seconds: its picture's length,
    or the file's own when it has no picture. An audio project's input.mp4 is
    a song, and ffprobe answers nothing for its first video stream; every
    length reader in the app comes through here, so this is the one place
    that has to know. A file with no length at all still raises."""
    try:
        return stream_duration(path, "v:0")
    except (IndexError, ValueError):
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        return float(out.stdout.strip().splitlines()[0].rstrip(","))


def _probe(path: str) -> dict:
    """ffprobe's account of a file: each stream's kind and whether it is only
    an attached picture, and the container's name. {} for a file it cannot
    read. A missing ffprobe (OSError) raises as it comes."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "format=format_name:stream=codec_type:stream_disposition=attached_pic", "-of", "json", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    try:
        found = json.loads(out.stdout or "{}")
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}


def media_kind(path: str) -> Optional[str]:
    """What a file is to the app: "video" when it has a picture, "audio" when
    it has sound and no picture, None when ffprobe finds neither in it.

    Asked once, when a file comes in, and kept on the job as `media` (app/jobs.py).
    An album cover is a video stream to ffprobe (an mp3 or m4a carries one as
    attached_pic); it does not make a song a video, or the app would try to
    put the dubbed voice on a one-frame picture.
    """
    streams = _probe(path).get("streams") or []
    if any(s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")
           for s in streams):
        return "video"
    if any(s.get("codec_type") == "audio" for s in streams):
        return "audio"
    return None


def audio_format(path: str) -> Optional[str]:
    """Which of the four audio formats the app takes this file is ("wav",
    "flac", "mp3" or "m4a", the names AUDIO_CODECS and AUDIO_MIME use), read
    from its container and not from its name: a job's input.mp4 keeps that
    name whatever it holds. None for any other container."""
    names = ((_probe(path).get("format") or {}).get("format_name") or "").split(",")
    return next((fmt for fmt in ("wav", "flac", "mp3", "m4a") if fmt in names), None)


def other_container(path: str) -> bool:
    """True when ffprobe names a container that is not MP4 or MOV (a .webm,
    an .ogv): a whole video saved as .mp4 is written again, not renamed.
    False when it names none, or there is no ffprobe to ask: the file is copied as it always was."""
    try:
        names = ((_probe(path).get("format") or {}).get("format_name") or "").split(",")
    except OSError:
        return False
    return names != [""] and "mp4" not in names


def readable(path: str) -> bool:
    """False only when ffprobe opens the file and cannot read it: a download cut short has no moov atom.
    A missing ffprobe or one that takes too long is no word on the file."""
    try:
        return subprocess.run(["ffprobe", "-v", "error", path], capture_output=True, timeout=30).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return True


def probe_size(path: str, timeout: Optional[float] = None, check: bool = True):
    """The video's pixel width and height as ffprobe reads them -- the one
    probe under every size the app asks for. Raises CalledProcessError when
    ffprobe fails (unless check=False, which reads whatever it printed) and
    ValueError when it gives no size; a missing ffprobe (OSError) or a
    timeout raise as they come. What a failure means is each caller's own:
    video_size below says (0, 0), app/ratio.py refuses, and
    app/api/results.py draws on a 1080p canvas.
    """
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height", "-of", "csv=p=0", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
        check=check,
    )
    w, h = (int(x) for x in out.stdout.strip().split(",")[:2])
    return w, h


def video_size(path: str):
    """The video's pixel width and height, or (0, 0) when ffprobe will not say.

    For work described in the frame's own coordinates -- the band the subtitle
    eraser is pointed at, which app/mcp_server.py works out from words like
    "bottom". Zeros rather than a guessed size: a band measured against the
    wrong frame would clean the wrong part of the picture, so the caller has
    to be told instead.
    """
    try:
        # check=False: a size ffprobe printed is used even if it then exits
        # non-zero, as this function always did.
        return probe_size(path, check=False)
    except ValueError:
        return 0, 0


def x264_args(crf: str, audio: list) -> list:
    """ffmpeg's output options for a video the app writes again: H.264 at
    the veryfast preset and quality `crf`, 4:2:0 colour (what every player
    opens), the sound as `audio` says, and the index at the front of the
    file so it starts playing before it has all arrived."""
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", crf,
            "-pix_fmt", "yuv420p", *audio, "-movflags", "+faststart"]


def _failure(what: str, stderr: Optional[str], paths=()) -> str:
    """The sentence for an ffmpeg run that failed: `what`, then only ffmpeg's
    last line, which is the complaint itself. The lines before it name the
    input file, so a tail of the whole thing put the user's folders on
    screen (and into a bug report) for nothing. ffmpeg names files by their
    full path even in that last line, so each one is cut back to its own
    name: the user learns which file upset it without their folders ending
    up on screen. The paths the caller gave ffmpeg (`paths`) are cut first,
    whole: a folder name can hold a space ("Application Support", a project
    named after its video), and no pattern can see where such a path ends.
    Anything else that starts like a full path is cut after that, at either
    separator, since Windows writes a backslash; words such as
    "Input/output" are not paths and keep their letters. ffmpeg's own label
    for the part that spoke ("[out#0/mp4 @ 000001f21babe040]") is an
    address, not words for the user, so it goes."""
    last = ([ln.strip() for ln in (stderr or "").splitlines() if ln.strip()] or [""])[-1]
    last = re.sub(r"^\[[^\]]*@ [^\]]*\]\s*", "", last)
    for p in paths:
        last = last.replace(p, os.path.basename(p))
    last = re.sub(r"(?<![^\s'\"(])(?:[A-Za-z]:)?[\\/]\S*[\\/](\S+)", r"\1", last)
    return (what + ": " + last) if last else what + "."


def without_names(text: str, paths) -> str:
    """`text` with each of `paths` replaced whole by "*<its extension>", in the four spellings a log gives a path
    and by its bare file name too: for a log that leaves the computer, where report_mask.mask_text can only hide
    what lies under the home folder, so a disk or share outside it would keep its folder and file names."""
    for p in sorted({p for p in paths if p}, key=len, reverse=True):
        slashed = p.replace("\\", "/")
        base = slashed.rsplit("/", 1)[-1]
        ext = os.path.splitext(base)[1]
        win = slashed.replace("/", "\\")
        forms = [p, slashed, win, win.replace("\\", "\\\\")] + ([base] if ext else [])
        for form in forms:
            text = re.sub(re.escape(form), lambda _m, r="*" + ext: r, text, flags=re.IGNORECASE)
    # Any other full path (one inside a filter's key=value, one the tool found by itself) goes the same way,
    # by _failure's own pattern: its folders and its name, the extension kept.
    return re.sub(r"(?<![^\s'\"(=:,])(?:[A-Za-z]:)?[\\/]\S*[\\/](\S+)",
                  lambda m: "*" + os.path.splitext(m.group(1).rstrip("'\":,)"))[1], text)


def mux(video: str, audio: str, out: str, dur: float, encode: bool = False) -> subprocess.CompletedProcess:
    """Re-mux a video track with an audio track, padding the audio to `dur` seconds.

    The video stream is copied untouched (-c:v copy), or with `encode` written
    again as H.264 for a picture an .mp4 cannot hold; only the audio is (re)encoded.
    """
    picture = x264_args("18", []) if encode else ["-c:v", "copy"]
    return subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", video, "-i", audio,
         "-map", "0:v:0", "-map", "1:a:0", *picture, "-c:a", "aac",
         "-b:a", "256k", "-af", "apad", "-t", f"{dur:.3f}", out],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )


def build_result(source: str, mix_wav: str, out_path: str) -> subprocess.CompletedProcess:
    """The finished file of a dub, from the file it was made from and the
    dubbed mix: ffmpeg's run, for the caller to read the failure from.

    A `.wav` target is an audio project's (app/dub_launch.py names it): there
    is no picture to put the mix on, so the result is the mix itself, padded
    with silence or cut to exactly the source's length, the promise mux makes
    for a video. Any other target is the source's picture with the mix as its
    sound (mux).
    """
    dur = video_duration(source)
    if not out_path.endswith(".wav"):
        return mux(source, mix_wav, out_path, dur)
    return subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", mix_wav, "-af", "apad", "-t", f"{dur:.3f}", out_path],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )


def ensure_video_length(original_video: str, out_path: str, log: Callable[[str], None]) -> None:
    """🔒 Absolute guarantee: if the output video length differs from the original, rebuild using the original video untouched.

    The Qwen dub export can come out shorter than the video (audio ends first). In that
    case, re-mux the original video track + dubbed audio (silence-padded at the end)
    into a finished file where not a single video frame has been touched.
    """
    try:
        d_orig = video_duration(original_video)
        d_out = video_duration(out_path)
    except Exception as e:
        log(f"   Warning: Length check failed ({str(e)[:60]}) — using the export result as is")
        return
    if abs(d_orig - d_out) <= 0.02:
        return
    log(f"   Video length correction: {d_out:.3f}s → {d_orig:.3f}s (lossless rebuild from original video)")
    tmp = out_path + ".fix.mp4"
    r = mux(original_video, out_path, tmp, d_orig)
    if r.returncode != 0:
        r = mux(original_video, out_path, tmp, d_orig, encode=True)  # a picture an .mp4 cannot hold as it is
    if r.returncode == 0 and os.path.exists(tmp):
        os.replace(tmp, out_path)
    else:
        log(f"   Warning: Length correction failed — keeping the export result ({r.stderr[-80:]})")


def _cut_audio(path: str, ranges, on_cut, what: str) -> None:
    """cut_video and cut_ranges for a file that is sound only: `ranges` of it,
    joined, in place, with the same promise about `on_cut`.

    There is no picture to encode, and an album cover must not become one, so
    only the sound is kept. It is written as FLAC, which loses nothing
    whatever the file was; the file keeps its name, and everything that reads
    it goes by what is inside. The scratch file is named .flac because that
    is how ffmpeg is told what to write.
    """
    tmp = path + ".cut.flac"
    try:
        run_new_file(audio_command(path, tmp, "flac", ranges), sum(b - a for a, b in ranges), what)
        os.replace(tmp, path)
        if on_cut is not None:
            on_cut()
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def cut_video(path: str, start: float, end: float, on_cut=None) -> None:
    """Keep only [start, end] of the video, in place. Re-encodes so the cut is
    exact (a copy-cut lands on the nearest keyframe, seconds away).

    `on_cut` runs the instant the cut file takes the original's place, before
    anything else can happen. That is where a caller records "this video is cut
    now": recording it a statement later leaves a window where a force-quit
    saves a record that still owes a cut over a video that has already had one,
    and the next run would take the same seconds out twice.

    An audio project's file is cut as sound alone (_cut_audio).
    """
    if media_kind(path) == "audio":
        return _cut_audio(path, [[start, end]], on_cut, "Could not trim the audio")
    tmp = path + ".cut.mp4"
    try:
        r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
                            "-i", path, "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", tmp],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode != 0:
            raise RuntimeError(_failure("Could not trim the video", r.stderr, (path, tmp)))
        os.replace(tmp, path)
        if on_cut is not None:
            on_cut()
    finally:
        # A cut that died with the output already open (out of disk, a killed
        # encoder) would otherwise leave a half-written .cut.mp4 beside a good
        # input.mp4, in a folder the pipeline later walks.
        if os.path.exists(tmp):
            os.remove(tmp)


def has_audio(path: str) -> bool:
    """Whether the file has a sound track at all."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries",
         "stream=index", "-of", "csv=p=0", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    return bool(out.stdout.strip())


# The loudest a sound track may be and still be silence. ffmpeg reads a track of
# nothing as -91 dB; a talk turned down by 40 dB still peaks at -41.7 dB
# (measured 2026-12-20), so nothing a person could hear is under this.
SILENT_DB = -70.0


def is_silent(path: str) -> bool:
    """Whether the file's first sound track holds nothing to hear from end to
    end. Measured once for the file as it stands (0.25 s for 31 minutes); a
    file that cannot be measured is not called silent."""
    if not os.path.isfile(path):
        return False
    st = os.stat(path)
    return _loudest_db(path, st.st_mtime_ns, st.st_size) < SILENT_DB


@functools.lru_cache(maxsize=64)
def _loudest_db(path: str, _mtime: int, _size: int) -> float:
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-map", "0:a:0", "-vn",
         "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    found = re.search(r"max_volume: (-?[\d.]+|-inf) dB", out.stderr)
    return float(found.group(1)) if found else 0.0


def cut_ranges_command(src: str, out: str, ranges, audio: bool = True, vf: Optional[str] = None) -> list:
    """ffmpeg argv that keeps only `ranges` ([[start, end], ...] in seconds,
    sorted) of src and joins them into one new file.

    Every part is cut with trim/atrim, which is frame- and sample-exact, then
    the parts are joined by the concat filter and encoded once. The picture
    keeps its size and frame rate, the sound its speed: nothing is stretched.
    `vf` is a picture filter run on the joined video in that same encode (the
    black canvas of a picked ratio, app/ratio.py).
    """
    parts, joins = [], ""
    for i, (a, b) in enumerate(ranges):
        parts.append(f"[0:v]trim=start={a:.3f}:end={b:.3f},setpts=PTS-STARTPTS[v{i}]")
        joins += f"[v{i}]"
        if audio:
            parts.append(f"[0:a]atrim=start={a:.3f}:end={b:.3f},asetpts=PTS-STARTPTS[a{i}]")
            joins += f"[a{i}]"
    n = len(ranges)
    joined = "[vj]" if vf else "[v]"
    graph = ";".join(parts) + f";{joins}concat=n={n}:v=1:a={1 if audio else 0}{joined}" + ("[a]" if audio else "")
    if vf:
        graph += f";[vj]{vf}[v]"
    argv = ["ffmpeg", "-y", "-v", "error", "-i", src, "-filter_complex", graph, "-map", "[v]"]
    if audio:
        argv += ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]
    return argv + x264_args("18", []) + [out]


# What "Audio only" can be saved as, and how ffmpeg is asked for each.
AUDIO_CODECS = {"mp3": ["-c:a", "libmp3lame", "-b:a", "192k"], "wav": ["-c:a", "pcm_s16le"],
                "flac": ["-c:a", "flac"], "m4a": ["-c:a", "aac", "-b:a", "256k"]}

# The type each is served as. An audio project's own file is one of the same
# four (audio_format), so its type is read here too.
AUDIO_MIME = {"mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "m4a": "audio/mp4"}


def audio_command(src: str, out: str, fmt: str, ranges=None) -> list:
    """ffmpeg argv that writes the sound of src as a new file in `fmt` (one
    of AUDIO_CODECS): all of it, or only `ranges` ([[start, end], ...] in
    seconds) joined the way cut_ranges_command joins them."""
    argv = ["ffmpeg", "-y", "-v", "error", "-i", src]
    if ranges:
        parts = [f"[0:a]atrim=start={a:.3f}:end={b:.3f},asetpts=PTS-STARTPTS[a{i}]"
                 for i, (a, b) in enumerate(ranges)]
        joins = "".join(f"[a{i}]" for i in range(len(ranges)))
        argv += ["-filter_complex", ";".join(parts) + f";{joins}concat=n={len(ranges)}:v=0:a=1[a]",
                 "-map", "[a]"]
    else:
        argv += ["-vn"]
    return argv + AUDIO_CODECS[fmt] + [out]


def run_new_file(argv: list, seconds: float, what: str) -> None:
    """Run an ffmpeg argv whose last word is a NEW file. A failure raises
    RuntimeError("<what>: <ffmpeg's last line>") with the folders cut off (see
    _failure), and leaves no half-written file behind."""
    out = argv[-1]
    try:
        try:
            r = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=scaled_timeout(seconds, 300))
        except subprocess.TimeoutExpired:
            logger.warning("FFMPEG FAILED what=%s tool=%s timeout", what, os.path.basename(argv[0]))
            raise RuntimeError(what + ": it took too long.")
        if r.returncode != 0:
            # The sentence keeps one line, cut to bare names; the log keeps the tail, with the files the command
            # was given taken out whole (without_names).
            given = [a for a in argv[1:] if re.search(r"\.[A-Za-z]\w{0,7}$", a) and not a.startswith("-") and "=" not in a] + [argv[-1]]
            tail = without_names("\n".join((r.stderr or "").strip().splitlines()[-20:])[-2000:], given)
            logger.warning("FFMPEG FAILED what=%s tool=%s exit=%s stderr=%s", what, os.path.basename(argv[0]), r.returncode, tail)
            raise RuntimeError(_failure(what, r.stderr, argv))
    except RuntimeError:
        if os.path.exists(out):
            os.remove(out)
        raise


def put_back_command(base: str, parts: str, ranges, out: str) -> list:
    """ffmpeg argv that lays `parts` (the pieces of `ranges` joined in order, as
    cut_ranges joins them) back over `base` at their own times: the result has
    base's full length and base's sound, untouched (owner, 2026-11-26)."""
    graph, last, offset = [], "0:v", 0.0
    for i, (a, b) in enumerate(ranges):
        graph.append(f"[1:v]trim=start={offset:.3f}:end={offset + b - a:.3f},setpts=PTS-STARTPTS+{a:.3f}/TB[p{i}]")
        graph.append(f"[{last}][p{i}]overlay=eof_action=pass:enable='between(t,{a:.3f},{b:.3f})'[v{i}]")
        last, offset = f"v{i}", offset + b - a
    # crf 18: the untouched parts are encoded once more, and should not look it.
    return ["ffmpeg", "-y", "-v", "error", "-i", base, "-i", parts, "-filter_complex", ";".join(graph),
            "-map", f"[{last}]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-c:a", "copy", out]


def put_back(base: str, parts: str, ranges, out: str) -> None:
    """Write `out`: `base` with the erased `parts` back in place (put_back_command)."""
    run_new_file(put_back_command(base, parts, ranges, out), video_duration(base),
                 "Could not put the erased parts back")


def cut_ranges(path: str, ranges, on_cut=None) -> None:
    """Keep only `ranges` of the video and join them, in place.

    The same promise as cut_video: the joined file takes the original's place
    in one rename, and `on_cut` runs the instant it has, so a caller can
    record "this video is cut now" before anything else can happen.

    An audio project's file is joined as sound alone (_cut_audio).
    """
    if media_kind(path) == "audio":
        return _cut_audio(path, ranges, on_cut, "Could not join the kept parts")
    tmp = path + ".cut.mp4"
    total = sum(b - a for a, b in ranges)
    try:
        run_new_file(cut_ranges_command(path, tmp, ranges, has_audio(path)), total,
                     "Could not join the kept parts")
        os.replace(tmp, path)
        if on_cut is not None:
            on_cut()
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


# Windows will not replace or delete a file that something still has open:
# the page's player, a download still being saved, a virus scanner. Most let
# go within a moment, so the ask is made again for about two seconds.
HOLD_TRIES, HOLD_STEP = 20, 0.1


def when_free(act, *paths):
    """os.replace or os.remove (`act`) on a file that may still be open
    somewhere: asked again while it is refused as held. One held to the end
    raises the PermissionError, and nothing has been changed."""
    for _ in range(HOLD_TRIES):
        try:
            return act(*paths)
        except PermissionError:
            time.sleep(HOLD_STEP)
    return act(*paths)


def join_video(video: str, sound: str, out: str, video_ranges, sound_ranges, tempo: float = 1.0,
               what: str = "Could not make the dubbed video") -> None:
    """A video brought into an audio project and its dubbed sound, as one new
    file `out`: the kept parts of the picture (`video_ranges`) with the kept
    parts of the sound (`sound_ranges`) played `tempo` times faster, each
    laid end to end from zero. The video's own sound is left out, and neither
    file given is written to.

    The file is as long as the picture kept: a shorter sound ends in silence
    and a longer one is cut there (mux). The picture is copied as it is when
    only its tail is cut; a cut at the head or in the middle encodes it
    again, since a copy would land on the nearest keyframe. A picture mp4
    cannot hold as it is gets encoded too, once the copy has failed. A
    failure raises RuntimeError in the words of `what` (see _failure), and
    `out` appears whole or not at all. An `out` already there that stays
    open elsewhere (Windows, a download still reading it) is left as it is
    and PermissionError is raised (when_free).
    """
    kept = sum(b - a for a, b in video_ranges)
    cut_sound, cut_picture, part = out + ".sound.wav", out + ".picture.mp4", out + ".part.mp4"
    try:
        # A sound that only starts at zero is not whole: as it is, it would
        # play on past where it was cut.
        whole = (len(sound_ranges) == 1 and sound_ranges[0][0] <= 0
                 and sound_ranges[0][1] >= video_duration(sound) - 0.05)
        if not (whole and tempo == 1):
            argv = audio_command(sound, cut_sound, "wav", sound_ranges)
            if tempo != 1:
                # atempo changes the speed and keeps the pitch. Older ffmpeg
                # takes 0.5 to 2 in one step and newer ones drop samples
                # above 2, so a faster speed is several steps of 2 or less.
                steps, left = [], tempo
                while left > 2:
                    steps.append(2.0)
                    left /= 2
                speed = ",".join(f"atempo={step:g}" for step in steps + [left])
                graph = argv.index("-filter_complex") + 1
                argv[graph] = argv[graph].removesuffix("[a]") + "," + speed + "[a]"
            run_new_file(argv, sum(b - a for a, b in sound_ranges), what)
            sound = cut_sound
        picture = video
        if len(video_ranges) != 1 or video_ranges[0][0] > 0:
            run_new_file(cut_ranges_command(video, cut_picture, video_ranges, audio=False), kept, what)
            picture = cut_picture
        r = mux(picture, sound, part, kept)
        if r.returncode != 0 and picture == video:
            run_new_file(cut_ranges_command(video, cut_picture, [[0, kept]], audio=False), kept, what)
            r = mux(cut_picture, sound, part, kept)
        if r.returncode != 0:
            raise RuntimeError(_failure(what, r.stderr, (video, sound, cut_picture, part)))
        when_free(os.replace, part, out)
    finally:
        for scratch in (cut_sound, cut_picture, part):
            if os.path.exists(scratch):
                os.remove(scratch)
