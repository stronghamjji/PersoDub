"""Perso's own reason for a failed dubbing (owner, 2026-11-19): the project
record says why in a sentence per language (failureReason and
engineErrorMessage.errorMessage), and the app showed only "Perso said:
Failed" for a paid dubbing. No network: every Perso answer here is made up in
the test."""
import pytest

from app import i18n, perso_client, pipeline
from app.perso_client import PersoClient, PersoProjectFailedError, failure_reason, sentence_in
from tests.test_perso import _FakeHttpxResponse, _install_fake_perso_dub_http

EN = "An unauthorized voice was detected. Please use a different voice and try again."
KO = "서비스 정책상 허가되지 않은 목소리가 확인되었습니다. 다른 음성을 사용해 다시 시도해주세요."

# The record Perso kept for a failed project (measured 2026-11-19), less what
# this does not read.
RECORD = {
    "progress": 100, "progressReason": "Failed", "hasFailed": False,
    "failureReason": "ENGINE_ERROR",
    "engineErrorMessage": {"errorMessage": {"en": EN, "ko": KO, "pt": "Uma voz não autorizada.",
                                            "es-es": "Una voz no autorizada.", "es-mx": "Una voz no autorizada."}},
}


# ---- reading the record ----

def test_the_measured_record_gives_its_code_and_each_languages_sentence():
    got = failure_reason(RECORD)
    assert got["code"] == "ENGINE_ERROR"
    assert got["messages"]["en"] == EN and got["messages"]["ko"] == KO


def test_a_record_with_only_the_code_has_no_sentences():
    assert failure_reason({"failureReason": "AUDIO_PIPELINE_FAILED"}) == {
        "code": "AUDIO_PIPELINE_FAILED", "messages": {}}


@pytest.mark.parametrize("record", [
    {}, None, "Failed", [],
    {"engineErrorMessage": None},
    {"engineErrorMessage": "An unauthorized voice"},
    {"engineErrorMessage": ["en", EN]},
    {"engineErrorMessage": {"errorMessage": None}},
    {"engineErrorMessage": {"errorMessage": "An unauthorized voice"}},
    {"engineErrorMessage": {"errorMessage": {"en": None, "ko": 3, "pt": ["x"], "es": "  "}}},
    {"failureReason": None}, {"failureReason": {"code": 1}},
], ids=["empty", "none", "string", "list", "engine-null", "engine-string", "engine-list",
        "messages-null", "messages-string", "messages-not-strings", "code-null", "code-dict"])
def test_no_fields_or_odd_ones_give_nothing_and_never_raise(record):
    assert failure_reason(record) == {"code": "", "messages": {}}


def test_a_sentence_is_one_line_of_at_most_300_characters():
    got = failure_reason({"engineErrorMessage": {"errorMessage": {"en": "a  b\n\tc " + "x" * 1000}}})
    assert got["messages"]["en"].startswith("a b c x")
    assert len(got["messages"]["en"]) == 300


def test_the_sentence_is_the_languages_own_else_english_else_any():
    assert sentence_in({"en": EN, "ko": KO}, "ko") == KO
    assert sentence_in({"en": EN, "ko": KO}, "en") == EN
    assert sentence_in({"en": EN, "pt": "pt"}, "ko") == EN
    assert sentence_in({"pt": "pt"}, "ko") == "pt"
    assert sentence_in({}, "ko") == "" and sentence_in(None, "ko") == ""


# ---- the dubbing's polling ----

def _client(monkeypatch, progress, record=None, record_fails=False):
    """A client whose progress poll answers `progress` once and whose
    project record answers `record` (or fails)."""
    calls = _install_fake_perso_dub_http(monkeypatch, progress_sequence=[progress])
    fake_get = perso_client.httpx.get
    asked = []

    def get(url, params=None, headers=None, timeout=None):
        if url.endswith("/projects/888/spaces/999"):
            asked.append((url, timeout))
            if record_fails:
                raise perso_client.httpx.ReadTimeout("slow")
            return _FakeHttpxResponse({"result": record or {}})
        return fake_get(url, params=params, headers=headers, timeout=timeout)

    monkeypatch.setattr(perso_client.httpx, "get", get)
    monkeypatch.setattr(perso_client.time, "sleep", lambda s: None)
    return PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0), asked, calls


