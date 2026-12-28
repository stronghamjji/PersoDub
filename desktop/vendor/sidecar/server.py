"""Qwen3-TTS local HTTP sidecar.

Runs INSIDE the qwen venv (torch 2.8.0, Python 3.11). Loads the 1.7B Base
model once at startup and exposes a tiny HTTP surface the persodub app calls
over httpx (see app/engines/qwen_tts.py for the client side).

Endpoints:
  GET  /health   -> {"status":"ok"|"loading","model_loaded":bool,"device":str|None,
                    "rss_mb":int|None}
  POST /restart  -> {"restarting":true}; the process then exits with
                    RESTART_EXIT_CODE once the line in flight is done, and the
                    desktop shell starts it again (desktop/src/orchestrator.js)
  POST /clone    -> form(ref_audio file, ref_text, mode) -> {"voice_id": str}
  POST /generate -> form(text, language, voice_id | ref_audio(+ref_text), mode,
                    seed, temperature, top_p, repetition_penalty)
                    -> 24 kHz wav bytes + headers x-audio-duration, x-seed

A second voice model lives in the same process: MOSS-TTS-Nano (ONNX, CPU; its
runtime is vendored in ./moss_nano, Apache-2.0). /clone and /generate take
engine="moss" for it; it clones from the sample's sound alone, loads at its
first line, and answers 48 kHz mono. /health says "moss_ready" when its files
are on disk.

Two more speak in a voice of their own instead of a copied one (Voice maker,
app/voice_maker.py): Supertonic 3 (ONNX, CPU; its runtime is vendored in
./supertonic, MIT) as engine="supertonic", and Qwen3-TTS CustomVoice as
engine="custom". voice_id names the voice (F1..M5, or a Qwen speaker), and
/health says "supertonic_ready" and "custom_ready".

mode ("timbre" | "icl", default QWEN_VOICE_MODE env, else "timbre"):
  - "timbre": speaker-embedding-only clone (qwen_tts x_vector_only_mode=True).
    ref_text is optional and ignored -- no transcript of the reference audio
    is needed.
  - "icl": in-context-learning clone (x_vector_only_mode=False). ref_text is
    REQUIRED (empty string raises a 400), matching the original contract.
"""
import hashlib
import io
import math
import os
import sys
import tempfile
import threading
import traceback

import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

app = FastAPI(title="qwen3-tts-sidecar")


def _full_speed():
    """Windows runs a process whose app is minimised and out of focus at reduced speed (EcoQoS), and a
    voice then takes two to three times as long (an installed app, 2026-12-08: Qwen 2.1x, MOSS 3x; its own
    pace again with this). Set here, on this process: on the launcher above it, it changed nothing."""
    if sys.platform != "win32":
        return
    import ctypes

    class Throttling(ctypes.Structure):   # PROCESS_POWER_THROTTLING_STATE
        _fields_ = [("Version", ctypes.c_ulong), ("ControlMask", ctypes.c_ulong), ("StateMask", ctypes.c_ulong)]
    state = Throttling(1, 0x1, 0)   # execution speed is ours to say (control 0x1), and it is not throttled (state 0)
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.GetCurrentProcess.restype = ctypes.c_void_p
    k32.SetProcessInformation.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong]
    ok = k32.SetProcessInformation(k32.GetCurrentProcess(), 4, ctypes.byref(state), ctypes.sizeof(state))   # 4: ProcessPowerThrottling
    print("QWEN_TTS power throttling off: %s" % ("ok" if ok else "refused, error %d" % ctypes.get_last_error()), flush=True)


_full_speed()

# Same DNS-rebinding defense as the main backend (app/main.py): a hostile page
# whose domain re-resolves to 127.0.0.1 arrives with its own domain in Host
# and is turned away. This server binds 127.0.0.1 only; this is depth, not the
# primary barrier.
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

# voice_id -> voice_clone_prompt, built once per speaker and reused per line.
_PROMPTS = {}

DEFAULT_TEMPERATURE = 0.9
DEFAULT_TOP_P = 1.0
DEFAULT_REP_PENALTY = 1.05

# Default voice-clone mode when the request omits `mode`. "timbre" clones from
# reference audio alone (no transcript needed) -- see module docstring.
QWEN_VOICE_MODE = os.environ.get("QWEN_VOICE_MODE", "timbre")

# QWEN_TTS_MODEL must be provided by the environment (kit.env sets it); the
# vendored copy ships no default path.
MODEL_PATH = os.environ.get("QWEN_TTS_MODEL", "")


