"""MOSS-TTS-Nano adapter.

A small voice model (ONNX, on the CPU) that lives in the same sidecar as
Qwen3-TTS (desktop/vendor/sidecar/server.py) and speaks the same HTTP contract,
told apart by the form field engine="moss". So this engine is QwenTTSEngine
with the few differences below:

- It copies a voice from the sample's sound alone: the words said in the
  sample, and Qwen's clone mode, are not sent.
- It is ready when its own files are on disk, whether or not Qwen's are.
- It runs on the CPU by design, so the device line says so without Qwen's
  "no GPU acceleration" warning.
- The rest is the same on both: memory figure and restart, numbers written
  out, stray sounds trimmed, free retakes on this computer.
"""
from typing import Optional

import httpx

from app.engines.qwen_tts import QwenTTSEngine


class MossNanoEngine(QwenTTSEngine):
    id = "moss_nano"
    display_name = "MOSS-TTS-Nano (local voice clone)"
    log_name = "MOSS-Nano"
    form_fields = {"engine": "moss"}

    def is_available(self) -> bool:
        try:
            r = httpx.get(self.base_url + "/health", timeout=5)
            return r.status_code == 200 and bool(r.json().get("moss_ready"))
        except Exception:
            return False

    def device_label(self) -> Optional[str]:
        return "CPU"

    def clone(self, ref_audio_path: str, ref_text: str = None, mode: str = None) -> str:
        return super().clone(ref_audio_path, None, mode="timbre")