def _dub(client, tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    traced = []

    def log(msg):
        pass

    log.trace = lambda msg, level="INFO": traced.append((level, msg))
    client.trace = log.trace   # as app/dub_launch.py sets it
    with pytest.raises(PersoProjectFailedError) as caught:
        client.dub_video(str(video), str(tmp_path / "out.mp4"), "ko", "en", log=log)
    return caught.value, [m for _l, m in traced]


def test_a_poll_that_carries_the_reason_is_read_without_asking_again(monkeypatch, tmp_path):
    client, asked, _ = _client(monkeypatch, RECORD)
    e, traced = _dub(client, tmp_path)
    assert asked == []
    assert e.failure == {"code": "ENGINE_ERROR", "messages": failure_reason(RECORD)["messages"]}
    # Once in the job's file: the code and the English sentence.
    said = [m for m in traced if "ENGINE_ERROR" in m]
    assert said == ["Perso dubbing project 888: Perso said ENGINE_ERROR: " + EN]
    # What the exception says is as it was.
    assert str(e) == "Perso dubbing failed: Failed"


def test_a_poll_without_it_reads_the_project_record_once(monkeypatch, tmp_path):
    client, asked, _ = _client(monkeypatch, {"progressReason": "Failed", "hasFailed": True}, record=RECORD)
    e, _ = _dub(client, tmp_path)
    assert len(asked) == 1
    assert e.failure["code"] == "ENGINE_ERROR" and e.failure["messages"]["ko"] == KO


CODE_ONLY_POLL = {"progressReason": "Failed", "hasFailed": True, "failureReason": "ENGINE_ERROR"}


def test_a_poll_with_only_the_code_still_reads_the_sentences_from_the_record(monkeypatch, tmp_path):
    # The sentences were only ever measured in the record: a code in
    # the poll must not stop the record from being read (review I1).
    record = {"engineErrorMessage": RECORD["engineErrorMessage"]}
    client, asked, _ = _client(monkeypatch, CODE_ONLY_POLL, record=record)
    e, _ = _dub(client, tmp_path)
    assert len(asked) == 1
    assert e.failure == {"code": "ENGINE_ERROR", "messages": failure_reason(RECORD)["messages"]}


def test_a_poll_with_only_the_code_and_a_record_read_that_fails_keeps_the_code(monkeypatch, tmp_path):
    client, asked, _ = _client(monkeypatch, CODE_ONLY_POLL, record_fails=True)
    e, _ = _dub(client, tmp_path)
    assert len(asked) == 1
    assert e.failure == {"code": "ENGINE_ERROR", "messages": {}}


def test_the_record_is_read_once_with_a_short_timeout(monkeypatch, tmp_path):
    # It holds back the paid failure's screen (review M1): about 10 s in all,
    # and asked once only.
    client, asked, _ = _client(monkeypatch, {"progressReason": "Failed", "hasFailed": True}, record=RECORD)
    _dub(client, tmp_path)
    assert [t for _url, t in asked] == [perso_client.RECORD_READ_TIMEOUT]
    limit = perso_client.RECORD_READ_TIMEOUT
    assert limit.connect + limit.read <= 10 and limit.write <= 10 and limit.pool <= 10


@pytest.mark.parametrize("record,fails", [({}, False), (None, True)], ids=["no-fields", "read-fails"])
def test_a_record_without_it_or_a_read_that_fails_changes_nothing(monkeypatch, tmp_path, record, fails):
    client, asked, _ = _client(monkeypatch, {"progressReason": "Failed", "hasFailed": True},
                               record=record, record_fails=fails)
    e, traced = _dub(client, tmp_path)
    assert len(asked) == 1
    assert e.failure is None
    assert not any("Perso said" in m for m in traced)


def test_a_finished_project_asks_for_no_reason(monkeypatch, tmp_path):
    client, asked, _ = _client(monkeypatch, {"progressReason": "Completed"}, record=RECORD)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client.dub_video(str(video), str(tmp_path / "out.mp4"), "ko", "en")
    assert asked == []


# ---- the paid dubbing's failure ----

def _failed_with(failure, code=""):
    e = PersoProjectFailedError("Perso dubbing", "Failed", code, failure=failure)
    notices = []
    with pytest.raises(RuntimeError) as caught:
        pipeline.raise_notice(e, lambda _m: None, notices.append)
    return caught.value, notices[0]


ASK_EN = "Ask Perso if it keeps happening."
SENTENCE_EN = "Perso could not finish this job. Try again, or check the project on Perso."


def test_a_failed_paid_dubbing_says_persos_sentence_in_english_and_in_korean(monkeypatch):
    monkeypatch.setattr(i18n, "_language", "ko")
    ko = i18n._table("ko")
    err, notice = _failed_with(failure_reason(RECORD))
    # English (the job's error, the log, the reports): Perso's English sentence
    # where the bare word was.
    assert str(err) == f"{SENTENCE_EN} Perso said: {EN} {ASK_EN}"
    # The screen: our sentence, and Perso's Korean sentence under it.
    assert err.shown == f"{ko[SENTENCE_EN]} {ko[ASK_EN]}"
    assert err.detail == KO
    assert not err.detail.startswith(ko["Perso said: {said}"].split("{said}")[0].strip())
    assert notice["message_shown"] == f"{ko[SENTENCE_EN]} {err.detail} {ko[ASK_EN]}"


def test_on_an_english_computer_the_screen_says_the_english_sentence():
    err, _ = _failed_with(failure_reason(RECORD))
    assert err.detail == EN
    assert not err.detail.startswith("Perso said")
    assert err.shown == f"{SENTENCE_EN} {ASK_EN}"


def test_a_code_perso_gave_still_follows_its_sentence(monkeypatch):
    monkeypatch.setattr(i18n, "_language", "ko")
    ko = i18n._table("ko")
    err, _ = _failed_with(failure_reason(RECORD), code="VT5001")
    assert str(err) == f"{SENTENCE_EN} Perso said: {EN} (VT5001) {ASK_EN}"
    assert err.detail == "%s %s" % (KO, ko["Error code {code}"].replace("{code}", "VT5001"))
    assert not err.detail.startswith(ko["Perso said: {said}"].split("{said}")[0].strip())


@pytest.mark.parametrize("failure", [None, {"code": "AUDIO_PIPELINE_FAILED", "messages": {}}],
                         ids=["nothing", "code-only"])
def test_with_no_sentence_the_failure_reads_exactly_as_today(failure):
    err, notice = _failed_with(failure)
    assert str(err) == f"{SENTENCE_EN} Perso said: Failed {ASK_EN}"
    assert err.shown == f"{SENTENCE_EN} {ASK_EN}"
    assert err.detail is None
    assert notice["message_shown"] == f"{SENTENCE_EN} {ASK_EN}"


def test_the_screen_logs_error_line_never_carries_persos_sentence(tmp_path):
    # The desktop app sorts a failure by the job's last screen lines
    # (desktop/src/usageIpc.js classifyError), which hold this "Error:" line,
    # and its machine-side words come first: a sentence saying "timed out" or
    # "unsupported" would count Perso's refusal as this computer's fault
    # (review M4). The line is what it was without a sentence.
    said = {"code": "ENGINE_ERROR", "messages": {
        "en": "Processing timed out on an unsupported audio format.", "ko": "처리 시간이 초과되었습니다."}}

    def error_line(failure):
        lines = []
        e = PersoProjectFailedError("Perso dubbing", "Failed", "VT5001", failure=failure)
        with pytest.raises(RuntimeError) as caught:
            pipeline.raise_notice(e, lines.append, None)
        return lines, caught.value

    with_sentence, err = error_line(said)
    assert with_sentence == error_line(None)[0] == [
        f"   Error: {SENTENCE_EN} Perso said: Failed (VT5001) {ASK_EN}"]
    assert "timed out" not in with_sentence[0] and "unsupported" not in with_sentence[0]
    # The job's own English error still carries it.
    assert "Processing timed out on an unsupported audio format." in str(err)

    # Through a real job: the screen lines the page hands the desktop app
    # (ui/src/app.mjs countDub, the last six) are the same with the sentence
    # as without it, so the failure sorts the same; the error keeps it.
    from app.jobs import JobStore
    from tests.test_i18n import _failed

    def screen_lines(failure, tmp):
        store = JobStore(log_dir=str(tmp / "logs"))
        jid = store.create()
        store.update(jid, work_dir=str(tmp))

        def target(log):
            pipeline.raise_notice(PersoProjectFailedError("Perso dubbing", "Failed", "VT5001", failure=failure),
                                  log, None)

        store.start(jid, target)
        job = _failed(store, jid)
        return job["logs"][-6:], job["error"]

    with_lines, with_error = screen_lines(said, tmp_path / "a")
    without_lines, without_error = screen_lines(None, tmp_path / "b")
    assert with_lines == without_lines
    assert not any("timed out" in line or "unsupported" in line for line in with_lines)
    assert "Processing timed out on an unsupported audio format." in with_error
    assert "Processing timed out" not in without_error
