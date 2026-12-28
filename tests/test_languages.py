"""The per-path language lists (app/languages.py)."""
import json
import os
import time

import pytest

from app import languages, state


def test_local_is_every_language_a_local_voice_speaks_each_naming_its_voices():
    # MOSS-TTS-Nano's nineteen, Qwen3-TTS's ten first in the product's order
    # (owner, 2026-11-24: all nineteen can be chosen with MOSS), then the rest
    # of OmniVoice's 646. MOSS's Arabic is "ar", OmniVoice's "arb".
    langs = languages.local_languages()
    ids = [e["id"] for e in langs]
    assert ids[:2] == ["en", "ko"] and len(ids) == 647 == len(set(ids))
    assert all(e["tag"] is None for e in langs)
    voices = {e["id"]: e["voices"] for e in langs}
    assert voices["ko"] == ["qwen3", "moss", "omnivoice"] and voices["el"] == ["moss", "omnivoice"]
    assert voices["ar"] == ["moss"] and voices["arb"] == voices["yue"] == ["omnivoice"]
    assert [i for i in ids if "qwen3" in voices[i]] == ids[:10]
    assert [i for i in ids if "moss" in voices[i]] == ids[:19]


def test_local_languages_name_the_translators_that_cannot_translate_into_them():
    # Hy-MT2 1.8B's table lacks Greek, Danish, Hungarian and Swedish (2026-11-24).
    cannot = {e["id"]: e["no_translators"] for e in languages.local_languages()}
    assert [i for i, no in cannot.items() if no] == ["el", "da", "hu", "sv"]
    assert cannot["el"] == ["hunyuan"] and cannot["pl"] == []


def test_local_lookup_follows_the_voice_model():
    assert languages.lookup("local", "el")["name"] == "Greek"
    assert languages.lookup("local", "el", "moss")["name"] == "Greek"
    assert languages.lookup("local", "el", "qwen3") is None
    assert languages.lookup("local", "pt-BR", "qwen3")["id"] == "pt-BR"
    assert languages.lookup("local", "sw", "moss") is None


def test_local_list_is_the_voice_engines_own():
    # Qwen3-TTS speaks ten languages, MOSS-TTS-Nano nineteen, OmniVoice 646:
    # a voice named is offered what it can say.
    ten = languages.local_languages("qwen3")
    omni = languages.local_languages("omnivoice")
    assert len(ten) == 10 and len(languages.local_languages("moss")) == 19 and len(omni) == 646
    # The ten open OmniVoice's list, under the same codes and names.
    assert omni[:10] == ten
    assert len({e["id"] for e in omni}) == 646
    assert all(set(e) == {"id", "code", "name", "tag", "voices", "no_translators"}
               and e["id"] == e["code"] and e["tag"] is None for e in omni)


def test_local_list_without_a_voice_named_is_every_local_voices():
    assert len(languages.local_languages()) == len(languages.local_languages("")) == 647
    assert languages.local_languages("no-such-engine") == []
    assert len(languages.languages_for("local", "omnivoice")) == 646


def test_lookup_judges_a_local_code_by_the_voice_engine():
    assert languages.lookup("local", "yue", "omnivoice")["name"] == "Cantonese"
    assert languages.lookup("local", "yue", "qwen3") is None
    assert languages.lookup("local", "arb", "omnivoice")["name"] == "Standard Arabic"
    assert languages.lookup("local", "ko", "omnivoice")["name"] == "Korean"
    by_region = languages.lookup("local", "pt-BR", "omnivoice")    # region ignored, as for the ten
    assert by_region["code"] == "pt" and by_region["id"] == "pt-BR"
    assert languages.lookup("local", "xx", "omnivoice") is None
    assert languages.lookup("local", "../etc", "omnivoice") is None


