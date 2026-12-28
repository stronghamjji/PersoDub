"""The line check measures a line as long as it will be placed.

MOSS-TTS-Nano made a line with 4.4 s of silence before its words (2026-12-28).
The check measured 2.6 s (all the silence cut), the dub placed 6.6 s (at most
1 s of lead silence is cut, QWEN_TRIM_LEAD_SEC), so a line that did not fit
was never made again."""
import math
import struct
import wave

from app import qwen_pipeline
from app.qwen_assemble import line_play_durations


def _wav(path, silence_s, tone_s, sr=16000):
    frames = [0] * int(silence_s * sr) + [int(8000 * math.sin(i / 5.0)) for i in range(int(tone_s * sr))]
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(struct.pack("<%dh" % len(frames), *frames))


def test_speech_seconds_counts_the_silence_that_stays_placed(tmp_path):
    p = tmp_path / "line.wav"
    _wav(p, silence_s=3.0, tone_s=1.0)
    placed = line_play_durations([str(p)])[0]
    assert placed > 2.5   # 1 s of the 3 s lead cut, the rest stays
    assert abs(qwen_pipeline._speech_seconds(str(p)) - placed) < 0.05
