"""A local dub that reaches its voices while the voice engine is still starting
waits for it, saying why (app/engines_status.py wait_for_voice_engine)."""
import pytest

from app import engines_status


def _engine(monkeypatch, states):
    """runtime reads in turn: each item is (url, state) for one look."""
    seq = iter(states)
    now = {"v": next(seq)}

    def step():
        now["v"] = next(seq, now["v"])

    monkeypatch.setattr(engines_status.runtime, "url", lambda name: now["v"][0])
    monkeypatch.setattr(engines_status.runtime, "state", lambda name: now["v"][1])
    monkeypatch.setattr(engines_status.time, "sleep", lambda s: step())


def test_an_engine_already_on_is_not_waited_for(monkeypatch):
    _engine(monkeypatch, [("http://127.0.0.1:1", "")])
    notices = []
    engines_status.wait_for_voice_engine(notices.append)
    assert notices == []


def test_a_starting_engine_is_waited_for_and_the_line_goes_once_it_is_on(monkeypatch):
    _engine(monkeypatch, [("", "starting"), ("", "starting"), ("http://127.0.0.1:1", "")])
    notices = []
    engines_status.wait_for_voice_engine(notices.append)
    assert [n["type"] for n in notices] == ["voice_engine_starting", "voice_engine_ready"]
    assert "still starting" in notices[0]["message"] and notices[1]["message"] == ""


def test_a_start_that_fails_ends_the_wait_with_the_engines_own_sentence(monkeypatch):
    _engine(monkeypatch, [("", "starting"), ("", "failed")])
    monkeypatch.setattr(engines_status.runtime, "failure", lambda name: "")
    with pytest.raises(RuntimeError, match="could not start"):
        engines_status.wait_for_voice_engine(lambda n: None)


def test_cancel_stops_the_wait(monkeypatch):
    _engine(monkeypatch, [("", "starting")])

    def cancelled():
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        engines_status.wait_for_voice_engine(lambda n: None, cancelled)
