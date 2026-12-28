# -*- coding: utf-8 -*-
"""Reading a job's script, pairing it with its source, and measuring line length.

Pure logic over files only -- no container, no network, no TTS (docs/development.md).
"""
import json
import os
import wave

import pytest

from app.dub_script import (
    DUB_NAME,
    EDITED_NAME,
    ORIGINAL_NAME,
    edit_line,
    export_srt,
    load_lines,
    note_voice_text,
    script_path,
)
from app.text.srt import build_srt

# Spelled out rather than imported from app.dub_script: a test that names the
# constant the implementation introduces fails at import when the implementation
# is missing, which tells you nothing about the behaviour it is meant to pin.
SPEAKERS_NAME = "speakers.json"


def write(path, cues):
    """Write (start, end, text) triples out as an SRT file."""
    path.write_text(
        build_srt([{"start": s, "end": e, "text": t} for s, e, t in cues]),
        encoding="utf-8",
    )


def write_wav(path, seconds, rate=24000):
    """Write a silent wav of exactly `seconds` -- only its length is ever read."""
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))


def test_load_lines_reports_speaker_and_audio_length(tmp_path):
    # Who says a line, and how long the voice that was made for it actually runs:
    # the finished screen colours a chip by the first and measures the slot with
    # the second. Both are read off files beside the script, and both are simply
    # missing on a job that never wrote them.
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "정말")])
    (tmp_path / SPEAKERS_NAME).write_text(json.dumps([
        {"start": 0.0, "end": 1.7, "speaker": "SPEAKER_00"},
        {"start": 2.9, "end": 5.7, "speaker": "SPEAKER_01"},
    ]), encoding="utf-8")
    write_wav(tmp_path / "qwen_line_0.wav", seconds=1.36)

    lines = load_lines(str(tmp_path), "ko")

    assert lines[0]["speaker"] == "SPEAKER_00"
    assert lines[1]["speaker"] == "SPEAKER_01"
    assert abs(lines[0]["audio_sec"] - 1.36) < 0.02
    assert lines[1]["audio_sec"] is None


def test_load_lines_reports_a_voice_older_than_the_script(tmp_path):
    # Two lines rewritten, one remade before the remake kept a record of its
    # words: the files themselves say which voice caught up -- the script was
    # written after the first wav and before the second.
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "정말")])
    write(tmp_path / EDITED_NAME, [(0.0, 1.7, "누구"), (2.9, 5.7, "진짜")])
    write_wav(tmp_path / "qwen_line_0.wav", seconds=1.0)
    write_wav(tmp_path / "qwen_line_1.wav", seconds=1.0)
    os.utime(tmp_path / "qwen_line_0.wav", (1000, 1000))     # made long ago
    os.utime(tmp_path / EDITED_NAME, (2000, 2000))           # script rewritten since
    os.utime(tmp_path / "qwen_line_1.wav", (3000, 3000))     # remade after that

    lines = load_lines(str(tmp_path), "ko")

    assert lines[0]["voice_stale"] is True
    assert lines[1]["voice_stale"] is False


def test_a_line_the_dub_itself_spoke_is_never_stale(tmp_path):
    # Its words are translated.srt's own, however the file times fall: the
    # script file is rewritten whole on every edit of any line.
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "정말")])
    write(tmp_path / EDITED_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "진짜")])
    write_wav(tmp_path / "qwen_line_0.wav", seconds=1.0)
    os.utime(tmp_path / "qwen_line_0.wav", (1000, 1000))
    os.utime(tmp_path / EDITED_NAME, (2000, 2000))

    assert load_lines(str(tmp_path), "ko")[0]["voice_stale"] is False


