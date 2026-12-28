"""The languages a dub can be made in, per path.

Local dubbing knows what its voice engine speaks: the ten Qwen3-TTS does
(config.LANGUAGE_NAMES), the nineteen MOSS-TTS-Nano does
(config.MOSS_LANGUAGE_NAMES), or the 646 OmniVoice does
(app/omnivoice_languages.json, taken from the omnivoice package's own table,
under OmniVoice's own codes: "arb" is Standard Arabic, "yue" Cantonese). Perso's
cloud dubbing knows what Perso says it knows: 116 entries (106 languages) on
2026-10-19, some of them regional variants told apart by a tag (en-GB, es-ES, pt-PT).
The screen sends one id per language -- the tag when there is one, else the
code -- and this module turns it back into what each path needs. A Perso
entry also names the voice models that language can be dubbed with
("models"), which is what the Dubbing model choice is drawn from.

The Perso list is asked of the API once a day and kept beside the workspace;
when the API cannot be reached (no key, offline) the last answer is used,
and before any answer the copy shipped with the app (app/perso_languages.json,
taken from the same endpoint).
"""
import functools
import json
import os
import re
import time
from typing import Optional

from app import config
from app.i18n import t
from app.perso_client import DEFAULT_TTS_MODEL, FALLBACK_TTS_MODEL, TTS_MODEL_RE, TTS_MODELS, model_label

BUNDLED = os.path.join(os.path.dirname(__file__), "perso_languages.json")
OMNIVOICE = os.path.join(os.path.dirname(__file__), "omnivoice_languages.json")
CACHE_NAME = "perso_languages.json"
MAX_AGE = 24 * 3600
_CODE = re.compile(r"^[A-Za-z]{2,8}([-_][A-Za-z0-9]{2,8})?$")


@functools.lru_cache(maxsize=1)
def omnivoice_table() -> tuple:
    """OmniVoice's languages as shipped: ({code, name, whisper?}, ...), the
    ten first. Read once; the file only changes with the app."""
    with open(OMNIVOICE, encoding="utf-8") as f:
        return tuple(json.load(f)["languages"])


def local_languages(voice: Optional[str] = None) -> list:
    """[{id, code, name, tag, voices, no_translators}] for the local path: every
    language a local voice model speaks (MOSS-TTS-Nano's nineteen, Qwen3-TTS's
    ten first in the product's order, then the rest of OmniVoice's 646 by
    name), each naming the voice models that speak it and the translators
    that cannot translate into it. With `voice`, only the ones that voice
    model speaks."""
    omni = {e["code"]: e["name"] for e in omnivoice_table()}
    speaks = {**config.VOICE_LANGUAGES, "omnivoice": omni}
    out = [{"id": c, "code": c, "name": n, "tag": None,
            "voices": [v for v, names in speaks.items() if c in names],
            "no_translators": [tr for tr, codes in config.TRANSLATOR_CANNOT.items() if c in codes]}
           # The nineteen first and under their own names: a dict keeps a key where it first stood.
           for c, n in {**config.MOSS_LANGUAGE_NAMES, **omni, **config.MOSS_LANGUAGE_NAMES}.items()]
    return [e for e in out if not voice or voice in e["voices"]]


def _offered(models) -> list:
    """Every voice model Perso names among these, the known ones first in the
    screen's order and any other after them as Perso lists them: a model Perso
    adds is offered without an app update (owner, 2026-10-19)."""
    named = [m for m in (models or ()) if isinstance(m, str) and TTS_MODEL_RE.match(m)]
    return [m for m in TTS_MODELS if m in named] + [m for m in named if m not in TTS_MODELS]


def _with_ids(entries) -> list:
    # A list kept or shipped before models were (the AUDIO_ENGINE_V3 one)
    # names none: those languages are ORIOLE's.
    return [{"id": (e.get("tag") or e["code"]), "code": e["code"], "name": e["name"], "tag": e.get("tag"),
             "models": _offered(e.get("models")) or [FALLBACK_TTS_MODEL]}
            for e in entries if e.get("code") and e.get("name")]


