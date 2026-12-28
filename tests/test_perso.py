"""Perso STT integration tests — without real API calls, pure functions are verified
against real json, and the pipeline branch is verified with a fake client.
"""
import json
import logging
import os
import re

import httpx
import pytest

from app import perso_client as perso_client_module
from app.perso_client import (
    PersoClient,
    PersoCreditExhaustedError,
    PersoInvalidKeyError,
    PersoProjectFailedError,
    PersoUnavailableError,
    perso_failure,
    perso_to_cues,
    pick_speaker_spans,
    short_reason,
)

FIXTURE = os.environ.get(
    "PERSODUB_PERSO_FIXTURE",
    os.path.join(os.path.dirname(__file__), "fixtures", "perso_stt_sample.json"),
)


def _load_script():
    if not os.path.exists(FIXTURE):
        pytest.skip(f"Perso STT sample not found at {FIXTURE}")
    with open(FIXTURE, encoding="utf-8") as f:
        return json.load(f)


# ── 1. Constructor: ValueError when the key is missing ────────────────────────────────
def test_client_requires_api_key(monkeypatch):
    monkeypatch.delenv("PERSO_API_KEY", raising=False)
    with pytest.raises(ValueError):
        PersoClient()


def test_client_reads_space_seq_env(monkeypatch):
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.setenv("PERSO_SPACE_SEQ", "999")
    assert PersoClient().space_seq == 999


# ── 1b. space_seq auto-resolution (mirrors the official plugin's space.mjs:
#        env pin above wins → else GET /portal/api/v1/spaces with the key,
#        filter to dubbing-capable spaces, a single candidate resolves
#        silently, several must be chosen by hand) ──────────────────────────
class _FakeSpacesResponse:
    status_code = 200

    def __init__(self, spaces):
        self._spaces = spaces

    def raise_for_status(self):
        pass

    def json(self):
        return {"result": self._spaces}


def _fake_spaces_get(spaces, calls):
    def fake_get(url, **kwargs):
        calls.append(url)
        assert url.endswith("/portal/api/v1/spaces")
        assert kwargs["headers"]["XP-API-KEY"] == "dummy"
        return _FakeSpacesResponse(spaces)
    return fake_get


def test_space_seq_resolved_from_single_space(monkeypatch):
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    calls = []
    monkeypatch.setattr(perso_client_module.httpx, "get",
                        _fake_spaces_get([{"spaceSeq": 999999, "spaceName": "ACME"}], calls))
    assert PersoClient().space_seq == 999999
    assert len(calls) == 1


def test_space_seq_prefers_video_translator_spaces(monkeypatch):
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    spaces = [
        {"spaceSeq": 1, "spaceName": "avatar-only", "serviceType": "avatar"},
        {"spaceSeq": 2, "spaceName": "dub", "serviceType": "video_translator"},
    ]
    monkeypatch.setattr(perso_client_module.httpx, "get", _fake_spaces_get(spaces, []))
    assert PersoClient().space_seq == 2


def test_space_seq_ignores_studio_twin_spaces(monkeypatch):
    # Perso pairs each account with a "studio" sibling that also carries
    # useVideoTranslatorEdit=True (observed live 2026-08-06: every workspace
    # appeared twice). Only the video_translator one is a dubbing workspace --
    # with the studio twin filtered out, this common shape resolves silently
    # instead of demanding a manual pick between two copies of one name.
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    spaces = [
        {"spaceSeq": 600002, "spaceName": "acme", "serviceType": "studio",
         "useVideoTranslatorEdit": True},
        {"spaceSeq": 48, "spaceName": "acme", "serviceType": "video_translator",
         "useVideoTranslatorEdit": True},
    ]
    monkeypatch.setattr(perso_client_module.httpx, "get", _fake_spaces_get(spaces, []))
    assert PersoClient().space_seq == 48


def test_space_seq_falls_back_to_vt_edit_spaces(monkeypatch):
    # No video_translator space at all, but one marked dubbing-editable:
    # usable rather than "no accessible workspace".
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    spaces = [
        {"spaceSeq": 9, "spaceName": "solo-studio", "serviceType": "studio",
         "useVideoTranslatorEdit": True},
        {"spaceSeq": 10, "spaceName": "avatar", "serviceType": "avatar"},
    ]
    monkeypatch.setattr(perso_client_module.httpx, "get", _fake_spaces_get(spaces, []))
    assert PersoClient().space_seq == 9


def test_space_seq_ambiguous_raises_with_listing(monkeypatch):
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    spaces = [
        {"spaceSeq": 1, "spaceName": "one", "serviceType": "video_translator"},
        {"spaceSeq": 2, "spaceName": "two", "serviceType": "video_translator"},
    ]
    monkeypatch.setattr(perso_client_module.httpx, "get", _fake_spaces_get(spaces, []))
    with pytest.raises(ValueError, match="PERSO_SPACE_SEQ"):
        PersoClient()


def test_space_seq_no_spaces_raises(monkeypatch):
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.delenv("PERSO_SPACE_SEQ", raising=False)
    monkeypatch.setattr(perso_client_module.httpx, "get", _fake_spaces_get([], []))
    with pytest.raises(ValueError):
        PersoClient()


# ── 1c. list_dubbing_spaces — feeds the Settings workspace picker ──────────
class _FakePlanResponse:
    def __init__(self, status_code, credits=None):
        self.status_code = status_code
        self._credits = credits

    def raise_for_status(self):
        pass

    def json(self):
        return {"result": {"remainingQuota": {"remainingQuota": self._credits}}}


def test_list_dubbing_spaces_carries_name_tier_credits(monkeypatch):
    spaces = [
        {"spaceSeq": 999999, "spaceName": "ACME", "tier": "pro", "serviceType": "video_translator"},
        {"spaceSeq": 48, "spaceName": "My Workspace", "serviceType": "video_translator"},
    ]
    credits = {999999: 3400, 48: 120}

    def fake_get(url, **kwargs):
        if url.endswith("/portal/api/v1/spaces"):
            return _FakeSpacesResponse(spaces)
        seq = int(url.split("/spaces/")[1].split("/")[0])
        return _FakePlanResponse(200, credits[seq])

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    out = perso_client_module.list_dubbing_spaces("dummy")
    assert out == [
        {"seq": 999999, "name": "ACME", "tier": "pro", "credits": 3400},
        {"seq": 48, "name": "My Workspace", "tier": None, "credits": 120},
    ]


def test_describe_workspace_names_the_active_space_with_credits(monkeypatch):
    # Feeds the job-log line "Perso workspace: NAME (#seq), N credits left" --
    # added after a job billed a different workspace than the user believed
    # was selected (saved-but-not-restarted pin, 2026-08-06).
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.setenv("PERSO_SPACE_SEQ", "999999")

    def fake_get(url, **kwargs):
        if url.endswith("/portal/api/v1/spaces"):
            return _FakeSpacesResponse([
                {"spaceSeq": 999999, "spaceName": "ACME", "tier": "Free", "serviceType": "video_translator"},
                {"spaceSeq": 48, "spaceName": "other", "serviceType": "video_translator"},
            ])
        assert "/spaces/999999/" in url
        return _FakePlanResponse(200, 190075)

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    # The plan too, from the same read: a dubbing nobody chose a model for
    # takes the plan's default (app/languages.py model_for).
    assert PersoClient().describe_workspace() == {"seq": 999999, "name": "ACME", "tier": "Free",
                                                  "credits": 190075}


def test_describe_workspace_fails_soft(monkeypatch):
    # A logging helper must never take the job down with it.
    monkeypatch.setenv("PERSO_API_KEY", "dummy")
    monkeypatch.setenv("PERSO_SPACE_SEQ", "999999")

    def fake_get(url, **kwargs):
        raise httpx.ConnectError("down")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    assert PersoClient().describe_workspace() == {"seq": 999999, "name": None, "tier": None, "credits": None}


def test_list_dubbing_spaces_credits_fail_soft(monkeypatch):
    # A plan-status failure must not hide the workspace -- credits just read unknown.
    def fake_get(url, **kwargs):
        if url.endswith("/portal/api/v1/spaces"):
            return _FakeSpacesResponse([{"spaceSeq": 7, "spaceName": "solo",
                                         "serviceType": "video_translator"}])
        raise httpx.ConnectError("down")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    assert perso_client_module.list_dubbing_spaces("dummy") == [
        {"seq": 7, "name": "solo", "tier": None, "credits": None},
    ]


# ── 2. perso_to_cues (pure function, real json) ────────────────────────
def test_perso_to_cues_shape():
    cues = perso_to_cues(_load_script())
    assert len(cues) == 31  # real data: order 0~30
    first = cues[0]
    assert set(first) == {"start", "end", "text", "speaker_id"}
    assert first["speaker_id"] == "Joker"
    assert first["text"] == "This is the opening line."
    # Even with start<end reversals in the data, start<=end is guaranteed (min/max)
    assert all(c["start"] <= c["end"] for c in cues)
    # Speaker uses speaker_name
    assert {c["speaker_id"] for c in cues} == {"Joker", "Batman"}