def test_a_remade_voice_stays_fresh_when_another_line_is_rewritten(tmp_path):
    # Translate all lines again (every voice remade), then one line again: the
    # script file is rewritten whole, but the remake recorded the words each
    # voice was made from, so only the line whose words changed is stale.
    # (Windows six-bundle test, 2026-09-29: 19 fresh voices went red.)
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "정말")])
    write(tmp_path / EDITED_NAME, [(0.0, 1.7, "누구"), (2.9, 5.7, "진짜")])
    write_wav(tmp_path / "qwen_line_0.wav", seconds=1.0)
    write_wav(tmp_path / "qwen_line_1.wav", seconds=1.0)
    note_voice_text(str(tmp_path), 1, "누구")
    note_voice_text(str(tmp_path), 2, "정말로")          # made from older words
    os.utime(tmp_path / "qwen_line_0.wav", (1000, 1000))
    os.utime(tmp_path / "qwen_line_1.wav", (1000, 1000))
    os.utime(tmp_path / EDITED_NAME, (2000, 2000))       # rewritten after both

    lines = load_lines(str(tmp_path), "ko")

    assert lines[0]["voice_stale"] is False
    assert lines[1]["voice_stale"] is True


def test_load_lines_without_a_voice_file_is_never_stale(tmp_path):
    # Nothing to compare: a job whose per-line wavs were never kept must not
    # show every line as waiting for a voice that is not coming.
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가")])

    assert load_lines(str(tmp_path), "ko")[0]["voice_stale"] is False


def test_load_lines_without_those_files_reports_neither(tmp_path):
    # Every job made before speakers.json existed, and every job whose per-line
    # wavs were cleaned up, still has to open.
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가")])

    line = load_lines(str(tmp_path), "ko")[0]

    assert line["speaker"] is None
    assert line["audio_sec"] is None


def test_pairs_translation_with_source_by_time(tmp_path):
    # Sentence splitting after translation (app/pipeline.py:235) can turn one source line
    # into two translated ones, so line numbers no longer line up -- pairing by number
    # would leave the second translation without a source. Pair by time instead.
    write(tmp_path / ORIGINAL_NAME, [(0.0, 4.0, "You have no idea what you have done.")])
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "네가 무슨 짓을 했는지"), (2.0, 4.0, "넌 몰라")])

    lines = load_lines(str(tmp_path), "ko")

    assert [line["line"] for line in lines] == [1, 2]
    # both halves point at the same source line
    assert [line["source"] for line in lines] == [
        "You have no idea what you have done.",
        "You have no idea what you have done.",
    ]


def test_reports_slot_and_whether_it_fits(tmp_path):
    # Korean is estimated at 6.2 syllables/sec, so a 2.0s slot fits roughly 11-14 chars.
    write(tmp_path / ORIGINAL_NAME, [(0.0, 2.0, "Stay with me.")])
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "이건 도저히 이 시간 안에 다 읽을 수 없는 아주 긴 문장입니다")])

    line = load_lines(str(tmp_path), "ko")[0]

    assert line["slot"] == 2.0
    assert line["estimated"] > 2.0
    assert line["fits"] is False


def test_short_line_also_does_not_fit(tmp_path):
    # A line too short for its slot leaves dead silence, so it is "not fitting" too --
    # app.text.length_fit.in_window is a window, not a ceiling.
    write(tmp_path / ORIGINAL_NAME, [(0.0, 6.0, "A very long sentence indeed.")])
    write(tmp_path / DUB_NAME, [(0.0, 6.0, "응")])

    assert load_lines(str(tmp_path), "ko")[0]["fits"] is False


def test_missing_original_leaves_source_empty(tmp_path):
    # Jobs from before original.srt existed, and jobs given a ready-made translated SRT
    # (app/main.py:315), never go through _auto_translate_srt -- still readable, no source.
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "네가 무슨 짓을 했는지 넌 몰라")])

    lines = load_lines(str(tmp_path), "ko")

    assert len(lines) == 1
    assert lines[0]["source"] is None
    assert lines[0]["text"] == "네가 무슨 짓을 했는지 넌 몰라"


def test_edited_file_wins_over_the_dubbed_one(tmp_path):
    # translated.srt is what the dub actually read; edits always land in edited.srt.
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "옛날 번역")])
    write(tmp_path / EDITED_NAME, [(0.0, 2.0, "고친 번역")])

    assert script_path(str(tmp_path)).endswith(EDITED_NAME)
    assert load_lines(str(tmp_path), "ko")[0]["text"] == "고친 번역"


