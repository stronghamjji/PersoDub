"""app/runtime.py: the backend's read side of runtime.json, the file the
desktop shell writes when a pack process (Ollama runtime, TTS sidecar)
starts. See desktop/src/runtimeFile.js for the write side.
"""
import json

from app import config, runtime


def test_reads_the_url_the_shell_wrote(tmp_path, monkeypatch):
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    (tmp_path / "runtime.json").write_text(
        json.dumps({"version": 1, "ollama_url": "http://127.0.0.1:5555"}))
    assert runtime.url("ollama") == "http://127.0.0.1:5555"


def test_inside_a_kit_a_pack_without_an_address_is_absent_whatever_the_env_says(tmp_path, monkeypatch):
    # kit.env (which the shell passes into this process) carries a fixed
    # QWEN_TTS_URL line on kits from before packs existed; it must not make a
    # voice engine that is not running look present.
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    (tmp_path / "runtime.json").write_text(json.dumps({"version": 1}))
    monkeypatch.setenv("OLLAMA_URL", "http://127.0.0.1:9999")
    monkeypatch.setenv("QWEN_TTS_URL", "http://127.0.0.1:3901")
    assert runtime.url("ollama") == ""
    assert runtime.url("tts") == ""


def test_without_a_kit_the_config_constants_apply(monkeypatch):
    # A dev run of the backend alone: the stock ports, or the env override.
    monkeypatch.delenv("PERSODUB_KIT_DIR", raising=False)
    monkeypatch.setattr(config, "QWEN_TTS_URL", "http://127.0.0.1:3901")
    monkeypatch.setattr(config, "OLLAMA_URL", "http://127.0.0.1:11434")
    assert runtime.url("tts") == "http://127.0.0.1:3901"
    assert runtime.url("ollama") == "http://127.0.0.1:11434"


def test_tolerates_a_missing_runtime_file(tmp_path, monkeypatch):
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    assert runtime.url("ollama") == ""


def test_tolerates_a_malformed_runtime_file(tmp_path, monkeypatch):
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    (tmp_path / "runtime.json").write_text("{not json")
    assert runtime.url("ollama") == ""


def test_unknown_pack_name_is_empty(tmp_path, monkeypatch):
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    assert runtime.url("something_else") == ""


def test_reads_the_state_the_shell_wrote_and_nothing_else(tmp_path, monkeypatch):
    # "starting" / "failed" next to the address (desktop/src/orchestrator.js
    # PACK_STATE_KEY); any other value, or none, is "".
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    (tmp_path / "runtime.json").write_text(
        json.dumps({"version": 1, "tts_state": "failed", "ollama_state": "weird"}))
    assert runtime.state("tts") == "failed"
    assert runtime.state("ollama") == ""
    (tmp_path / "runtime.json").write_text("{not json")
    assert runtime.state("tts") == ""
    monkeypatch.delenv("PERSODUB_KIT_DIR")
    assert runtime.state("tts") == ""


def test_reads_why_a_pack_failed_and_nothing_else(tmp_path, monkeypatch):
    # "memory" beside "failed" when the engine's last lines said it ran out
    # (desktop/src/orchestrator.js PACK_FAILURE_KEY); anything else is "".
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    (tmp_path / "runtime.json").write_text(
        json.dumps({"version": 1, "tts_failure": "memory", "ollama_failure": ""}))
    assert runtime.failure("tts") == "memory"
    assert runtime.failure("ollama") == ""
    (tmp_path / "runtime.json").write_text("{not json")
    assert runtime.failure("tts") == ""
    monkeypatch.delenv("PERSODUB_KIT_DIR")
    assert runtime.failure("tts") == ""


def test_work_waits_while_an_updates_packages_go_in(tmp_path, monkeypatch):
    # desktop/src/bootFlow.js: an update's pack steps run behind the open page.
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    file = tmp_path / "runtime.json"
    file.write_text(json.dumps({"version": 1, "parts_state": "updating"}))
    said, naps = [], []

    def nap(_seconds):
        naps.append(1)
        if len(naps) == 3:
            file.write_text(json.dumps({"version": 1}))   # the shell: pip is done

    monkeypatch.setattr(runtime.time, "sleep", nap)
    runtime.wait_for_parts(said.append)
    assert len(naps) == 3 and len(said) == 1
    # Nothing going in: no wait and no line.
    runtime.wait_for_parts(said.append)
    assert len(naps) == 3 and len(said) == 1


def test_a_stale_word_never_holds_work_for_good(tmp_path, monkeypatch):
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    (tmp_path / "runtime.json").write_text(json.dumps({"parts_state": "updating"}))
    monkeypatch.setattr(runtime.time, "sleep", lambda _s: None)
    runtime.wait_for_parts(limit_s=0)
