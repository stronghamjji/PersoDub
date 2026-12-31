"""MOSS-TTS-Nano, the second voice engine: a choice of the dub, carried from
the job to the engine, with its own model in the catalog (two repositories)."""
import json

import httpx
import pytest

from app import models as model_store
from app.api import _launch as launch_api
from app.engines import engine_for
from app.engines.base import SynthesisRequest
from app.engines.moss_nano import MossNanoEngine
from app.engines.qwen_tts import QwenTTSEngine


def test_a_voice_choice_names_its_engine_and_none_is_qwen():
    assert engine_for("moss").id == "moss_nano"
    assert [engine_for(v).id for v in ("qwen3", None, "", "nope")] == ["qwen3_tts"] * 4


def test_moss_tells_the_sidecar_which_model_and_qwen_says_nothing():
    req = SynthesisRequest(text="안녕", voice_id="v")
    assert MossNanoEngine()._build_form(req)["engine"] == "moss"
    assert "engine" not in QwenTTSEngine()._build_form(req)


def test_moss_copies_a_voice_from_the_sound_alone(monkeypatch, tmp_path):
    ref = tmp_path / "ref.wav"
    ref.write_bytes(b"RIFF")
    sent = {}

    def post(url, data=None, files=None, timeout=None):
        sent.update(url=url, data=data)
        return httpx.Response(200, json={"voice_id": "moss-1"}, request=httpx.Request("POST", url))
    monkeypatch.setattr(httpx, "post", post)
    # No words of the sample: Qwen's default mode refuses that, MOSS does not need them.
    assert MossNanoEngine(base_url="http://x").clone(str(ref), "") == "moss-1"
    assert sent == {"url": "http://x/clone", "data": {"mode": "timbre", "engine": "moss"}}


def test_moss_is_ready_by_its_own_files_not_qwens(monkeypatch):
    health = {"model_loaded": False, "moss_ready": True}
    monkeypatch.setattr(httpx, "get", lambda url, timeout=None: httpx.Response(
        200, json=health, request=httpx.Request("GET", url)))
    assert MossNanoEngine(base_url="http://x").is_available()
    assert not QwenTTSEngine(base_url="http://x").is_available()


def test_a_dub_asks_for_the_model_of_the_voice_it_chose(monkeypatch, tmp_path):
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))

    def wanted(**kw):
        return [m["id"] for m in launch_api.missing_models(False, None, **kw)]
    assert wanted(voice="moss") == ["moss-nano"]
    assert wanted(voice="qwen3") == wanted() == wanted(voice=None) == ["qwen3-tts"]


def test_a_remade_line_is_made_by_the_engine_the_dub_chose(monkeypatch, tmp_path):
    from app import qwen_pipeline
    asked = []

    class Stop(Exception):
        pass

    def get_engine(name):
        asked.append(name)
        raise Stop
    monkeypatch.setattr("app.engines.base.get_engine", get_engine)
    (tmp_path / "qwen_ref_SPK0.wav").write_bytes(b"RIFF")
    (tmp_path / "speaker_refs.json").write_text("{}", encoding="utf-8")
    for tts in ("moss", "qwen3", None):
        (tmp_path / "job.json").write_text(json.dumps({"tts": tts}), encoding="utf-8")
        with pytest.raises(Stop):
            qwen_pipeline.resynth_one_line(str(tmp_path), {"i": 0, "speaker": "SPK0"}, "hi", "English")
    assert asked == ["moss_nano", "qwen3_tts", "qwen3_tts"]


def _moss_entry():
    return model_store.find("moss-nano")


def test_the_two_repositories_of_moss_each_go_to_a_folder_of_their_own(monkeypatch, tmp_path):
    calls = []

    def fake_download(entry, kit, progress, cancelled, what, began, whole=None):
        calls.append((entry["source"]["repo"], entry["dir"], whole))
    monkeypatch.setattr(model_store, "_hf_download", fake_download)
    model_store._pull_hf(_moss_entry(), str(tmp_path), lambda p: None, lambda: False)
    whole = str(tmp_path / "models" / "moss-nano")
    assert calls == [
        ("OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX", "models/moss-nano/MOSS-TTS-Nano-100M-ONNX", whole),
        ("OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX", "models/moss-nano/MOSS-Audio-Tokenizer-Nano-ONNX", whole),
    ]


def test_moss_is_ready_only_when_both_repositories_are_whole(tmp_path):
    entry = _moss_entry()
    base = tmp_path / "models" / "moss-nano"
    assert model_store.model_state(entry, str(tmp_path)) == "not_downloaded"
    for m in entry["markers"]:
        (base / m).parent.mkdir(parents=True, exist_ok=True)
        (base / m).write_bytes(b"x")
    assert model_store.model_state(entry, str(tmp_path)) == "ready"
    # A piece of the second repository still on its way: not whole yet.
    pieces = base / "MOSS-Audio-Tokenizer-Nano-ONNX" / ".cache" / "huggingface" / "download"
    pieces.mkdir(parents=True)
    (pieces / "abc.incomplete").write_bytes(b"x")
    assert model_store.model_state(entry, str(tmp_path)) == "paused"