def test_api_languages_lists_each_voice_engines_languages_and_persos(monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    body = TestClient(app, base_url="http://127.0.0.1").get("/api/languages").json()
    assert set(body) == {"local", "omnivoice", "perso"}
    # local: the nineteen Qwen3-TTS and MOSS-TTS-Nano speak between them.
    assert body["local"] == languages.local_languages("moss") and len(body["local"]) == 19
    assert len(body["omnivoice"]) == 646 and body["omnivoice"][0] == body["local"][0]
    assert body["perso"] == languages.perso_languages()


def test_bundled_perso_list_is_persos_offered_models_minus_auto_with_region_tags(monkeypatch):
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    langs = languages.perso_languages()
    ids = {e["id"] for e in langs}
    assert "auto" not in ids
    assert {"hi", "th", "ar", "en", "en-GB", "es-ES", "pt-PT"} <= ids
    assert len(langs) >= 100
    gb = next(e for e in langs if e["id"] == "en-GB")
    assert gb == {"id": "en-GB", "code": "en", "name": "English (UK)", "tag": "en-GB",
                  "models": ["ORIOLE", "NIGHTINGALE"]}
    # Every entry names the models it has, the known ones in the screen's order
    # (the list as Perso answered on 2026-11-18, which added LINNET_4_LITE).
    assert all(e["models"] and all(languages.TTS_MODEL_RE.match(m) for m in e["models"]) for e in langs)
    assert next(e for e in langs if e["id"] == "ko")["models"] == [
        "LINNET_4_LITE", "ORIOLE", "LINNET_4", "LINNET_3", "WREN", "FINCH", "NIGHTINGALE"]
    assert next(e for e in langs if e["id"] == "en-AU")["models"] == ["NIGHTINGALE"]


def test_perso_list_is_fetched_once_a_day_then_kept(monkeypatch, tmp_path):
    monkeypatch.setattr(state, "WORKSPACE", str(tmp_path))
    calls = []
    fresh = [{"id": "zz", "code": "zz", "name": "Zed", "tag": None, "models": ["ORIOLE"]}]
    monkeypatch.setattr(languages, "_fetch", lambda: (calls.append(1), fresh)[1])
    assert languages.perso_languages() == fresh
    assert languages.perso_languages() == fresh            # kept copy, no second call
    assert len(calls) == 1
    kept = json.load(open(os.path.join(str(tmp_path), languages.CACHE_NAME), encoding="utf-8"))
    assert kept["languages"][0]["code"] == "zz"
    # A day later the API is asked again; if it fails the kept copy stands.
    os.utime(os.path.join(str(tmp_path), languages.CACHE_NAME), (time.time() - 2 * languages.MAX_AGE,) * 2)
    monkeypatch.setattr(languages, "_fetch", lambda: (calls.append(1), None)[1])
    assert languages.perso_languages() == fresh
    assert len(calls) == 2


def test_lookup_knows_each_path_apart(monkeypatch):
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    assert languages.lookup("local", "ko")["name"] == "Korean"
    assert languages.lookup("local", "pt-BR")["code"] == "pt"     # region ignored locally
    assert languages.lookup("local", "ne") is None                  # Perso's code for Nepali: no local voice has it
    assert languages.lookup("perso", "hi")["name"] == "Hindi"
    assert languages.lookup("perso", "EN-gb")["tag"] == "en-GB"     # case-insensitive
    assert languages.lookup("perso", "xx") is None
    assert languages.lookup("perso", "../etc") is None


class _Answer:
    def __init__(self, body):
        self._body = body

    def raise_for_status(self):
        pass

    def json(self):
        return self._body


def test_fetch_keeps_each_language_with_a_model_and_says_which(monkeypatch):
    # Perso's list as it answered on 2026-10-02: AUDIO_ENGINE_V3 is gone from
    # it, and filtering on that name kept no language at all. Since 2026-10-19
    # every model Perso names is offered, a name the app has never seen too.
    import httpx

    from app import settings_env
    raw = [
        {"code": "auto", "name": "Auto Detect", "languageTag": "default", "supportedTtsModels": []},
        {"code": "ko", "name": "Korean", "languageTag": "default",
         "supportedTtsModels": ["ORIOLE", "DODO", "NIGHTINGALE", "WREN"]},
        {"code": "en", "name": "English (Australia)", "languageTag": "en-AU",
         "supportedTtsModels": ["NIGHTINGALE"]},
        {"code": "xx", "name": "Dodo only", "languageTag": "default", "supportedTtsModels": ["DODO"]},
    ]
    monkeypatch.setattr(settings_env, "current_value", lambda k: "dummy-key")
    monkeypatch.setattr(httpx, "get", lambda url, headers=None, timeout=None: _Answer({"languages": raw}))
    assert languages._fetch() == [
        {"id": "ko", "code": "ko", "name": "Korean", "tag": None,
         "models": ["ORIOLE", "WREN", "NIGHTINGALE", "DODO"]},
        {"id": "en-AU", "code": "en", "name": "English (Australia)", "tag": "en-AU",
         "models": ["NIGHTINGALE"]},
        {"id": "xx", "code": "xx", "name": "Dodo only", "tag": None, "models": ["DODO"]},
    ]


def test_a_kept_list_from_before_models_were_kept_still_loads_as_oriole(monkeypatch, tmp_path):
    monkeypatch.setattr(state, "WORKSPACE", str(tmp_path))
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    with open(os.path.join(str(tmp_path), languages.CACHE_NAME), "w", encoding="utf-8") as f:
        json.dump({"fetched": "2026-09-08",
                   "languages": [{"id": "hi", "code": "hi", "name": "Hindi", "tag": None}]}, f)
    assert languages.perso_languages() == [
        {"id": "hi", "code": "hi", "name": "Hindi", "tag": None, "models": ["ORIOLE"]}]


def test_model_for_falls_back_lite_linnet4_oriole():
    # Perso's own service default is LINNET_4_LITE (perso.ai/pricing, 2026-11-18).
    assert languages.model_for({"name": "X", "models": ["LINNET_4_LITE", "LINNET_4"]}) == "LINNET_4_LITE"
    assert languages.model_for({"name": "X", "models": ["LINNET_4", "ORIOLE"]}) == "LINNET_4"
    assert languages.model_for({"name": "X", "models": ["ORIOLE"]}) == "ORIOLE"


def test_model_for_follows_the_plan_when_nobody_asked():
    # A Free plan is refused LINNET_4_LITE (VT40314, seen on a Free account
    # 2026-11-18): its default is LINNET_4, else ORIOLE. Any other plan, or
    # one not known, keeps Lite. A model asked for is never swapped.
    both = {"name": "X", "models": ["LINNET_4_LITE", "LINNET_4", "ORIOLE"]}
    assert languages.model_for(both, tier="Free") == "LINNET_4"
    assert languages.model_for(both, tier="free") == "LINNET_4"
    assert languages.model_for({"name": "X", "models": ["LINNET_4_LITE", "ORIOLE"]}, tier="FREE") == "ORIOLE"
    assert languages.model_for(both, tier="Pro") == "LINNET_4_LITE"
    assert languages.model_for(both, tier=None) == "LINNET_4_LITE"
    assert languages.model_for(both, "linnet_4_lite", tier="Free") == "LINNET_4_LITE"


def test_model_for_takes_the_one_asked_for_or_the_default_or_oriole_or_the_first_the_language_has(monkeypatch):
    ko = {"name": "Korean", "models": ["NIGHTINGALE", "ORIOLE", "WREN"]}
    au = {"name": "English (Australia)", "models": ["NIGHTINGALE"]}
    # Nobody asking: LINNET_4_LITE, else LINNET_4, else ORIOLE, as Perso's own
    # service default is (the app always names the model, so it has to pick alike).
    assert languages.model_for({"name": "German", "models": ["ORIOLE", "LINNET_4_LITE", "LINNET_4", "NIGHTINGALE"]}) == "LINNET_4_LITE"
    assert languages.model_for({"name": "Cantonese", "models": ["LINNET_4_LITE", "LINNET_4"]}) == "LINNET_4_LITE"
    assert languages.model_for(ko) == "ORIOLE"
    assert languages.model_for(au) == "NIGHTINGALE"
    monkeypatch.setattr(languages, "_fetch", lambda: None)
    assert languages.model_for(languages.lookup("perso", "ko")) == "LINNET_4_LITE"
    assert languages.model_for(languages.lookup("perso", "es-ES")) == "ORIOLE"     # no Lite or Linnet 4 for Spain
    assert languages.model_for(ko, "wren") == "WREN"             # case-insensitive
    assert languages.model_for({"name": "Old", "code": "zz"}) == "ORIOLE"   # no models kept
    with pytest.raises(ValueError, match="Wren.*English \\(Australia\\)") as refused:
        languages.model_for(au, "WREN")
    # No ": " before the list: the failed-job line cuts a sentence there.
    assert str(refused.value).endswith("This language can be dubbed with Nightingale.")
    assert ": " not in str(refused.value)
    with pytest.raises(ValueError, match="Linnet 4"):
        languages.model_for(ko, "LINNET_4")                       # not this language's
    assert languages.model_for({"name": "Korean", "models": ["ORIOLE", "LINNET_4"]}, "linnet_4") == "LINNET_4"