def test_missing_script_raises_a_clear_error(tmp_path):
    with pytest.raises(FileNotFoundError):
        load_lines(str(tmp_path), "ko")


def test_edit_writes_to_edited_and_leaves_the_dub_alone(tmp_path):
    # translated.srt is the record of what the dub actually read -- without it there is
    # nothing to compare an edit against, so edits go to edited.srt instead.
    write(tmp_path / ORIGINAL_NAME, [(0.0, 2.0, "Stay with me.")])
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "나와 함께 여기 있어주세요 제발 부탁")])  # 2.57s, overshoots

    line = edit_line(str(tmp_path), 1, "정신 차려요 지금 당장 어서", "ko")  # 1.89s, inside [1.70, 2.30]

    assert line["line"] == 1
    assert line["text"] == "정신 차려요 지금 당장 어서"
    assert line["fits"] is True
    assert (tmp_path / EDITED_NAME).exists()
    assert "나와 함께 여기 있어주세요 제발 부탁" in (tmp_path / DUB_NAME).read_text(encoding="utf-8")


def test_second_edit_builds_on_the_first(tmp_path):
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "첫째 줄"), (2.0, 4.0, "둘째 줄")])

    edit_line(str(tmp_path), 1, "고친 첫째", "ko")
    edit_line(str(tmp_path), 2, "고친 둘째", "ko")

    assert [ln["text"] for ln in load_lines(str(tmp_path), "ko")] == ["고친 첫째", "고친 둘째"]


def test_edit_keeps_the_timing(tmp_path):
    # Only the words change. Shifting a line's timing would pull the voice out of sync.
    write(tmp_path / DUB_NAME, [(1.5, 3.25, "옛날 번역")])

    line = edit_line(str(tmp_path), 1, "새 번역", "ko")

    assert line["start"] == 1.5
    assert line["end"] == 3.25


def test_edit_rejects_a_line_number_out_of_range(tmp_path):
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "한 줄뿐")])

    with pytest.raises(ValueError) as e:
        edit_line(str(tmp_path), 7, "아무거나", "ko")
    assert "7" in str(e.value)
    assert "1" in str(e.value)  # says how many lines there actually are


def test_export_writes_the_current_script(tmp_path):
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "옛날 번역")])
    out = tmp_path / "exported.srt"

    export_srt(str(tmp_path), str(out))
    assert "옛날 번역" in out.read_text(encoding="utf-8")

    edit_line(str(tmp_path), 1, "고친 번역", "ko")
    export_srt(str(tmp_path), str(out))
    assert "고친 번역" in out.read_text(encoding="utf-8")
    assert "옛날 번역" not in out.read_text(encoding="utf-8")


def test_exporting_a_job_with_no_script_says_so_in_words(tmp_path):
    # The assistant's export_script tool shows the exception to the user, and a
    # bare FileNotFoundError said nothing about what had gone wrong.
    with pytest.raises(ValueError) as e:
        export_srt(str(tmp_path), "script.srt")
    assert "no script" in str(e.value)


def test_a_script_cannot_be_written_outside_its_own_job_folder(tmp_path):
    """export_script is the one tool that names its own destination, and it
    runs in the MCP server -- a separate process, so the CLI's sandbox never
    sees the write. The folder is the fence."""
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "번역")])
    outside = tmp_path.parent / "escaped.srt"

    for bad in (str(outside), "../escaped.srt", "../../escaped.srt",
                "/tmp/persodub-escaped.srt"):
        with pytest.raises(ValueError) as e:
            export_srt(str(tmp_path), bad)
        assert "job folder" in str(e.value)
    assert not outside.exists()


def test_the_job_folder_itself_is_not_a_script_file(tmp_path):
    """An empty name or "." resolves to the folder, which is inside the fence
    but not a file -- refuse it with a hint instead of crashing on open()."""
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "번역")])

    for bad in ("", ".", str(tmp_path)):
        with pytest.raises(ValueError) as e:
            export_srt(str(tmp_path), bad)
        assert "file name" in str(e.value)