def _resolve_mode(mode):
    """Normalize a request's `mode` form field, falling back to QWEN_VOICE_MODE."""
    m = (mode or QWEN_VOICE_MODE or "timbre").strip().lower()
    if m not in ("timbre", "icl"):
        raise HTTPException(400, "mode must be 'timbre' or 'icl'")
    return m


# Guards the late load below: without it two concurrent /generate requests
# arriving right after the download finishes would both build a QwenSynth.
_LOAD_LOCK = threading.Lock()
# One model, one piece of work at a time -- and the work runs off the event
# loop (run_in_threadpool), so /health still answers while a line is being
# made. It used to run on the loop itself: a line the app had stopped waiting
# for kept the loop busy, the app's "are you there?" probe got no answer, and
# a live engine was taken for a dead one (review 2026-09-23).
_WORK_LOCK = threading.Lock()


def _locked(fn, *args, **kwargs):
    with _WORK_LOCK:
        return fn(*args, **kwargs)


def _weights_path():
    return os.path.join(MODEL_PATH, "model.safetensors")


def _synth():
    s = getattr(app.state, "synth", None)
    if s is None:
        # The model is optional at startup now (downloaded through the in-app
        # catalog): if the weights have appeared since, load them here -- no
        # restart needed after a download. Only a still-missing file is a 503.
        if not os.path.exists(_weights_path()):
            raise HTTPException(503, "model not loaded")
        with _LOAD_LOCK:
            if getattr(app.state, "synth", None) is None:
                _unload("custom")
                app.state.synth = QwenSynth(device=app.state.device)
        s = app.state.synth
    return s


# MOSS-TTS-Nano's two folders (the voice model and its audio codec), beside
# Qwen's in the kit's models folder.
MOSS_DIR = os.path.join(os.path.dirname(MODEL_PATH.rstrip("/\\")), "moss-nano")
MOSS_MANIFEST = os.path.join(MOSS_DIR, "MOSS-TTS-Nano-100M-ONNX", "browser_poc_manifest.json")
MOSS_CODEC = os.path.join(MOSS_DIR, "MOSS-Audio-Tokenizer-Nano-ONNX", "codec_browser_onnx_meta.json")
# The model's own limit for one stretch of speech (its manifest's max_new_frames).
MOSS_MAX_FRAMES = 375
# voice_id -> the sample's wav, kept for the life of the process: MOSS reads
# the voice from the sound at every line.
_MOSS_VOICES = {}


def _moss_ready():
    return bool(MODEL_PATH) and os.path.exists(MOSS_MANIFEST) and os.path.exists(MOSS_CODEC)


def _moss():
    """MOSS-TTS-Nano, loaded at its first line. Always called under _WORK_LOCK."""
    rt = getattr(app.state, "moss", None)
    if rt is None:
        if not _moss_ready():
            raise HTTPException(503, "model not loaded")
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "moss_nano")
        if here not in sys.path:
            sys.path.insert(0, here)
        from onnx_tts_runtime import OnnxTtsRuntime

        class Runtime(OnnxTtsRuntime):
            def _session(self, path_value):
                # onnxruntime's threads spin while they wait: ten times the CPU
                # for the same line on Windows (measured 2026-11-18).
                import onnxruntime as ort
                options = ort.SessionOptions()
                options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                options.intra_op_num_threads = self.thread_count
                options.inter_op_num_threads = 1
                options.add_session_config_entry("session.intra_op.allow_spinning", "0")
                return ort.InferenceSession(str(path_value), sess_options=options, providers=self.ort_providers)

        rt = app.state.moss = Runtime(model_dir=MOSS_DIR, thread_count=4, execution_provider="cpu",
                                      output_dir=tempfile.mkdtemp(prefix="moss-"))
    return rt


def _moss_voice(data):
    """Keep one speaker's sample; the id is the sound itself."""
    voice_id = "moss-" + hashlib.sha1(data).hexdigest()[:16]
    if voice_id not in _MOSS_VOICES:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            f.write(data)
        _MOSS_VOICES[voice_id] = f.name
    return voice_id


