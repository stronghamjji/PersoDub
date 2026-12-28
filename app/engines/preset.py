"""The voices that come with a model (Voice maker, app/voice_maker.py):
Supertonic 3 and Qwen3-TTS CustomVoice.

Both live in the sidecar Qwen3-TTS does (desktop/vendor/sidecar/server.py) and
speak the same HTTP contract, told apart by the form field `engine`. So each
is QwenTTSEngine with these differences: there is no sample to copy (voice_id
names one of the model's own voices), and it is ready when its own files are
on disk. Not in the registry: a dubbing copies its speakers' voices, which
these do not do.
"""
from typing import Optional

import httpx

from app.engines.qwen_tts import QwenTTSEngine


class _Preset(QwenTTSEngine):
    supports_cloning = False
    ready = ""   # the sidecar's /health field that says its files are there

    def is_available(self) -> bool:
        try:
            r = httpx.get(self.base_url + "/health", timeout=5)
            return r.status_code == 200 and bool(r.json().get(self.ready))
        except Exception:
            return False


class SupertonicEngine(_Preset):
    id = "supertonic"
    display_name = "Supertonic 3"
    log_name = "Supertonic"
    form_fields = {"engine": "supertonic"}
    ready = "supertonic_ready"

    def device_label(self) -> Optional[str]:
        return "CPU"


class QwenCustomEngine(_Preset):
    id = "qwen3_custom"
    display_name = "Qwen3-TTS CustomVoice"
    log_name = "Qwen CustomVoice"
    form_fields = {"engine": "custom"}
    ready = "custom_ready"