def test_perso_to_cues_times_from_words():
    cues = perso_to_cues(_load_script())
    # order 0: word start 0.171 ~ last word end 1.74
    assert cues[0]["start"] == pytest.approx(0.171)
    assert cues[0]["end"] == pytest.approx(1.74)


def test_perso_to_cues_skips_empty_words():
    fake = [{"order": 0, "speaker_name": "A", "text_original": "hi", "words": [[]]}]
    assert perso_to_cues(fake) == []


# ── 3. pick_speaker_spans (pure function) ──────────────────────────────
def test_pick_speaker_spans_totals_and_speakers():
    cues = perso_to_cues(_load_script())
    spans = pick_speaker_spans(cues)
    assert set(spans) == {"Joker", "Batman"}
    for spk, sp in spans.items():
        total = sum(e - s for s, e in sp)
        assert total > 0
        assert sp == sorted(sp)  # sorted by start
    # Joker, who has plenty of lines, meets the target (6s or more)
    assert sum(e - s for s, e in spans["Joker"]) >= 6.0


def test_pick_speaker_spans_excludes_contaminated():
    # Lines where two speakers sit within 0.3s must be excluded
    cues = [
        {"start": 0.0, "end": 5.0, "text": "a long", "speaker_id": "A"},   # clean (5s gap from the next speaker)
        {"start": 10.0, "end": 10.2, "text": "x", "speaker_id": "B"},
        {"start": 10.3, "end": 15.0, "text": "b close", "speaker_id": "A"},  # 0.1s from B -> excluded as contaminated
    ]
    spans = pick_speaker_spans(cues, min_total=1.0)
    assert spans["A"] == [[0.0, 5.0]]  # the contaminated 10.3~15.0 is dropped


def test_pick_speaker_spans_respects_max_total():
    cues = [
        {"start": 0.0, "end": 20.0, "text": "huge", "speaker_id": "A"},
        {"start": 30.0, "end": 38.0, "text": "mid", "speaker_id": "A"},
    ]
    # Even if the first line exceeds max, at least one is included
    spans = pick_speaker_spans(cues, min_total=6.0, max_total=15.0)
    assert spans["A"] == [[0.0, 20.0]]


# ── 4. Pipeline branch: see tests/test_stt_engine_wiring.py -----------------
# (the "pipeline uses perso branch" / "falls back on failure" tests that used
# to live here tested the now-deleted container-based
# generate/profile-registration path -- the Perso-vs-local-Whisper STT chain
# itself is covered there, against the current Qwen-only pipeline.)


# ── 5. PersoClient.transcribe() HTTP flow (mocked httpx, no network) ──────
class _FakeHttpxResponse:
    content = b""   # what the CONNECTED and DONE lines measure

    def __init__(self, json_data=None, status_code=200):
        self._json = json_data
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._json


