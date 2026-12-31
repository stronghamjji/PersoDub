"""The voice engines this app has, registered once per process in base.py's
registry: Qwen3-TTS, OmniVoice and MOSS-TTS-Nano, all on this computer.

Here, in the package, so importing any engine module registers it: a remade
line (app/qwen_pipeline.resynth_one_line) reads the registry, and must not
depend on an API module having been imported first.
"""
from app.engines import base
from app.engines.base import register_engine
from app.engines.moss_nano import MossNanoEngine
from app.engines.omnivoice import OmniVoiceEngine
from app.engines.qwen_tts import QwenTTSEngine

register_engine(QwenTTSEngine())
register_engine(OmniVoiceEngine())
register_engine(MossNanoEngine())

# The voice choice as the screen and kit.env name it (TTS_ENGINE, app/setup.py
# "voice") -> the registered engine behind it.
VOICE_ENGINE_IDS = {"qwen3": "qwen3_tts", "omnivoice": "omnivoice", "moss": "moss_nano"}
# The catalog model each voice choice needs on disk (app/models_catalog.json).
# The last two are Voice maker's (app/voice_maker.py), which no dubbing can choose (app/setup.py "voice").
VOICE_MODEL_IDS = {"qwen3": "qwen3-tts", "omnivoice": "omnivoice-model", "moss": "moss-nano",
                   "supertonic": "supertonic-3", "custom": "qwen3-tts-customvoice"}


def engine_for(voice):
    """The registered engine a voice choice names; Qwen3-TTS for an unknown or empty one."""
    return base.get_engine(VOICE_ENGINE_IDS.get((voice or "").lower(), "qwen3_tts"))
