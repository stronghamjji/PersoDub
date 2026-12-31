"""media.put_back: the erased parts laid back over the whole video at their own
times, so an erase of some parts keeps the video's full length and its sound
(owner, 2026-11-26: "그 시간만 지우기"). Real ffmpeg: what matters is the picture."""
import os
import subprocess

from app import media
from tests.marks import needs_ffmpeg


def _frame_mean(path, at):
    """The mean brightness of the frame at `at` seconds (0-255)."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(at), "-i", path, "-frames:v", "1",
                          "-vf", "scale=16:16,format=gray", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    return sum(raw) / len(raw)


@needs_ffmpeg
def test_put_back_keeps_the_length_and_the_sound_and_changes_only_the_parts(tmp_path):
    base = str(tmp_path / "input.mp4")
    # 6 s of a grey picture with a tone under it.
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=160x90:r=25:d=6",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-shortest",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", base], check=True)
    ranges = [[1.0, 2.0], [4.0, 5.0]]
    part = str(tmp_path / "part.mp4")
    subprocess.run(["cp", base, part], check=True)
    media.cut_ranges(part, ranges)
    # The "erase": the joined parts turned white, so a changed frame is plain to see.
    erased = str(tmp_path / "part_erased.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-i", part, "-vf", "lutyuv=y=235", "-an",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", erased], check=True)
    out = str(tmp_path / "erased.mp4")

    media.put_back(base, erased, ranges, out)

    assert abs(media.video_duration(out) - 6.0) < 0.1
    assert media.has_audio(out)
    grey = _frame_mean(base, 3.0)
    for at in (1.5, 4.5):
        assert _frame_mean(out, at) > grey + 60, f"the part at {at}s was not laid back"
    for at in (0.5, 3.0, 5.5):
        assert abs(_frame_mean(out, at) - grey) < 8, f"{at}s is outside the parts and changed"
    assert os.path.getsize(out) > 0