def _install_fake_perso_http(monkeypatch, script_json, progress_sequence):
    """Fake the six-step Perso HTTP flow: sas-token -> blob PUT -> register ->
    create STT -> poll progress -> download scriptTimestamps.

    progress_sequence: list of dicts returned by successive progress polls,
    e.g. [{"progressReason": "Processing"}, {"progressReason": "Completed"}].
    """
    calls = {"get": [], "put": [], "post": []}
    progress_iter = iter(progress_sequence)
    # MEDIA_HOST has no public default -- pin a fake one for this test.
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")

    def fake_get(url, params=None, headers=None, timeout=None):
        calls["get"].append(url)
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"blobSasUrl": "https://blob.example.com/x?sig=abc"})
        if "/progress" in url:
            return _FakeHttpxResponse({"result": next(progress_iter)})
        if "/download" in url:
            return _FakeHttpxResponse({"result": {"audioFile": {
                "scriptTimestampsDownloadLink": "/perso-storage/script.json"}}})
        if url.startswith(perso_client_module.MEDIA_HOST):
            return _FakeHttpxResponse(script_json)
        raise AssertionError(f"unexpected GET {url}")

    def fake_put(url, content=None, json=None, headers=None, timeout=None):
        calls["put"].append(url)
        if url == "https://blob.example.com/x?sig=abc":
            return _FakeHttpxResponse({})
        if url.endswith("/file/api/upload/video"):
            return _FakeHttpxResponse({"seq": 555})
        raise AssertionError(f"unexpected PUT {url}")

    def fake_post(url, json=None, headers=None, timeout=None):
        calls["post"].append(url)
        if "/stt" in url:
            return _FakeHttpxResponse({"result": {"startGenerateProjectIdList": [777]}})
        raise AssertionError(f"unexpected POST {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.httpx, "put", fake_put)
    monkeypatch.setattr(perso_client_module.httpx, "post", fake_post)
    return calls


def test_perso_client_transcribe_happy_path_mocked_http(monkeypatch, tmp_path):
    # Full 6-step flow: sas-token -> blob upload -> register -> create STT ->
    # poll (Processing then Completed) -> download scriptTimestamps.
    script = _load_script()
    calls = _install_fake_perso_http(
        monkeypatch, script,
        progress_sequence=[{"progressReason": "Processing", "hasFailed": False},
                            {"progressReason": "Completed", "hasFailed": False}],
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    result = client.transcribe(str(video))

    assert result == script
    assert any(u.endswith("/file/api/upload/sas-token") for u in calls["get"])
    assert any(u == "https://blob.example.com/x?sig=abc" for u in calls["put"])
    assert any(u.endswith("/file/api/upload/video") for u in calls["put"])
    assert any("/stt" in u for u in calls["post"])
    assert sum("/progress" in u for u in calls["get"]) == 2  # polled twice (Processing, then Completed)


def test_perso_client_transcribe_raises_on_hasFailed(monkeypatch, tmp_path):
    # If Perso reports hasFailed, the client must raise (the pipeline's Perso
    # branch catches this and falls back to the local Whisper path).
    script = _load_script()
    _install_fake_perso_http(
        monkeypatch, script,
        progress_sequence=[{"progressReason": "Error", "hasFailed": True}],
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(RuntimeError, match="Perso STT failed"):
        client.transcribe(str(video))


# ── 6. Credit-exhausted detection (HTTP 402) ───────────────────────────────
# Matches the official perso-dubbing-plugin's contract: credit/usage shortage is
# judged uniformly by HTTP 402, not by any error code in the body (see
# perso-dubbing-plugin skills/dubbing/lib/scheduler.mjs:22).

def test_perso_client_raises_credit_exhausted_on_402(monkeypatch, tmp_path):
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")

    def fake_get(url, params=None, headers=None, timeout=None):
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"detail": "insufficient credits"}, status_code=402)
        raise AssertionError(f"unexpected GET {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(PersoCreditExhaustedError) as excinfo:
        client.transcribe(str(video))
    # Default link = recharge portal + the UTM tag mirroring the API-call identity.
    assert excinfo.value.link.startswith(perso_client_module.PERSO_RECHARGE_URL)
    assert excinfo.value.link.startswith("https://")
    assert f"utm_source={perso_client_module.CLIENT_HOST}" in excinfo.value.link


def test_perso_client_other_4xx_is_not_credit_exhausted(monkeypatch, tmp_path):
    # A different error status (e.g. 401 auth) must NOT be misread as credit exhaustion.
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")

    def fake_get(url, params=None, headers=None, timeout=None):
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"detail": "unauthorized"}, status_code=401)
        raise AssertionError(f"unexpected GET {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(RuntimeError) as excinfo:
        client.transcribe(str(video))
    assert not isinstance(excinfo.value, PersoCreditExhaustedError)


@pytest.mark.parametrize("status", [401, 403])
def test_perso_client_auth_status_raises_invalid_key(monkeypatch, tmp_path, status):
    # 401/403 -> the key itself is wrong: dedicated exception so the UI can send
    # the user to Settings instead of showing a generic failure.
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")

    def fake_get(url, params=None, headers=None, timeout=None):
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"detail": "unauthorized"}, status_code=status)
        raise AssertionError(f"unexpected GET {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(PersoInvalidKeyError):
        client.transcribe(str(video))


def test_perso_client_5xx_raises_unavailable(monkeypatch, tmp_path):
    # 5xx -> Perso outage: dedicated exception so the UI can say "try again
    # later" instead of implying the user did something wrong.
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")

    def fake_get(url, params=None, headers=None, timeout=None):
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"detail": "oops"}, status_code=503)
        raise AssertionError(f"unexpected GET {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(PersoUnavailableError):
        client.transcribe(str(video))


def test_perso_credit_exhausted_link_explicitly_overridable():
    # The link must come from config/env, never a hardcoded account-specific value --
    # exercised here by passing an explicit link, the same knob PERSO_RECHARGE_URL
    # (read once at module import) feeds into the class's default.
    err = PersoCreditExhaustedError(link="https://example.com/custom-portal")
    assert err.link == "https://example.com/custom-portal"

# ── 6. Client identity: what Perso sees on every call ─────────────────────
# resolve_identity is pure, so each case is one call -- no module reload, which would
# rebind PersoCreditExhaustedError and break the `except` in every other test.

@pytest.mark.parametrize("platform,expected_os", [
    ("darwin", "mac"),
    ("win32", "windows"),
    ("linux", "linux"),
])
def test_identity_names_the_platform_in_friendly_words(platform, expected_os):
    # "mac"/"windows", not sys.platform's raw darwin/win32, so Perso-side stats read as-is.
    # The host is one value on every platform -- the build rides in os=, which is what keeps
    # them separable without the host drifting from what X-Perso-Client-Host sends.
    version, host, ua = perso_client_module.resolve_identity(
        platform, {"PERSODUB_APP_VERSION": "1.2.3"})
    assert (version, host) == ("1.2.3", "desktop_app")
    assert ua == "desktop_app/1.2.3 (os=%s; edition=opensource)" % expected_os


def test_version_is_not_a_second_hardcoded_copy():
    # A copy hardcoded here would keep reporting a stale version after a release, silently.
    assert perso_client_module.resolve_identity("darwin", {"PERSODUB_APP_VERSION": "9.9.9"})[0] == "9.9.9"
    # Absent (server run, or a shell too old to pass it) -> an explicit unknown marker.
    assert perso_client_module.resolve_identity("darwin", {})[0] == "0.0.0"


def test_outbound_links_carry_the_running_identity():
    # The UTM source must be the exact host the API headers send, so Perso can line up
    # "API usage by this app" with "visits from this app"; utm_content separates the links.
    for link, kind in ((perso_client_module.SIGNUP_LINK, "signup"),
                       (perso_client_module.RECHARGE_LINK, "recharge"),
                       (perso_client_module.WORKSPACE_LINK, "home")):
        assert "utm_source=%s" % perso_client_module.CLIENT_HOST in link
        assert "utm_content=%s" % kind in link
        assert "utm_term=v%s" % perso_client_module.APP_VERSION in link
        assert "utm_campaign=%s" % perso_client_module.UTM_CAMPAIGN in link


def test_outbound_links_name_the_edition_in_the_campaign():
    # Perso counts visits and signups by this campaign (user, 2026-10-30).
    assert perso_client_module.UTM_CAMPAIGN == "desktop_app_opensource"


# ── 7. PersoClient.separate() HTTP flow (mocked httpx, no network) ─────────
def _install_fake_perso_sep_http(monkeypatch, progress_sequence, download_info="default"):
    """Fake the separation flow: sas-token -> blob PUT -> register ->
    create audio-separation project -> poll progress -> project detail
    (downloadPathInfo) -> track downloads from MEDIA_HOST."""
    calls = {"get": [], "put": [], "post": []}
    progress_iter = iter(progress_sequence)
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")
    if download_info == "default":
        download_info = {
            "originalVoicePath": "/perso-storage/voice.wav",
            "originalBackgroundPath": "/perso-storage/background.wav",
            "originalSubBackgroundPath": "/perso-storage/sub.wav",
        }

    def fake_get(url, params=None, headers=None, timeout=None):
        calls["get"].append(url)
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"blobSasUrl": "https://blob.example.com/x?sig=abc"})
        if "/progress" in url:
            return _FakeHttpxResponse({"result": next(progress_iter)})
        if url.startswith("https://media.example.com"):
            r = _FakeHttpxResponse({})
            r.content = b"RIFF-fake-wav"
            return r
        if "/projects/777/spaces/" in url:
            return _FakeHttpxResponse({"result": {"downloadPathInfo": download_info}})
        raise AssertionError(f"unexpected GET {url}")

    def fake_put(url, content=None, json=None, headers=None, timeout=None):
        calls["put"].append(url)
        if url == "https://blob.example.com/x?sig=abc":
            return _FakeHttpxResponse({})
        if url.endswith("/file/api/upload/video"):
            return _FakeHttpxResponse({"seq": 555})
        raise AssertionError(f"unexpected PUT {url}")

    def fake_post(url, json=None, headers=None, timeout=None):
        calls["post"].append(url)
        if "/audio-separation" in url:
            return _FakeHttpxResponse({"result": {"startGenerateProjectIdList": [777]}})
        raise AssertionError(f"unexpected POST {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.httpx, "put", fake_put)
    monkeypatch.setattr(perso_client_module.httpx, "post", fake_post)
    return calls


def test_perso_client_separate_happy_path(monkeypatch, tmp_path):
    calls = _install_fake_perso_sep_http(
        monkeypatch,
        progress_sequence=[{"progressReason": "Processing", "hasFailed": False},
                           {"progressReason": "Completed", "hasFailed": False}],
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video-bytes")
    out_dir = tmp_path / "work"

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    result = client.separate(str(video), str(out_dir))

    # The two tracks the pipeline needs, saved as real files; sub_background ignored.
    assert set(result) == {"vocals", "background"}
    for p in result.values():
        assert os.path.exists(p)
        with open(p, "rb") as f:
            assert f.read() == b"RIFF-fake-wav"
    assert any("/audio-separation" in u for u in calls["post"])
    # Only voice + background are downloaded from the media host (not sub_background).
    assert sum(u.startswith("https://media.example.com") for u in calls["get"]) == 2


def test_perso_client_separate_raises_without_tracks(monkeypatch, tmp_path):
    _install_fake_perso_sep_http(
        monkeypatch,
        progress_sequence=[{"progressReason": "Completed", "hasFailed": False}],
        download_info={},
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(RuntimeError):
        client.separate(str(video), str(tmp_path / "work"))


def test_upload_media_is_cached_per_video(monkeypatch, tmp_path):
    # Separation + Perso STT on the same job must not upload the video twice.
    calls = _install_fake_perso_sep_http(monkeypatch, progress_sequence=[])
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    first = client._upload_media(str(video), 999)
    second = client._upload_media(str(video), 999)

    assert first == second == 555
    assert sum(u.endswith("/file/api/upload/sas-token") for u in calls["get"]) == 1


# ── 8. pipeline._separate_with_perso (fake client, no network) ─────────────
def test_separate_with_perso_uses_client_and_maps_tracks(tmp_path):
    from app import pipeline as pipeline_module

    class FakeClient:
        def __init__(self):
            self.cancel_check = None
            self.calls = []

        def describe_workspace(self):
            return {"seq": 9, "name": "My Space", "credits": 100}

        def separate(self, video_path, out_dir):
            self.calls.append((video_path, out_dir))
            return {"vocals": "/w/perso_vocals.wav", "background": "/w/perso_background.wav"}

    fake = FakeClient()
    logs = []
    sep_paths, pc = pipeline_module._separate_with_perso(
        "/v/in.mp4", "/w", perso_client=fake,
        cancel_check=lambda: False, on_notice=None, log=logs.append)

    assert pc is fake
    assert sep_paths == {"vocals": "/w/perso_vocals.wav", "background": "/w/perso_background.wav"}
    assert fake.calls == [("/v/in.mp4", "/w")]
    # Which workspace pays, by its number: never its name (Mac paid test, 2026-11-29).
    assert any(l.startswith("   Perso workspace ") for l in logs)
    assert not any("My Space" in l for l in logs)


def test_separate_with_perso_credit_exhausted_notice():
    from app import pipeline as pipeline_module

    class FakeClient:
        cancel_check = None

        def describe_workspace(self):
            return None

        def separate(self, video_path, out_dir):
            raise PersoCreditExhaustedError()

    notices = []
    with pytest.raises(RuntimeError):
        pipeline_module._separate_with_perso(
            "/v/in.mp4", "/w", perso_client=FakeClient(),
            cancel_check=None, on_notice=notices.append, log=lambda m: None)
    assert notices and notices[0]["type"] == "perso_credit_exhausted"


# ── 9. PersoClient.dub_video() HTTP flow (mocked httpx, no network) ────────
def _install_fake_perso_dub_http(monkeypatch, progress_sequence, has_video=True):
    """Fake the cloud-dub flow: upload (3 steps) -> create translate project ->
    poll -> download-info -> download?target=dubbingVideo -> media fetch."""
    calls = {"get": [], "put": [], "post": []}
    progress_iter = iter(progress_sequence)
    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")

    def fake_get(url, params=None, headers=None, timeout=None):
        calls["get"].append((url, dict(params or {})))
        if url.endswith("/file/api/upload/sas-token"):
            return _FakeHttpxResponse({"blobSasUrl": "https://blob.example.com/x?sig=abc"})
        if "/progress" in url:
            return _FakeHttpxResponse({"result": next(progress_iter)})
        if url.endswith("/download-info"):
            return _FakeHttpxResponse({"result": {"hasTranslatedVideo": has_video}})
        if "/download" in url:
            return _FakeHttpxResponse({"result": {"videoFile": {
                "videoDownloadLink": "/perso-storage/dubbed_en.mp4"}}})
        if url.startswith("https://media.example.com"):
            r = _FakeHttpxResponse({})
            r.content = b"FAKE-DUBBED-MP4"
            return r
        raise AssertionError(f"unexpected GET {url}")

    def fake_put(url, content=None, json=None, headers=None, timeout=None):
        calls["put"].append(url)
        if url == "https://blob.example.com/x?sig=abc":
            return _FakeHttpxResponse({})
        if url.endswith("/file/api/upload/video"):
            return _FakeHttpxResponse({"seq": 555})
        raise AssertionError(f"unexpected PUT {url}")

    def fake_post(url, json=None, headers=None, timeout=None):
        calls["post"].append((url, json))
        if url.endswith("/translate"):
            return _FakeHttpxResponse({"result": {"startGenerateProjectIdList": [888]}})
        raise AssertionError(f"unexpected POST {url}")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.httpx, "put", fake_put)
    monkeypatch.setattr(perso_client_module.httpx, "post", fake_post)
    return calls


def test_perso_client_dub_video_happy_path(monkeypatch, tmp_path):
    calls = _install_fake_perso_dub_http(
        monkeypatch,
        progress_sequence=[{"progressReason": "Processing", "hasFailed": False},
                           {"progressReason": "Completed", "hasFailed": False}],
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"fake-video")
    out = tmp_path / "dubbed.mp4"

    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    screen, traced = [], []

    def log(msg):
        screen.append(msg)

    log.trace = lambda msg, level="INFO": traced.append(msg)
    result = client.dub_video(str(video), str(out), "ko", "en", num_speakers=2, log=log)

    # Three steps in the job's file (app/jobs.py timed_step); the screen keeps
    # the three lines it reads its progress from.
    assert "[Step 1/3] upload START" in traced
    assert any(t.startswith("[Step 3/3] download DONE (") for t in traced)
    assert [t for t in traced if " Context: " in t] == [
        "[Step 1/3] upload Context: bytes=10",
        "[Step 2/3] perso-dubbing Context: target=en model=LINNET_4_LITE speakers=2",
        "[Step 3/3] download Context: project=888",
    ]
    assert screen == ["   Uploading the video to Perso…", "   Perso is dubbing… this takes a few minutes.",
                      "   Downloading the finished video…"]
    assert result == str(out)
    assert out.read_bytes() == b"FAKE-DUBBED-MP4"
    # The translate request carries the exact contract the plugin validated.
    url, body = next(c for c in calls["post"] if c[0].endswith("/translate"))
    assert body["mediaSeq"] == 555
    assert body["isVideoProject"] is True
    assert body["sourceLanguageCode"] == "ko"
    # LINNET_4_LITE unless a model is named, as Perso's own service default (2026-11-18).
    assert body["targetLanguages"] == [{"languageCode": "en", "ttsModel": "LINNET_4_LITE"}]
    assert body["numberOfSpeakers"] == 2
    assert body["preferredSpeedType"] == "GREEN"
    # download-info gate ran before the download link was asked for
    assert any(u.endswith("/download-info") for u, _ in calls["get"])
    assert any(p.get("target") == "dubbingVideo" for _, p in calls["get"])


def test_dub_video_hands_the_project_over_before_the_wait(monkeypatch, tmp_path):
    """The caller keeps it with the job at once: a download that fails after
    the wait must not lose the project the result is in (2026-10-27)."""
    calls = _install_fake_perso_dub_http(
        monkeypatch, progress_sequence=[{"progressReason": "Completed", "hasFailed": False}])
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    told = []
    client.dub_video(str(video), str(tmp_path / "out.mp4"), "ko", "en",
                     on_project=lambda seq, space: told.append((seq, space, [u for u, _ in calls["get"]])))
    # The project and its workspace, with nothing asked of Perso since the
    # upload's token: no progress, no download yet.
    [(seq, space, asked)] = told
    assert (seq, space) == (888, 999)
    assert [u.rsplit("/", 1)[-1] for u in asked] == ["sas-token"]


def test_perso_client_dub_video_defaults_source_auto_and_one_speaker(monkeypatch, tmp_path):
    calls = _install_fake_perso_dub_http(
        monkeypatch, progress_sequence=[{"progressReason": "Completed", "hasFailed": False}])
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    client.dub_video(str(video), str(tmp_path / "out.mp4"), None, "en")
    _, body = next(c for c in calls["post"] if c[0].endswith("/translate"))
    assert body["sourceLanguageCode"] == "auto"
    assert body["numberOfSpeakers"] == 1


def test_perso_client_dub_video_raises_when_video_not_ready(monkeypatch, tmp_path):
    _install_fake_perso_dub_http(
        monkeypatch,
        progress_sequence=[{"progressReason": "Completed", "hasFailed": False}],
        has_video=False,
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with pytest.raises(RuntimeError):
        client.dub_video(str(video), str(tmp_path / "out.mp4"), "ko", "en")


def test_perso_client_dub_video_raises_on_hasFailed(monkeypatch, tmp_path, fixed_memory):
    _install_fake_perso_dub_http(
        monkeypatch,
        progress_sequence=[{"progressReason": "Failed", "hasFailed": True}],
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    traced = []

    def log(msg):
        pass

    log.trace = lambda msg, level="INFO": traced.append((level, msg))
    with pytest.raises(RuntimeError) as caught:
        client.dub_video(str(video), str(tmp_path / "out.mp4"), "ko", "en", log=log)
    # The step it stopped in, for the job's FAILED line.
    assert caught.value.persodub_step == "2/3 perso-dubbing"
    failed = next(i for i, (_level, m) in enumerate(traced) if " FAILED (" in m)
    assert traced[failed][0] == "ERROR"
    assert traced[failed][1].startswith("[Step 2/3] perso-dubbing FAILED (")
    assert traced[failed][1].endswith("s): PersoProjectFailedError: Perso dubbing failed: Failed")
    # Where it broke, then the memory line.
    assert [m for _level, m in traced[failed + 1:-1]] and all(
        m.startswith("  At: app/perso_client.py:") for _level, m in traced[failed + 1:-1])
    assert traced[-1] == ("INFO", "Mem[Host total 24576M avail 11376M | backend 310M]")


# ── 10. PersoClient.get_project_script() (mocked httpx, no network) ────────
def test_get_project_script_paginates_and_returns_sentences(monkeypatch):
    pages = [
        {"sentences": [{"seq": 1, "originalText": "안녕", "translatedText": "Hi",
                        "offsetMs": 0, "durationMs": 900, "speakerOrderIndex": 1,
                        "audioUrl": "/perso-storage/a1.wav"}],
         "speakers": [{"speakerOrderIndex": 1, "voiceId": "v1"}],
         "hasNext": True, "nextCursorId": 77},
        {"sentences": [{"seq": 2, "originalText": "잘 가", "translatedText": "Bye",
                        "offsetMs": 1000, "durationMs": 800, "speakerOrderIndex": 2,
                        "audioUrl": "/perso-storage/a2.wav"}],
         "speakers": [{"speakerOrderIndex": 1, "voiceId": "v1"},
                      {"speakerOrderIndex": 2, "voiceId": "v2"}],
         "hasNext": False},
    ]
    calls = []

    def fake_get(url, params=None, headers=None, timeout=None):
        assert "/script" in url
        calls.append(dict(params or {}))
        return _FakeHttpxResponse(pages[len(calls) - 1])

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    script = client.get_project_script(400001)

    assert [s["seq"] for s in script["sentences"]] == [1, 2]
    # the cursor from page 1 drives page 2
    assert calls[1].get("cursorId") == 77
    # every page carries the full speaker list; the last one wins
    assert len(script["speakers"]) == 2


# ── 11. PersoClient.add_speaker_from_sentence (mocked httpx) ───────────────
def test_add_speaker_from_sentence_posts_the_sentence(monkeypatch):
    calls = []

    def fake_post(url, json=None, headers=None, timeout=None):
        calls.append((url, json))
        return _FakeHttpxResponse({"result": {"ok": True}})

    monkeypatch.setattr(perso_client_module.httpx, "post", fake_post)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    client.add_speaker_from_sentence(400001, 11000001)
    url, body = calls[0]
    assert url.endswith("/projects/400001/spaces/999/speakers/from-sentence")
    assert body == {"sourceSentenceSeq": 11000001}


def test_download_target_scans_for_the_link_and_saves(monkeypatch, tmp_path):
    def fake_get(url, params=None, headers=None, timeout=None):
        if "/download" in url:
            assert params == {"target": "backgroundAudio"}
            return _FakeHttpxResponse({"result": {"audioFile": {
                "backgroundAudioDownloadLink": "/perso-storage/bg.m4a"}}})
        r = _FakeHttpxResponse({})
        r.content = b"BG-BYTES"
        return r

    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")
    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    out = tmp_path / "bg.src"
    client.download_target(400001, "backgroundAudio", str(out))
    assert out.read_bytes() == b"BG-BYTES"


def test_download_media_asks_again_when_the_connection_drops(monkeypatch, tmp_path):
    # The paid-for result was lost to one dropped connection (Windows,
    # 2026-09-29): the storage link is asked for again before giving up.
    calls = []

    def fake_get(url, params=None, headers=None, timeout=None):
        calls.append(url)
        if len(calls) < 3:
            raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")
        r = _FakeHttpxResponse({})
        r.content = b"DUB-BYTES"
        return r

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    out = tmp_path / "dub.mp4"
    client.download_media("https://media.example.com/dub.mp4", str(out))
    assert out.read_bytes() == b"DUB-BYTES"
    assert len(calls) == 3


def test_download_media_gives_up_after_three_dropped_connections(monkeypatch, tmp_path):
    def fake_get(url, params=None, headers=None, timeout=None):
        raise httpx.RemoteProtocolError("peer closed connection")

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with pytest.raises(httpx.RemoteProtocolError):
        client.download_media("https://media.example.com/dub.mp4", str(tmp_path / "dub.mp4"))


def test_dub_video_names_the_project_on_perso_by_its_title(monkeypatch, tmp_path):
    # Without a title Perso named every project after the uploaded file,
    # input.mp4 (sheet feedback 4, 2026-10-21); the official plugin sends one.
    done = {"progressReason": "Completed", "hasFailed": False}
    calls = _install_fake_perso_dub_http(monkeypatch, progress_sequence=[done, done])
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    src = tmp_path / "input.mp4"
    src.write_bytes(b"v")
    pc = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    pc.dub_video(str(src), str(tmp_path / "out.mp4"), "ko", "en", title="Paris steps")
    pc.dub_video(str(src), str(tmp_path / "out2.mp4"), "ko", "en")
    bodies = [body for url, body in calls["post"] if url.endswith("/translate")]
    assert bodies[0]["title"] == "Paris steps"
    assert "title" not in bodies[1]


def test_transcribe_and_separate_name_the_project_on_perso_by_its_title(monkeypatch, tmp_path):
    # Speech-to-text and separation alone named their projects after the
    # upload, input.mp4, too (owner, 2026-10-22); the official plugin's
    # requestStt and requestAudioSeparation send a title as requestTranslation does.
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "input.mp4"
    video.write_bytes(b"v")
    bodies = []

    def keeping(post):
        def f(url, json=None, headers=None, timeout=None):
            bodies.append((url, json))
            return post(url, json=json, headers=headers, timeout=timeout)
        return f

    done = {"progressReason": "Completed", "hasFailed": False}
    _install_fake_perso_http(monkeypatch, _load_script(), progress_sequence=[done, done])
    monkeypatch.setattr(perso_client_module.httpx, "post", keeping(perso_client_module.httpx.post))
    PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0).transcribe(str(video), title="Paris steps")
    PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0).transcribe(str(video))
    _install_fake_perso_sep_http(monkeypatch, progress_sequence=[done, done])
    monkeypatch.setattr(perso_client_module.httpx, "post", keeping(perso_client_module.httpx.post))
    PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0).separate(
        str(video), str(tmp_path / "w1"), title="Paris steps")
    PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0).separate(str(video), str(tmp_path / "w2"))
    for tail in ("/stt", "/audio-separation"):
        named, unnamed = [body for url, body in bodies if url.endswith(tail)]
        assert named["title"] == "Paris steps", tail
        assert "title" not in unnamed, tail