def _moss_line(text, ref_wav, seed, max_seconds):
    """One line as (mono wav, sample rate, cut). cut: a stretch ran to the cap
    instead of ending by itself, which the app reports rather than keeps."""
    rt = _moss()
    cap = min(tokens_for_seconds(max_seconds) or MOSS_MAX_FRAMES, MOSS_MAX_FRAMES)
    out = rt.synthesize(text=text, prompt_audio_path=ref_wav,
                        output_audio_path=os.path.join(str(rt.output_dir), "line.wav"),
                        max_new_frames=cap, seed=seed,
                        # Numbers are written out by the app (app/text/numbers.py);
                        # the model's own normalizer needs pynini, which has no
                        # Windows wheel.
                        enable_wetext=False)
    wav = np.asarray(out["waveform"], dtype=np.float32)
    if wav.ndim == 2:
        wav = wav.mean(axis=1)   # two channels of the same voice; the app reads one
    cut = any(len(c["generated_frames"]) >= cap for c in out["chunk_results"])
    return wav, int(out["sample_rate"]), cut


# The voices that come with a model (Voice maker), beside Qwen's folder.
SUPERTONIC_DIR = os.path.join(os.path.dirname(MODEL_PATH.rstrip("/\\")), "supertonic-3")
CUSTOM_DIR = os.path.join(os.path.dirname(MODEL_PATH.rstrip("/\\")), "qwen3-tts-customvoice")


def _supertonic_ready():
    return bool(MODEL_PATH) and os.path.exists(os.path.join(SUPERTONIC_DIR, "onnx", "vector_estimator.onnx"))


def _custom_ready():
    return bool(MODEL_PATH) and os.path.exists(os.path.join(CUSTOM_DIR, "model.safetensors"))


def _supertonic_line(text, voice, lang):
    """One line in one of Supertonic 3's own voices, as (mono wav, sample rate).
    Loaded at its first line. Always called under _WORK_LOCK."""
    tts = getattr(app.state, "supertonic", None)
    if tts is None:
        if not _supertonic_ready():
            raise HTTPException(503, "model not loaded")
        import onnxruntime as ort
        from supertonic import TTS
        plain = ort.SessionOptions

        def quiet():
            # The same threads that spin while they wait (_moss); the vendored loader takes no option for it.
            options = plain()
            options.add_session_config_entry("session.intra_op.allow_spinning", "0")
            return options
        ort.SessionOptions = quiet
        try:
            tts = app.state.supertonic = TTS(model="supertonic-3", model_dir=SUPERTONIC_DIR, auto_download=False,
                                             intra_op_num_threads=4, inter_op_num_threads=1)
        finally:
            ort.SessionOptions = plain
    wav, _seconds = tts.synthesize(text, tts.get_voice_style(voice), lang=lang)
    return np.asarray(wav, dtype=np.float32).squeeze(), int(tts.sample_rate)


def _unload(name):
    """Take one of Qwen's two models out of memory: each is some 4 GB of the
    graphics card's, so only the one being used stays."""
    if getattr(app.state, name, None) is not None:
        setattr(app.state, name, None)
        import gc
        gc.collect()
        torch = sys.modules.get("torch")
        if torch is not None and torch.cuda.is_available():
            torch.cuda.empty_cache()


def _custom():
    """Qwen3-TTS CustomVoice, loaded at its first line in the first model's
    place (_synth loads that one again when a dubbing asks). Always called
    under _WORK_LOCK."""
    s = getattr(app.state, "custom", None)
    if s is None:
        if not _custom_ready():
            raise HTTPException(503, "model not loaded")
        _unload("synth")
        s = app.state.custom = QwenSynth(model_path=CUSTOM_DIR, device=app.state.device)
    return s


def _to_wav_bytes(wav, sr):
    buf = io.BytesIO()
    sf.write(buf, wav, sr, format="WAV")
    return buf.getvalue()


@app.get("/health")
def health():
    # device is what the app shows the user in the dub log: on Windows, where
    # only NVIDIA is accelerated, "it ran on CPU" is the answer to almost every
    # "why is this slow". Reported even when the model was not loaded, since
    # the choice is made from the environment, not from the load.
    # "loading" while the startup load runs (_start_loading): the desktop app
    # keeps waiting on that answer, and gives up only on silence.
    return {"status": "loading" if getattr(app.state, "loading", False) else "ok",
            # Either of Qwen's two: the one not in memory loads at its next line (_synth, _custom).
            "model_loaded": getattr(app.state, "synth", None) is not None or getattr(app.state, "custom", None) is not None,
            "device": getattr(app.state, "device", None),
            "moss_ready": _moss_ready(),
            "supertonic_ready": _supertonic_ready(),
            "custom_ready": _custom_ready(),
            "rss_mb": _rss_mb()}