def _cache_path() -> str:
    from app import state
    return os.path.join(state.WORKSPACE, CACHE_NAME)


def _read(path: str) -> Optional[list]:
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
        langs = d.get("languages") if isinstance(d, dict) else d
        return _with_ids(langs) if isinstance(langs, list) and langs else None
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def _fetch() -> Optional[list]:
    """Perso's own list, only the entries some voice model can dub into,
    without the "auto" pseudo-language. None when it cannot be had."""
    try:
        from app import perso_client
        from app.settings_env import current_value
        key = current_value("PERSO_API_KEY")
        if not key:
            return None
        import httpx
        r = httpx.get(perso_client.BASE_URL + "/video-translator/api/v1/languages",
                      headers=perso_client._key_headers(key), timeout=10)
        r.raise_for_status()
        raw = r.json().get("languages") or []
        langs = [{"code": x["code"], "name": x["name"],
                  "tag": None if x.get("languageTag") in (None, "", "default") else x["languageTag"],
                  "models": x.get("supportedTtsModels")}
                 for x in raw if x.get("code") != "auto" and _offered(x.get("supportedTtsModels"))]
        return _with_ids(langs) or None
    except Exception:
        return None


def perso_languages(refresh: bool = True) -> list:
    """[{id, code, name, tag, models}] for Perso dubbing. Fresh from the API when the
    kept copy is older than a day (or missing) and the API answers; otherwise
    the kept copy; otherwise the bundled one."""
    path = _cache_path()
    fresh = os.path.exists(path) and (time.time() - os.path.getmtime(path)) < MAX_AGE
    if refresh and not fresh:
        langs = _fetch()
        if langs:
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8") as f:
                    json.dump({"fetched": time.strftime("%Y-%m-%d"), "languages": langs}, f, ensure_ascii=False)
            except OSError:
                pass
            return langs
    return _read(path) or _read(BUNDLED) or []


def languages_for(dub_mode: str, voice: Optional[str] = None) -> list:
    return perso_languages() if dub_mode == "perso" else local_languages(voice)


def lookup(dub_mode: str, lang_id: str, voice: Optional[str] = None) -> Optional[dict]:
    """The entry an id names on this path, or None. Local ids may carry a
    region the model ignores ("pt-BR" is still Portuguese); a local voice
    model named must speak it."""
    lang_id = (lang_id or "").strip()
    if not _CODE.match(lang_id):
        return None
    if dub_mode == "perso":
        low = lang_id.lower()
        for e in perso_languages():
            if e["id"].lower() == low:
                return e
        return None
    base = re.split(r"[-_]", lang_id)[0].lower()
    for e in local_languages(voice):
        if e["code"] == base:
            return {**e, "id": lang_id}
    return None


def model_for(entry: dict, wanted: Optional[str] = None, tier: Optional[str] = None) -> str:
    """The Perso voice model a dubbing into this language is made with: the
    one asked for when the language has it (ValueError naming both when it
    does not), else LINNET_4_LITE, else LINNET_4, else ORIOLE, else the first the
    language has. `tier` is the workspace's plan as Perso's workspace list
    names it: a Free plan is refused LINNET_4_LITE (VT40314, seen on a Free
    account 2026-11-18), so its default starts at LINNET_4."""
    models = entry.get("models") or [FALLBACK_TTS_MODEL]
    wanted = (wanted or "").strip().upper()
    if not wanted:
        order = (DEFAULT_TTS_MODEL, "LINNET_4", FALLBACK_TTS_MODEL)
        if str(tier or "").lower() == "free":
            order = order[1:]
        return next((m for m in order if m in models), models[0])
    if wanted not in models:
        # No colon before the list: the failed-job line cuts a sentence at
        # its first ": ", and the models it can be dubbed with were lost.
        raise ValueError(t("Perso's {model} model cannot dub into {language}. "
                           "This language can be dubbed with {models}.",
                           model=model_label(wanted), language=entry["name"],
                           models=", ".join(model_label(m) for m in models)))
    return wanted