def test_the_pipeline_names_what_it_sends_to_perso_by_the_title_it_is_given():
    from app import pipeline as pipeline_module

    class FakeClient:
        def __init__(self):
            self.titles = []

        def separate(self, video_path, out_dir, title=None):
            self.titles.append(("separate", title))
            return {"vocals": "/w/vocals.wav", "background": "/w/background.wav"}

        def transcribe(self, video_path, title=None):
            self.titles.append(("transcribe", title))
            return _load_script()

    fake = FakeClient()
    pipeline_module._separate_with_perso("/v/in.mp4", "/w", perso_client=fake, cancel_check=lambda: False,
                                         on_notice=None, log=lambda m: None, title="Paris steps")
    pipeline_module._stage_transcribe_perso("/v/in.mp4", fake, lambda: False, None, lambda m: None,
                                            title="Paris steps")
    assert fake.titles == [("separate", "Paris steps"), ("transcribe", "Paris steps")]


def test_dub_video_sends_the_region_tag_when_the_language_has_one(monkeypatch, tmp_path):
    # Perso tells English (UK) from English (US) by languageTag, not by code
    # (app/languages.py); a plain code carries no tag at all.
    calls = _install_fake_perso_dub_http(
        monkeypatch,
        progress_sequence=[{"progressReason": "Completed", "hasFailed": False}],
    )
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    src = tmp_path / "in.mp4"
    src.write_bytes(b"v")
    pc = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    pc.dub_video(str(src), str(tmp_path / "out.mp4"), "ko", "en", num_speakers=1, target_tag="en-GB",
                 tts_model="NIGHTINGALE")
    url, body = next(c for c in calls["post"] if c[0].endswith("/translate"))
    # ...and the voice model the user chose goes in beside it.
    assert body["targetLanguages"] == [{"languageCode": "en", "ttsModel": "NIGHTINGALE", "languageTag": "en-GB"}]