def test_a_plain_file_name_lands_in_the_job_folder(tmp_path):
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "번역")])

    out = export_srt(str(tmp_path), "for-the-pipeline.srt")
    assert out == str((tmp_path / "for-the-pipeline.srt").resolve())
    assert "번역" in open(out, encoding="utf-8").read()


def test_a_subfolder_of_the_job_is_still_inside(tmp_path):
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "번역")])
    (tmp_path / "out").mkdir()

    out = export_srt(str(tmp_path), "out/script.srt")
    assert os.path.exists(out)


def test_exporting_into_a_folder_that_is_not_there_says_which_folder(tmp_path):
    # The assistant shows this message to the user. Writing straight into a
    # missing folder raised a FileNotFoundError that read like a crash and put
    # the job's whole path on screen.
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "번역")])

    with pytest.raises(ValueError) as e:
        export_srt(str(tmp_path), "sub/dir/script.srt")
    assert "sub/dir" in str(e.value)
    assert str(tmp_path) not in str(e.value)


def test_load_lines_judges_fit_by_the_voice_once_there_is_one(tmp_path):
    # Short words, long voice: the estimate from the characters says the line
    # fits, the wav on disk runs 0.9s past its slot. The screen shows +0.9s
    # from the wav; the agent read fits=true from the estimate and named the
    # wrong lines (0.6.2 full test, F9, 2026-09-16). Same rule, same answer.
    write(tmp_path / DUB_NAME, [(0.0, 2.0, "네"), (3.0, 5.0, "네"), (6.0, 8.0, "네")])
    write_wav(tmp_path / "qwen_line_0.wav", seconds=2.9)
    write_wav(tmp_path / "qwen_line_1.wav", seconds=2.02)

    lines = load_lines(str(tmp_path), "ko")

    assert lines[0]["fits"] is False and abs(lines[0]["over"] - 0.9) < 0.02
    # A hair over is not over: the tolerance the screen uses.
    assert lines[1]["fits"] is True and lines[1]["over"] == 0
    # No voice yet: the estimate's verdict stands, and there is nothing to measure.
    assert lines[2]["audio_sec"] is None and lines[2]["over"] == 0


def test_load_lines_says_how_far_short_of_its_slot_a_line_falls(tmp_path):
    # The screen marks a line half a second or more short as it does one too long (owner, 2026-12-03); the agent,
    # given only `over`, named 2 lines where the screen showed 7 in red (checklist F9, 2026-12-19).
    write(tmp_path / DUB_NAME, [(0.0, 4.0, "네"), (5.0, 7.0, "네"), (8.0, 10.0, "네")])
    write_wav(tmp_path / "qwen_line_0.wav", seconds=2.1)
    write_wav(tmp_path / "qwen_line_1.wav", seconds=1.6)
    write_wav(tmp_path / "qwen_line_2.wav", seconds=2.9)

    lines = load_lines(str(tmp_path), "ko")

    assert abs(lines[0]["short"] - 1.9) < 0.02 and lines[0]["fits"] is True
    assert lines[1]["short"] == 0      # under half a second short is not short
    assert lines[2]["short"] == 0 and lines[2]["over"] > 0


def test_a_line_put_back_after_its_voice_was_remade_is_stale(tmp_path):
    # Edited, remade, then reverted: the words are the dub's own again and the
    # voice still says the edit (review, 2026-09-29).
    write(tmp_path / DUB_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "정말")])
    write(tmp_path / EDITED_NAME, [(0.0, 1.7, "누가"), (2.9, 5.7, "정말")])
    write_wav(tmp_path / "qwen_line_0.wav", seconds=1.0)
    note_voice_text(str(tmp_path), 1, "누구")

    lines = load_lines(str(tmp_path), "ko")

    assert lines[0]["voice_stale"] is True
    assert lines[1]["voice_stale"] is False