def _rss_mb():
    """The memory this process holds as the system counts it, for the app's
    restart rule (app/qwen_pipeline ENGINE_RESTART_MB): the engine keeps memory
    it no longer uses, about 8-12 GB more per 50 lines (2026-10-07). On macOS
    that is the physical footprint top and Activity Monitor show -- the
    model's unified memory is in it, while RSS read 1.2 GB against a 7.8 GB
    footprint and 0.2 GB once swapped out (2026-10-07). Elsewhere the current
    RSS: the peak stays at the model load's spike and set off a restart before
    every line. None where none of these can be read."""
    try:
        if sys.platform == "darwin":
            return int(_phys_footprint() // (1024 * 1024))
        import psutil
        return int(psutil.Process().memory_info().rss // (1024 * 1024))
    except Exception:
        return None


def _phys_footprint():
    """proc_pid_rusage(RUSAGE_INFO_V2).ri_phys_footprint, in bytes."""
    import ctypes
    u64 = ctypes.c_uint64

    class RusageV2(ctypes.Structure):
        _fields_ = [("ri_uuid", ctypes.c_uint8 * 16)] + [(n, u64) for n in (
            "ri_user_time", "ri_system_time", "ri_pkg_idle_wkups", "ri_interrupt_wkups", "ri_pageins",
            "ri_wired_size", "ri_resident_size", "ri_phys_footprint", "ri_proc_start_abstime",
            "ri_proc_exit_abstime", "ri_child_user_time", "ri_child_system_time", "ri_child_pkg_idle_wkups",
            "ri_child_interrupt_wkups", "ri_child_pageins", "ri_child_elapsed_abstime",
            "ri_diskio_bytesread", "ri_diskio_byteswritten")]
    info = RusageV2()
    if ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage(os.getpid(), 2, ctypes.byref(info)) != 0:
        raise OSError("proc_pid_rusage failed")
    return info.ri_phys_footprint


# The desktop shell starts the engine again when it exits with this code, and
# only this one (desktop/src/orchestrator.js RESTART_EXIT_CODE).
RESTART_EXIT_CODE = 75


@app.post("/restart")
def restart():
    """Exit once the line in flight is done, so the shell brings up a fresh
    engine: the one way to give the leaked memory back today."""
    def go():
        with _WORK_LOCK:
            sys.stdout.flush()
            sys.stderr.flush()
            os._exit(RESTART_EXIT_CODE)
    threading.Timer(0.2, go).start()
    return {"restarting": True}


@app.post("/clone")
async def clone(ref_audio: UploadFile = File(...), ref_text: str = Form(None),
                mode: str = Form(None), engine: str = Form(None)):
    if engine == "moss":
        return {"voice_id": _moss_voice(await ref_audio.read())}
    resolved_mode = _resolve_mode(mode)
    # ICL mode: ref_text is REQUIRED (empty/missing raises inside the model).
    # Timbre mode: ref_text is optional and ignored.
    if resolved_mode == "icl" and not (ref_text and ref_text.strip()):
        raise HTTPException(400, "ref_text is required for Qwen ICL voice clone")
    data = await ref_audio.read()
    key_text = ref_text if resolved_mode == "icl" else ""
    voice_id = hashlib.sha1(
        data + resolved_mode.encode("utf-8") + (key_text or "").encode("utf-8")
    ).hexdigest()[:16]
    if voice_id not in _PROMPTS:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            f.write(data)
            tmp = f.name
        try:
            _PROMPTS[voice_id] = await run_in_threadpool(
                _locked, lambda: _synth().clone(tmp, ref_text, mode=resolved_mode))
        finally:
            os.unlink(tmp)
    return {"voice_id": voice_id}


@app.post("/generate")
async def generate(
    text: str = Form(...),
    language: str = Form("Korean"),
    voice_id: str = Form(None),
    ref_audio: UploadFile = File(None),
    ref_text: str = Form(None),
    mode: str = Form(None),
    seed: int = Form(None),
    temperature: float = Form(DEFAULT_TEMPERATURE),
    top_p: float = Form(DEFAULT_TOP_P),
    repetition_penalty: float = Form(DEFAULT_REP_PENALTY),
    max_seconds: float = Form(None),
    engine: str = Form(None),
    instruct: str = Form(None),   # CustomVoice only: how the line is said ("Speak in a sad tone.")
):
    if engine == "moss":
        if voice_id not in _MOSS_VOICES:
            if ref_audio is None:
                raise HTTPException(400, "provide a known voice_id or ref_audio")
            voice_id = _moss_voice(await ref_audio.read())
        wav, sr, cut = await run_in_threadpool(_locked, _moss_line, text, _MOSS_VOICES[voice_id], seed, max_seconds)
        headers = {"x-audio-duration": "%.3f" % (len(wav) / float(sr))}
        if cut:
            headers["x-audio-cut"] = "1"
        if seed is not None:
            headers["x-seed"] = str(seed)
        return Response(content=_to_wav_bytes(wav, sr), media_type="audio/wav", headers=headers)
    if engine in ("supertonic", "custom"):
        if not voice_id:
            raise HTTPException(400, "voice_id names the voice")
        try:
            if engine == "supertonic":
                wav, sr = await run_in_threadpool(_locked, _supertonic_line, text, voice_id, language)
            else:
                wav, sr = await run_in_threadpool(_locked, lambda: _custom().speak(
                    text, language, voice_id, seed, temperature, top_p,
                    tokens_for_seconds(max_seconds), instruct))
        except (ValueError, FileNotFoundError) as e:   # a voice or a language the model does not have
            print(f"QWEN_TTS {engine} refused a line: {type(e).__name__}", flush=True)   # not its words: they can name the voice
            raise HTTPException(400, str(e))
        dur = len(wav) / float(sr)
        headers = {"x-audio-duration": "%.3f" % dur}
        cap_tokens = tokens_for_seconds(max_seconds)
        if engine == "custom" and cap_tokens and round(dur * FRAMES_PER_SECOND) >= cap_tokens - 1:
            headers["x-audio-cut"] = "1"   # stopped by the cap, as the clone's line below
        return Response(content=_to_wav_bytes(wav, sr), media_type="audio/wav", headers=headers)
    # Resolve the voice-clone prompt: cached voice_id first, else inline ref.
    if voice_id and voice_id in _PROMPTS:
        prompt = _PROMPTS[voice_id]
    elif ref_audio is not None:
        resolved_mode = _resolve_mode(mode)
        if resolved_mode == "icl" and not (ref_text and ref_text.strip()):
            raise HTTPException(400, "ref_text is required for Qwen ICL voice clone")
        data = await ref_audio.read()
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            f.write(data)
            tmp = f.name
        try:
            prompt = await run_in_threadpool(
                _locked, lambda: _synth().clone(tmp, ref_text, mode=resolved_mode))
        finally:
            os.unlink(tmp)
    else:
        raise HTTPException(400, "provide a known voice_id or ref_audio + ref_text")

    wav, sr = await run_in_threadpool(_locked, lambda: _synth().generate(
        text=text, language=language, prompt=prompt, seed=seed,
        temperature=temperature, top_p=top_p, repetition_penalty=repetition_penalty,
        max_new_tokens=tokens_for_seconds(max_seconds),
    ))
    wav = np.asarray(wav, dtype=np.float32)
    dur = len(wav) / float(sr)
    headers = {"x-audio-duration": "%.3f" % dur}
    cap_tokens = tokens_for_seconds(max_seconds)
    if cap_tokens and round(dur * FRAMES_PER_SECOND) >= cap_tokens - 1:
        # The model was stopped by the cap, not by the end of the sentence:
        # the app treats this as a line that could not be made.
        headers["x-audio-cut"] = "1"
    if seed is not None:
        headers["x-seed"] = str(seed)
    return Response(content=_to_wav_bytes(wav, sr),
                    media_type="audio/wav", headers=headers)


# The speech tokenizer makes 12.5 codec frames per second of audio
# (speech_tokenizer/config.json "_frame_rate"), so a cap in seconds is a cap
# in tokens. Without one the model runs to its own default of thousands of
# tokens -- minutes of speech for a five-second line, which is what a runaway
# made on a Mac for 15 minutes (2026-09-23). A cut is read by frames, not by
# a margin in seconds, so a decoder that trims a frame does not hide it.
FRAMES_PER_SECOND = 12.5
MIN_TOKENS = 8


def tokens_for_seconds(max_seconds):
    """The token cap for a cap in seconds; None keeps the model's default."""
    if not max_seconds or max_seconds <= 0 or max_seconds != max_seconds:   # none, or NaN
        return None
    return max(MIN_TOKENS, int(math.ceil(max_seconds * FRAMES_PER_SECOND)))


class QwenSynth:
    """Real synthesizer wrapping Qwen3TTSModel. torch/qwen_tts are imported
    lazily in __init__ so the module (and its tests) load without a GPU."""

    def __init__(self, model_path=MODEL_PATH, device="cuda:0"):
        import torch
        from qwen_tts import Qwen3TTSModel
        self._torch = torch
        # CPU lacks fast bfloat16 kernels; use float32 there. GPU backends
        # (cuda, Apple mps) keep bfloat16.
        dtype = torch.float32 if str(device).startswith("cpu") else torch.bfloat16
        self.model = Qwen3TTSModel.from_pretrained(
            model_path, device_map=device, dtype=dtype,
        )

    def clone(self, ref_audio_path, ref_text, mode="icl"):
        # timbre: speaker-embedding-only (x_vector_only_mode=True, ref_text ignored).
        # icl: in-context-learning clone; ref_text must be non-empty (guarded by the routes).
        x_vector_only = mode == "timbre"
        return self.model.create_voice_clone_prompt(
            ref_audio=ref_audio_path,
            ref_text=None if x_vector_only else ref_text,
            x_vector_only_mode=x_vector_only,
        )

    def generate(self, text, language, prompt, seed,
                 temperature, top_p, repetition_penalty, max_new_tokens=None):
        if seed is not None:
            self._torch.manual_seed(seed)
        extra = {"max_new_tokens": max_new_tokens} if max_new_tokens else {}
        wavs, sr = self.model.generate_voice_clone(
            text=text, language=language, voice_clone_prompt=prompt,
            temperature=temperature, top_p=top_p,
            repetition_penalty=repetition_penalty, **extra,
        )
        return wavs[0], sr

    def speak(self, text, language, speaker, seed,
              temperature, top_p, max_new_tokens=None, instruct=None):
        """One line in one of the CustomVoice model's own voices, said as `instruct` asks when it is given."""
        if seed is not None:
            self._torch.manual_seed(seed)
        extra = {"max_new_tokens": max_new_tokens} if max_new_tokens else {}
        # The clone's temperature and top_p, steadier than the model's own (0.9, 1.0): no line ran away in 36 (Mac, 2026-12-08).
        wavs, sr = self.model.generate_custom_voice(
            text=text, speaker=speaker, language=language, instruct=instruct,
            temperature=temperature, top_p=top_p,
            # No repetition penalty: on a Mac's GPU its first step, with no sound yet to look back on, hands back
            # junk scores and the line opens with words that are not in it (measured 2026-12-08, ko 78% -> 96%).
            repetition_penalty=1.0, **extra,
        )
        return wavs[0], sr


def _resolve_device(device):
    """Map "auto" to cuda when a GPU is visible, else cpu. Explicit values
    (cuda:0, mps, cpu) pass through untouched. The Windows kit env sets "auto";
    macOS sets "mps"."""
    if device != "auto":
        return device
    try:
        import torch
        return "cuda:0" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"


@app.on_event("startup")
def _start_loading():
    # The load runs beside the server, not before it: uvicorn opens its port
    # only once startup returns, and a load of minutes on a slow computer was
    # minutes of silence the app could not tell from a hung engine. /health
    # answers "loading" meanwhile; a request that needs the model waits on
    # _LOAD_LOCK, which the load holds.
    app.state.loading = True
    _LOAD_LOCK.acquire()
    threading.Thread(target=_load_model, daemon=True).start()


def _load_model():
    try:
        # Resolved first and kept on app.state so /health can report it even
        # when the load below is skipped -- the device is decided by the
        # environment, not by whether a model is resident.
        device = _resolve_device(os.environ.get("QWEN_TTS_DEVICE", "cuda:0"))
        app.state.device = device
        print(f"QWEN_TTS device={device}", flush=True)
        # Skip the heavy load when a fake was injected (tests) or explicitly disabled.
        if getattr(app.state, "synth", None) is not None:
            return
        if os.environ.get("QWEN_TTS_SKIP_LOAD") == "1":
            return
        # The model is optional now: when its weights are not on disk yet (the
        # in-app catalog downloads them later), start without it. /health reports
        # model_loaded false and _synth() loads it lazily once the file appears.
        if not os.path.exists(_weights_path()):
            print(f"QWEN_TTS model not downloaded yet ({_weights_path()}); starting without it", flush=True)
            return
        app.state.synth = QwenSynth(device=device)
    except BaseException:
        # What a failed load in startup used to do: the traceback to the log
        # and the process gone, so the app sees an engine that stopped (and
        # its last lines) rather than one that says "loading" forever.
        traceback.print_exc()
        sys.stderr.flush()
        os._exit(1)
    finally:
        app.state.loading = False
        _LOAD_LOCK.release()