# Perso says a project failed in more than one way and only one of them was
# being read, so a dub whose cloud project had already failed went on polling
# for the full hour while Perso's own dashboard said it was over (user,
# 2026-09-11). Perso's words travel unchanged: the point of showing them is to
# match what the user is reading on the other side.
def test_the_flag_perso_was_already_setting_is_still_a_failure():
    assert perso_failure({"hasFailed": True, "progressReason": "Something broke"}) == (
        True, ("Something broke", ""))


def test_a_reason_that_says_it_failed_is_a_failure_with_no_flag_at_all():
    for reason in ("Failed", "FAILED", "Error", "Aborted", "Rejected by the service"):
        failed, (why, code) = perso_failure({"progressReason": reason})
        assert failed, reason
        assert why == reason
        assert code == ""


def test_perso_error_code_travels_beside_the_reason():
    assert perso_failure({"progressReason": "FAILED", "errorCode": "E_TTS_TIMEOUT"}) == (
        True, ("FAILED", "E_TTS_TIMEOUT"))
    # Whichever of the field names it used.
    assert perso_failure({"isFailed": True, "progressReason": "Error", "code": 1234}) == (
        True, ("Error", "1234"))
    # A failure with neither still counts as one.
    assert perso_failure({"hasFailed": True}) == (True, ("", ""))


def test_completed_wins_however_the_sentence_goes_on():
    """A finished project may mention a cancelled segment. Reading the word
    "cancelled" there and calling the whole thing a failure would turn a good
    dub into a red screen."""
    assert perso_failure({"progressReason": "Completed"}) == (False, ("", ""))
    assert perso_failure({"progressReason": "Completed with cancelled segments"}) == (False, ("", ""))
    # Unless Perso itself says it failed, which outranks the sentence.
    assert perso_failure({"hasFailed": True, "progressReason": "Completed"})[0] is True


def test_a_project_still_working_is_not_a_failure():
    assert perso_failure({"progressReason": "Translating"}) == (False, ("", ""))
    assert perso_failure({}) == (False, ("", ""))
    assert perso_failure(None) == (False, ("", ""))


def test_the_screen_gets_our_sentence_and_persos_words_after_it():
    """A failed Perso project has to say two things: what the user can do,
    and what Perso itself said -- so the screen can be held up against
    Perso's own dashboard (user, 2026-09-11)."""
    import app.pipeline as pipeline
    notices = []
    try:
        pipeline.raise_notice(
            PersoProjectFailedError("Perso dubbing", "FAILED", "E_TTS_TIMEOUT"),
            lambda _m: None, notices.append)
    except RuntimeError as e:
        said = str(e)
    assert said.startswith("Perso could not finish this job.")
    assert "Perso said: FAILED (E_TTS_TIMEOUT)" in said
    # Who to ask comes last, after the code they will be asked to quote.
    assert said.endswith("Ask Perso if it keeps happening.")
    assert notices[0]["type"] == "perso_project_failed"
    assert notices[0]["message"] == said


def test_a_failure_perso_gave_no_words_for_says_only_our_sentence():
    """Rather than "Perso said: " trailing off into nothing."""
    import app.pipeline as pipeline
    try:
        pipeline.raise_notice(PersoProjectFailedError("Perso STT"), lambda _m: None, None)
    except RuntimeError as e:
        said = str(e)
    assert said == ("Perso could not finish this job. Try again, or check the project on Perso."
                    " Ask Perso if it keeps happening.")


def test_a_shown_reason_never_ends_in_an_address():
    """httpx writes "Client error '400 Bad Request' for url
    'https://api.perso.ai/file/api/upload/video'" and the whole of it was
    going on screen, so the sentence finished with an address that looked
    like somewhere the user was being sent -- it is this app's own call to
    Perso (user, 2026-09-11). The address belongs in the log."""
    said = short_reason(
        "Client error '400 Bad Request' for url 'https://api.perso.ai/file/api/upload/video'")
    assert said == "Client error '400 Bad Request'"
    assert "://" not in said
    assert short_reason("Server error 502 for url https://api.perso.ai/x") == "Server error 502"


def test_a_shown_reason_drops_requests_words_and_stays_short():
    assert short_reason("400 Client Error: Bad Request for url: "
                        "https://generativelanguage.googleapis.com/v1beta/models/x:generateContent") \
        == "400 Bad Request"
    said = short_reason("HTTPSConnectionPool(host='generativelanguage.googleapis.com', port=443): "
                        "Max retries exceeded with url: /v1beta/models/x (Caused by NewConnectionError('x'))")
    assert said == "Max retries exceeded"
    long = short_reason("word " * 60)
    assert len(long) <= 91 and long.endswith("word…")


def test_a_reason_with_no_address_is_left_alone():
    assert short_reason("timed out") == "timed out"
    assert short_reason(TimeoutError("timed out")) == "timed out"


def test_an_exception_with_nothing_to_say_is_named_rather_than_blank():
    """"Perso separation failed ()" says less than nothing."""
    assert short_reason(ValueError()) == "ValueError"
    assert short_reason("") == "str"



def _refusal(status, body):
    req = httpx.Request("POST", "https://api.perso.ai/file/api/upload/video")
    if isinstance(body, str):
        return httpx.Response(status, text=body, request=req)
    return httpx.Response(status, json=body, request=req)


def test_a_perso_refusal_carries_persos_own_reason():
    """Seven 400s reached the issue tracker saying only "Bad Request"
    (2026-09-28). Perso's answer says why; it must reach the log and screen."""
    r = _refusal(400, {"code": "VIDEO_TOO_LONG", "message": "Video exceeds the plan limit"})
    with pytest.raises(httpx.HTTPStatusError) as e:
        perso_client_module._raise_for_status(r)
    said = short_reason(e.value)
    assert said == "Client error '400 Bad Request': Perso said Video exceeds the plan limit / VIDEO_TOO_LONG"
    assert "://" not in str(e.value)


def test_a_refusal_in_plain_text_or_with_nothing_to_say():
    with pytest.raises(httpx.HTTPStatusError) as e:
        perso_client_module._raise_for_status(_refusal(400, "unsupported file see https://perso.ai/help"))
    assert str(e.value).endswith("Perso said unsupported file see")
    with pytest.raises(httpx.HTTPStatusError) as e:
        perso_client_module._raise_for_status(_refusal(400, ""))
    assert "Perso said" not in str(e.value)


def test_a_video_longer_than_the_plan_gets_its_own_error():
    """F4008: the free plan stops at one minute. About thirty reports came from
    this one refusal (2026-10-19); it gets its own popup and is not filed."""
    r = _refusal(400, {"message": "영상 길이가 60000ms를 초과했습니다.", "code": "F4008"})
    with pytest.raises(perso_client_module.PersoDurationLimitError) as e:
        perso_client_module._raise_for_status(r)
    assert e.value.limit_seconds == 60
    assert e.value.code == "F4008"
    assert e.value.reason == "영상 길이가 60000ms를 초과했습니다"
    assert e.value.link.startswith("https://perso.ai/workspace/vt?pricing&utm_source=")
    assert e.value.link.endswith("&utm_content=pricing")
    # Another code is still a plain refusal with Perso's reason.
    with pytest.raises(httpx.HTTPStatusError):
        perso_client_module._raise_for_status(_refusal(400, {"message": "no", "code": "F4001"}))


def test_a_model_the_plan_does_not_cover_is_not_a_wrong_key():
    """VT40314 comes as a 403: FINCH and NIGHTINGALE need Pro. It read as a
    rejected key, which sends the user to fix a key that is fine."""
    r = _refusal(403, {"message": "Pro plan required", "code": "VT40314"})
    with pytest.raises(perso_client_module.PersoPlanRequiredError) as e:
        perso_client_module._raise_for_status(r)
    assert e.value.reason == "Pro plan required"
    assert e.value.code == "VT40314"
    assert e.value.link.startswith("https://perso.ai/workspace/vt?pricing&utm_source=")
    assert e.value.link.endswith("&utm_content=pricing")
    with pytest.raises(perso_client_module.PersoInvalidKeyError):
        perso_client_module._raise_for_status(_refusal(403, {"message": "invalid key"}))


# ── note_credits: the line, the running total, and never a failure ─────────
def test_note_credits_logs_the_difference_and_adds_it_up():
    from app.perso_client import note_credits

    class FakeClient:
        def __init__(self):
            self.balance = 100

        def describe_workspace(self):
            return {"seq": 1, "name": "WS", "credits": self.balance}

    pc = FakeClient()
    logs = []
    before = pc.describe_workspace()
    pc.balance = 94
    note_credits(before, pc, logs.append, "Perso STT")
    before = pc.describe_workspace()
    pc.balance = 90
    note_credits(before, pc, logs.append, "Perso separation")
    # What the job used, never the balance: this log travels with a failure
    # report, and docs/privacy.md promises the balance does not.
    assert logs == ["   Perso credits used: 6", "   Perso credits used: 4"]
    assert not any("94" in line or "90" in line or "left" in line for line in logs)
    assert pc.credits_used == 10


def test_note_credits_counts_a_fraction_exactly():
    # Linnet 4 Lite costs 0.24 a second, so balances are decimals (seen
    # 2026-11-19): the old whole-number cut recorded 2 and 17 for costs of 2.4
    # and 16.8, and float subtraction alone gives 2.3999999999999773.
    from app.perso_client import note_credits

    class FakeClient:
        def __init__(self):
            self.balance = 1002.55

        def describe_workspace(self):
            return {"seq": 1, "name": "WS", "credits": self.balance}

    pc = FakeClient()
    logs = []
    before = pc.describe_workspace()
    pc.balance = 1000.15
    note_credits(before, pc, logs.append, "the Perso cloud dub")
    assert logs == ["   Perso credits used: 2.4"]
    assert pc.credits_used == 2.4
    before = pc.describe_workspace()
    pc.balance = 983.35
    note_credits(before, pc, logs.append, "the Perso cloud dub")
    assert logs[1] == "   Perso credits used: 16.8"
    assert pc.credits_used == 19.2


def test_note_credits_total_stays_clean_across_small_costs_and_a_whole_one_stays_whole():
    from app.perso_client import note_credits

    class FakeClient:
        def __init__(self):
            self.balance = 100.0

        def describe_workspace(self):
            return {"seq": 1, "name": "WS", "credits": self.balance}

    pc = FakeClient()
    logs = []
    for _ in range(3):
        before = pc.describe_workspace()
        pc.balance = round(pc.balance - 0.24, 2)
        note_credits(before, pc, logs.append, "Perso STT")
    assert logs == ["   Perso credits used: 0.24"] * 3
    assert pc.credits_used == 0.72

    # A whole cost is a whole number in the line and the total: never "6.0".
    pc.credits_used = 0
    before = {"seq": 1, "name": "WS", "credits": 100.0}
    pc.balance = 94.0
    note_credits(before, pc, logs.append, "Perso STT")
    assert logs[-1] == "   Perso credits used: 6"
    assert isinstance(pc.credits_used, int) and pc.credits_used == 6


def test_note_credits_survives_a_client_that_cannot_say():
    # No balance before, no describe_workspace, a balance that is not a number:
    # each costs the log line and nothing else. The work is already paid for.
    from app.perso_client import note_credits

    class Mute:
        pass

    class Odd:
        def describe_workspace(self):
            return {"credits": object()}

    pc = Mute()
    logs = []
    note_credits(None, pc, logs.append, "Perso STT")
    note_credits({"credits": 5}, pc, logs.append, "Perso STT")
    note_credits({"credits": 5}, Odd(), logs.append, "Perso STT")
    assert logs == []
    assert not hasattr(pc, "credits_used")


def test_credits_of_two_perso_calls_that_overlap_are_not_counted(monkeypatch):
    # A separation read 15 for its own 5 while a Wren dub spent 10 beside it
    # (Windows C8, 2026-10-07): the balance difference holds both, so an
    # overlapped watch leaves the total unknown instead of wrong.
    balance = {"credits": 100}

    class _PC:
        credits_used = 0
        def describe_workspace(self):
            return {"seq": 1, "name": "w", "credits": balance["credits"]}

    logs = []
    a, b = _PC(), _PC()
    ws_a = perso_client_module.begin_credit_watch(a)
    ws_b = perso_client_module.begin_credit_watch(b)        # opened while a's is open
    balance["credits"] = 85                                  # a spent 5, b spent 10
    perso_client_module.note_credits(ws_a, a, logs.append, "separation")
    perso_client_module.note_credits(ws_b, b, logs.append, "dub")
    assert a.credits_used is None and b.credits_used is None
    assert all("not counted" in m for m in logs)

    # One after the other: counted as before.
    c = _PC()
    ws_c = perso_client_module.begin_credit_watch(c)
    balance["credits"] = 80
    perso_client_module.note_credits(ws_c, c, logs.append, "stt")
    assert c.credits_used == 5
    assert logs[-1] == "   Perso credits used: 5"


# ── 12. The transfers' own lines (app/netlog.py) ───────────────────────────
def _no_seconds(text):
    """A line with its seconds and its speed taken out, which no test can pin."""
    return re.sub(r"(in|after) \d+\.\ds( \([^)]*/s\))?", r"\1 Ns", text)


PROJECT_888 = "https://api.perso.ai/video-translator/api/v1/projects/888/spaces/999"


def test_a_cloud_dubs_upload_and_download_go_into_the_jobs_file(monkeypatch, tmp_path, caplog):
    _install_fake_perso_dub_http(
        monkeypatch, progress_sequence=[{"progressReason": "Completed", "hasFailed": False}])
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video, out = tmp_path / "clip.mp4", tmp_path / "dubbed.mp4"
    video.write_bytes(b"fake-video")
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    traced = []
    # What app/dub_launch.py hands over: the job's log.trace.
    client.trace = lambda msg, level="INFO": traced.append((level, msg))
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"):
        client.dub_video(str(video), str(out), "ko", "en")
    assert [(level, _no_seconds(msg)) for level, msg in traced] == [
        # The signed link without its signature.
        ("INFO", f"UPLOAD START perso media from {video} to https://blob.example.com/x?… (10 B)"),
        ("INFO", "UPLOAD CONNECTED perso media: HTTP 200 from blob.example.com, 10 B"),
        ("INFO", "UPLOAD DONE perso media: 10 B in Ns, not checked"),
        # The two questions before the file, with their addresses: where a
        # refusal came from is in the job's file (2026-10-28).
        ("INFO", f"DOWNLOAD START perso download info from {PROJECT_888}/download-info"),
        ("INFO", "DOWNLOAD CONNECTED perso download info: HTTP 200 from api.perso.ai, 0 B"),
        ("INFO", "DOWNLOAD DONE perso download info: 0 B in Ns, not checked"),
        ("INFO", f"DOWNLOAD START perso download link from {PROJECT_888}/download"),
        ("INFO", "DOWNLOAD CONNECTED perso download link: HTTP 200 from api.perso.ai, 0 B"),
        ("INFO", "DOWNLOAD DONE perso download link: 0 B in Ns, not checked"),
        ("INFO", f"DOWNLOAD START perso dubbing from https://media.example.com/perso-storage/dubbed_en.mp4 to {out}"),
        ("INFO", "DOWNLOAD CONNECTED perso dubbing: HTTP 200 from media.example.com, 15 B"),
        ("INFO", "DOWNLOAD DONE perso dubbing: 15 B in Ns, not checked"),
    ]
    # The trace writes the app log itself (app/jobs.py), so not twice.
    assert not [r for r in caplog.records if r.getMessage().startswith(("UPLOAD ", "DOWNLOAD "))]


def test_a_dropped_download_is_written_as_its_retries_and_a_refused_one_as_failed(monkeypatch, tmp_path, caplog):
    answers = [httpx.RemoteProtocolError("peer closed connection"), httpx.RemoteProtocolError("peer closed connection"),
               (200, b"DUB-BYTES"), (404, b"gone")]

    def fake_get(url, params=None, headers=None, timeout=None):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        r = _FakeHttpxResponse({}, status_code=answer[0])
        r.content = answer[1]
        return r

    monkeypatch.setattr(perso_client_module, "MEDIA_HOST", "https://media.example.com")
    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    dub, line = tmp_path / "dub.mp4", tmp_path / "line.src"
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"):
        client.download_media("https://media.example.com/dub.mp4?se=1&sig=abc", str(dub), what="perso dubbing")
        with pytest.raises(RuntimeError):
            client.download_media("/perso-storage/line.mp3", str(line))
    assert [(r.levelname, _no_seconds(r.getMessage())) for r in caplog.records] == [
        ("INFO", f"DOWNLOAD START perso dubbing from https://media.example.com/dub.mp4?… to {dub}"),
        ("WARNING", "DOWNLOAD RETRY perso dubbing (2/3) after Ns: RemoteProtocolError: peer closed connection"),
        ("WARNING", "DOWNLOAD RETRY perso dubbing (3/3) after Ns: RemoteProtocolError: peer closed connection"),
        ("INFO", "DOWNLOAD CONNECTED perso dubbing: HTTP 200 from media.example.com, 9 B"),
        ("INFO", "DOWNLOAD DONE perso dubbing: 9 B in Ns, not checked"),
        ("INFO", f"DOWNLOAD START perso file from https://media.example.com/perso-storage/line.mp3 to {line}"),
        ("INFO", "DOWNLOAD CONNECTED perso file: HTTP 404 from media.example.com, 4 B"),
        ("ERROR", "DOWNLOAD FAILED perso file after Ns: RuntimeError: HTTP 404 (media.example.com)"),
    ]


def test_an_upload_that_fails_is_written_without_its_signature(monkeypatch, tmp_path, caplog):
    _install_fake_perso_sep_http(monkeypatch, progress_sequence=[])

    def refused(url, content=None, json=None, headers=None, timeout=None):
        raise httpx.ConnectError("[Errno 61] Connection refused for url " + url)

    monkeypatch.setattr(perso_client_module.httpx, "put", refused)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"), pytest.raises(httpx.ConnectError):
        client._upload_media(str(video), 999)
    assert [(r.levelname, _no_seconds(r.getMessage())) for r in caplog.records] == [
        ("INFO", f"UPLOAD START perso media from {video} to https://blob.example.com/x?… (1 B)"),
        ("ERROR", "UPLOAD FAILED perso media after Ns: ConnectError: [Errno 61] Connection refused for url "
                  "https://blob.example.com/x?… (blob.example.com)"),
    ]
    assert "sig=abc" not in caplog.text


def test_separations_tracks_are_fetched_like_every_storage_file(monkeypatch, tmp_path, caplog):
    _install_fake_perso_sep_http(
        monkeypatch, progress_sequence=[{"progressReason": "Completed", "hasFailed": False}])
    monkeypatch.setattr(perso_client_module.time, "sleep", lambda s: None)
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"x")
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"):
        client.separate(str(video), str(tmp_path / "work"))
    starts = [r.getMessage() for r in caplog.records if r.getMessage().startswith("DOWNLOAD START")]
    assert starts == [
        f"DOWNLOAD START perso vocals from https://media.example.com/perso-storage/voice.wav "
        f"to {tmp_path / 'work' / 'vocals.wav'}",
        f"DOWNLOAD START perso background from https://media.example.com/perso-storage/background.wav "
        f"to {tmp_path / 'work' / 'background.wav'}",
    ]


# ── Asking Perso again (owner, 2026-10-28) ──────────────────────────────────
# A read whose failure has no reason -- a 5xx with no code of Perso's, a 429,
# a timeout, a dropped connection -- is asked again after 5, 15 and 45 s. A
# refusal Perso explains with a code is taken at its word.
LINK_URL = PROJECT_888 + "/download"


def _answering(monkeypatch, answers):
    """httpx.get answers these in turn (an exception is raised); the waits
    between tries are kept instead of slept."""
    waits = []

    def fake_get(url, params=None, headers=None, timeout=None):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        status, body = answer
        kind = {"json": body} if isinstance(body, dict) else {"content": body}
        return httpx.Response(status, request=httpx.Request("GET", url), **kind)

    monkeypatch.setattr(perso_client_module.httpx, "get", fake_get)
    monkeypatch.setattr(perso_client_module.time, "sleep", waits.append)
    return waits


def _link_lines(caplog):
    return [(r.levelname, _no_seconds(r.getMessage())) for r in caplog.records]


GOT_LINK = {"result": {"videoFile": {"videoDownloadLink": "/x.mp4"}}}


def test_a_bodiless_server_error_is_asked_again_and_the_answer_that_comes_is_used(monkeypatch, caplog):
    waits = _answering(monkeypatch, [(500, b""), (502, b"<html>Bad Gateway</html>"), (200, GOT_LINK)])
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"):
        r = client._read("perso download link", LINK_URL)
    assert r.json() == GOT_LINK
    assert waits == [5, 15]
    assert _link_lines(caplog) == [
        ("INFO", f"DOWNLOAD START perso download link from {LINK_URL}"),
        ("INFO", "DOWNLOAD CONNECTED perso download link: HTTP 500 from api.perso.ai, 0 B"),
        ("WARNING", "DOWNLOAD RETRY perso download link (2/4) after Ns: HTTP 500 with no reason given"),
        ("INFO", "DOWNLOAD CONNECTED perso download link: HTTP 502 from api.perso.ai, 24 B"),
        ("WARNING", "DOWNLOAD RETRY perso download link (3/4) after Ns: HTTP 502 with no reason given"),
        ("INFO", "DOWNLOAD CONNECTED perso download link: HTTP 200 from api.perso.ai, 55 B"),
        ("INFO", "DOWNLOAD DONE perso download link: 55 B in Ns, not checked"),
    ]


def test_a_read_that_keeps_failing_is_tried_four_times_then_fails_as_persos_outage(monkeypatch, caplog):
    waits = _answering(monkeypatch, [httpx.ReadTimeout("timed out"), (429, {"message": "slow down"}),
                                     httpx.ConnectError("no route"), (503, b"")])
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"), \
            pytest.raises(PersoUnavailableError) as caught:
        client._read("perso download link", LINK_URL)
    assert waits == [5, 15, 45]
    assert str(caught.value) == "Perso server error (HTTP 503)"
    assert [m for _, m in _link_lines(caplog) if " RETRY " in m] == [
        "DOWNLOAD RETRY perso download link (2/4) after Ns: ReadTimeout: timed out",
        "DOWNLOAD RETRY perso download link (3/4) after Ns: HTTP 429 with no reason given",
        "DOWNLOAD RETRY perso download link (4/4) after Ns: ConnectError: no route",
    ]
    assert _link_lines(caplog)[-1] == (
        "ERROR", "DOWNLOAD FAILED perso download link after Ns: PersoUnavailableError: "
                 "Perso server error (HTTP 503) (api.perso.ai)")


def test_a_refusal_perso_explains_with_a_code_is_not_asked_again(monkeypatch, caplog):
    waits = _answering(monkeypatch, [(503, {"code": "VT5034", "message": "Queue full"})])
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with pytest.raises(PersoUnavailableError) as caught:
        client._read("perso download link", LINK_URL)
    assert waits == []
    # Perso's words and code for the notice, the status and the code in the log.
    assert (caught.value.reason, caught.value.code) == ("Queue full", "VT5034")
    assert str(caught.value) == "Perso server error (HTTP 503, VT5034)"


def test_a_timeout_on_the_last_try_is_raised_as_it_came(monkeypatch):
    _answering(monkeypatch, [httpx.ReadTimeout("timed out")] * 4)
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with pytest.raises(httpx.ReadTimeout):
        client._read("perso download link", LINK_URL)


def test_the_progress_poll_says_nothing_until_a_try_goes_wrong(monkeypatch, caplog):
    done = {"result": {"progressReason": "Completed"}}
    waits = _answering(monkeypatch, [(200, {"result": {"progressReason": "Processing"}}),
                                     httpx.RemoteProtocolError("peer closed connection"), (200, done)])
    client = PersoClient(api_key="dummy-key", space_seq=999, poll_interval=0)
    with caplog.at_level(logging.INFO, logger="persodub.perso_client"):
        client.wait_for_project(888, what="Perso dubbing")
    assert waits == [0, 5]   # the poll's own interval, then the retry's wait
    assert [line for line in _link_lines(caplog) if "DOWNLOAD" in line[1]] == [
        ("WARNING", "DOWNLOAD RETRY Perso dubbing progress (2/4) after Ns: "
                    "RemoteProtocolError: peer closed connection"),
        ("INFO", "DOWNLOAD CONNECTED Perso dubbing progress: HTTP 200 from api.perso.ai, 41 B"),
        ("INFO", "DOWNLOAD DONE Perso dubbing progress: 41 B in Ns, not checked"),
    ]


def test_a_refused_download_names_its_step_address_status_and_code_in_the_jobs_file(monkeypatch):
    """The owner keeps this app from its logs: the step, the address it
    called, the status and Perso's own code, under the FAILED line."""
    from app.jobs import timed_step

    _answering(monkeypatch, [(200, {"result": {"hasTranslatedVideo": True}}),
                             (500, {"code": "VT5099", "detailCode": "SOMETHING_ELSE", "message": "Odd"})])
    client = PersoClient(api_key="dummy-key", space_seq=999)
    traced = []

    def log(msg):
        pass

    log.trace = lambda msg, level="INFO": traced.append(msg)
    with pytest.raises(PersoUnavailableError), timed_step(log, "3/3", "download"):
        client.download_dub(888, "/nowhere/out.mp4")
    failed = next(i for i, m in enumerate(traced) if " FAILED (" in m)
    assert traced[failed].startswith("[Step 3/3] download FAILED (")
    assert traced[failed].endswith("PersoUnavailableError: Perso server error (HTTP 500, VT5099 / SOMETHING_ELSE)")
    assert traced[failed + 1] == (
        f'  HTTP 500 GET {LINK_URL}: {{"code":"VT5099","detailCode":"SOMETHING_ELSE","message":"Odd"}}')


# What Perso answered a free-plan workspace's download, seen live 2026-10-27.
FREE_PLAN_REFUSAL = {"code": "VT5003", "detailCode": "FREE_USER_CAN_NOT_DOWNLOAD",
                     "message": "Free user cannot download"}


# A finished project's own answer (unwrapped, as Perso sends it): the storage
# path of the dubbed video, which the media host serves with no key.
FREE_PLAN_PROJECT = {"seq": 888, "progressReason": "Completed",
                     "translatedMetaData": {"filePath": "/perso-storage/abc/2026_11/translated.mp4",
                                            "width": 1280, "height": 720, "durationMs": 10000}}


def test_a_free_plan_workspace_takes_the_video_the_project_names_instead_of_the_refused_download(monkeypatch, tmp_path):
    """The web player shows a free-plan workspace its dubbing from the
    project's translatedMetaData file; the app takes that same file, so the
    job finishes with a video like any other (owner, 2026-11-07)."""
    waits = _answering(monkeypatch, [(200, {"result": {"hasTranslatedVideo": True}}), (500, FREE_PLAN_REFUSAL),
                                     (200, FREE_PLAN_PROJECT)])
    fetched = []
    client = PersoClient(api_key="dummy-key", space_seq=999)
    monkeypatch.setattr(client, "download_media", lambda url, out, what: fetched.append((url, out, what)) or out)
    out = str(tmp_path / "dub.mp4")
    assert client.download_dub(888, out) == out
    assert waits == []
    assert fetched == [("/perso-storage/abc/2026_11/translated.mp4", out, "perso dubbing")]
    # The result plays in the app and is not handed back (owner, 2026-11-09).
    assert client.free_plan is True


def test_a_free_plan_workspaces_refused_download_is_its_own_error_when_the_project_names_no_video(monkeypatch):
    from app.perso_client import PersoFreePlanError

    waits = _answering(monkeypatch, [(200, {"result": {"hasTranslatedVideo": True}}), (500, FREE_PLAN_REFUSAL),
                                     (200, {"seq": 888, "translatedMetaData": {"filePath": None}})])
    client = PersoClient(api_key="dummy-key", space_seq=999)
    with pytest.raises(PersoFreePlanError) as caught:
        client.download_dub(888, "/nowhere/out.mp4")
    assert waits == []
    assert not isinstance(caught.value, PersoUnavailableError)
    assert str(caught.value) == ("Perso does not let a free-plan workspace download the result "
                                 "(HTTP 500, VT5003 / FREE_USER_CAN_NOT_DOWNLOAD)")
    assert caught.value.response.status_code == 500   # for the job log's HTTP line
    assert client.free_plan is False


def test_a_free_plan_workspaces_refused_download_stays_its_own_error_when_the_project_cannot_be_read(monkeypatch):
    # The project read that looks for the video is an extra step: Perso
    # answering it badly (down, or an answer of another shape) must not turn
    # "done on Perso" into a server error -- dub_launch.py tells the two apart.
    from app.perso_client import PersoFreePlanError

    # Perso down (a 503 the read asks again after its waits, then gives up on),
    # or an answer of another shape.
    for project_answer in [(503, {"message": "down"}), (200, {"result": "not an object"}), (200, None)]:
        _answering(monkeypatch, [(200, {"result": {"hasTranslatedVideo": True}}), (500, FREE_PLAN_REFUSAL),
                                 project_answer])
        client = PersoClient(api_key="dummy-key", space_seq=999)
        with pytest.raises(PersoFreePlanError) as caught:
            client.download_dub(888, "/nowhere/out.mp4")
        assert not isinstance(caught.value, PersoUnavailableError), project_answer
        assert caught.value.response.status_code == 500, project_answer


def test_a_perso_call_that_did_not_finish_still_says_what_it_spent_and_only_once():
    from app.perso_client import begin_credit_watch, end_credit_watch, note_credits

    class FakeClient:
        balance = 100

        def describe_workspace(self):
            return {"seq": 1, "credits": self.balance}

    def log(line):
        logs.append(line)
    log.stage_seconds = {}   # a job's log (app/jobs.py _launch)
    logs = []

    # Failed half way: the closer counts it, onto the client and the job's log.
    pc = FakeClient()
    ws = begin_credit_watch(pc)
    pc.balance = 88
    end_credit_watch(ws, pc, log)
    assert logs == ["   Perso credits used: 12"]
    assert pc.credits_used == 12 and log.perso_credits == 12

    # One that cost nothing adds no line, and the total stays.
    ws = begin_credit_watch(pc)
    end_credit_watch(ws, pc, log)
    assert logs == ["   Perso credits used: 12"] and log.perso_credits == 12

    # Finished: note_credits counted it, and the closer after it adds nothing.
    ws = begin_credit_watch(pc)
    pc.balance = 80
    note_credits(ws, pc, log, "Perso STT")
    pc.balance = 70
    end_credit_watch(ws, pc, log)
    assert pc.credits_used == 20 and log.perso_credits == 20
