"""The approval ledger a user's own Claude and the app's page meet at.

Work that spends credits is approved by a press in the app's window, never in
the chat. The tool server posts an ask, the page lists the waiting ones and
answers them, and the tool server takes the answer once.
"""
import json
import os
import re
import subprocess
import threading

import pytest
from fastapi.testclient import TestClient

import app.api.outside as outside
from app.main import app

client = TestClient(app, base_url="http://127.0.0.1")

PLAN = "a.mp4|ko|perso|"


@pytest.fixture(autouse=True)
def _empty_ledger(monkeypatch, tmp_path):
    # A kit of its own with Approve in the Claude chat saved off: the saved Settings are never this machine's.
    (tmp_path / "kit.env").write_text("PERSODUB_OUTSIDE_CHAT=0\n", encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(tmp_path))
    outside._asks.clear()
    outside._chat_approved.clear()
    outside._used.clear()
    outside._screen.update(job=None, at=None)
    yield
    outside._asks.clear()
    outside._chat_approved.clear()
    outside._used.clear()
    outside._screen.update(job=None, at=None)


def _ask(tool="queue_dub", plan=PLAN, **extra):
    r = client.post("/api/outside/asks", json={"tool": tool, "plan": plan, **extra})
    assert r.status_code == 200
    return r.json()["id"]


def _take(tool, plan):
    r = client.post("/api/outside/asks/take", json={"tool": tool, "plan": plan})
    assert r.status_code == 200
    return r.json()["state"]


def _answer(aid, approve):
    return client.post(f"/api/outside/asks/{aid}/answer", json={"approve": approve})


def _clock(monkeypatch, start=1000.0):
    now = [start]
    monkeypatch.setattr(outside.time, "monotonic", lambda: now[0])
    return now


def test_a_paid_ask_waits_until_the_page_approves_and_is_used_once():
    aid = _ask(name="a.mp4", credits=12.0)
    assert _take("queue_dub", PLAN) == "waiting"
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [aid]
    assert _answer(aid, True).status_code == 200
    assert _take("queue_dub", PLAN) == "approved"
    assert _take("queue_dub", PLAN) == "none"


def test_the_page_lists_the_fields_it_shows_oldest_first(monkeypatch):
    now = _clock(monkeypatch)
    first = _ask(name="a.mp4", language="ko", credits=12.0, balance=40.0)
    now[0] += 1
    second = _ask("download_model", "m1", gb=2.5)
    asks = client.get("/api/outside/page").json()["asks"]
    assert [a["id"] for a in asks] == [first, second]
    assert asks[0] == {"id": first, "tool": "queue_dub", "plan": PLAN, "name": "a.mp4",
                       "language": "ko", "credits": 12.0, "balance": 40.0, "gb": None}
    assert asks[1]["gb"] == 2.5


def test_a_waiting_ask_is_still_there_after_a_take():
    aid = _ask()
    assert _take("queue_dub", PLAN) == "waiting"
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [aid]


def test_an_approval_is_for_its_own_plan_only():
    aid = _ask()
    _answer(aid, True)
    assert _take("queue_dub", "b.mp4|ko|perso|") == "none"
    assert _take("download_model", PLAN) == "none"
    assert _take("queue_dub", PLAN) == "approved"


def test_an_answered_ask_leaves_the_page():
    aid = _ask()
    _answer(aid, True)
    assert client.get("/api/outside/page").json()["asks"] == []


def test_a_decline_is_said_once_and_nothing_is_left():
    aid = _ask()
    assert _answer(aid, False).status_code == 200
    assert _take("queue_dub", PLAN) == "declined"
    assert _take("queue_dub", PLAN) == "none"
    assert client.get("/api/outside/page").json()["asks"] == []


def test_an_ask_older_than_ten_minutes_is_gone_and_cannot_be_answered(monkeypatch):
    now = _clock(monkeypatch)
    aid = _ask()
    now[0] += outside.ASK_TTL + 1
    assert client.get("/api/outside/page").json()["asks"] == []
    assert _answer(aid, True).status_code == 404
    assert _take("queue_dub", PLAN) == "none"


def test_an_approval_older_than_ten_minutes_is_gone(monkeypatch):
    now = _clock(monkeypatch)
    aid = _ask()
    _answer(aid, True)
    now[0] += outside.ASK_TTL + 1
    assert _take("queue_dub", PLAN) == "none"


def test_answering_an_ask_that_never_was_is_404():
    assert _answer("nope", True).status_code == 404


def test_asking_the_same_plan_again_replaces_the_earlier_ask():
    old = _ask(credits=1.0)
    _answer(old, True)
    new = _ask(credits=2.0)
    assert new != old
    assert _take("queue_dub", PLAN) == "waiting"
    assert [(a["id"], a["credits"]) for a in client.get("/api/outside/page").json()["asks"]] == [(new, 2.0)]
    assert _answer(old, True).status_code == 404


def test_a_tool_the_ledger_does_not_know_is_refused():
    r = client.post("/api/outside/asks", json={"tool": "delete_everything", "plan": PLAN})
    assert r.status_code == 422
    r = client.post("/api/outside/asks/take", json={"tool": "delete_everything", "plan": PLAN})
    assert r.status_code == 422


def _withdraw(tool, plan):
    r = client.post("/api/outside/asks/withdraw", json={"tool": tool, "plan": plan})
    assert r.status_code == 200
    return r.json()["withdrawn"]


def test_withdraw_takes_a_waiting_dub_ask_of_that_video_off_the_page():
    _ask(plan="a.mp4#abc|ko|perso|")
    _ask(plan="a.mp4#abc|en|perso,stt|quota")
    assert _withdraw("queue_dub", "a.mp4#abc") == 2
    assert client.get("/api/outside/page").json()["asks"] == []


def test_withdraw_takes_a_waiting_subtitle_ask_whose_plan_is_the_video():
    _ask(tool="extract_subtitles", plan="a.mp4#abc")
    assert _withdraw("extract_subtitles", "a.mp4#abc") == 1
    assert client.get("/api/outside/page").json()["asks"] == []


def test_withdraw_leaves_an_approved_ask_for_its_take():
    aid = _ask(plan="a.mp4#abc|ko|perso|")
    assert _answer(aid, True).status_code == 200
    assert _withdraw("queue_dub", "a.mp4#abc") == 0
    assert _take("queue_dub", "a.mp4#abc|ko|perso|") == "approved"


def test_withdraw_leaves_other_tools_and_other_videos():
    _ask(tool="extract_subtitles", plan="a.mp4#abc")
    _ask(plan="a.mp4#abcd|ko|perso|")     # shares the prefix but is another video
    _ask(plan="b.mp4#abc|ko|perso|")
    assert _withdraw("queue_dub", "a.mp4#abc") == 0
    assert len(client.get("/api/outside/page").json()["asks"]) == 3


def test_withdraw_with_an_empty_plan_takes_nothing():
    _ask(plan="a.mp4#abc|ko|perso|")
    _ask(tool="extract_subtitles", plan="a.mp4#abc")
    assert _withdraw("queue_dub", "") == 0
    assert _withdraw("extract_subtitles", "") == 0
    assert len(client.get("/api/outside/page").json()["asks"]) == 2


def test_withdraw_logs_only_when_it_took_something(caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    assert _withdraw("queue_dub", "a.mp4#abc") == 0
    assert "OUTSIDE WITHDRAW" not in caplog.text
    _ask(plan="a.mp4#abc|ko|perso|")
    assert _withdraw("queue_dub", "a.mp4#abc") == 1
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("OUTSIDE WITHDRAW")]
    assert lines == ["OUTSIDE WITHDRAW queue_dub 1"]


def test_withdraw_of_a_tool_the_ledger_does_not_know_is_refused():
    r = client.post("/api/outside/asks/withdraw", json={"tool": "delete_everything", "plan": PLAN})
    assert r.status_code == 422


def test_a_long_name_is_cut_and_a_long_plan_is_refused():
    _ask(name="n" * 300, plan="p" * 500)
    assert len(client.get("/api/outside/page").json()["asks"][0]["name"]) == 200
    assert _take("queue_dub", "p" * 500) == "waiting"
    for path in ("/api/outside/asks", "/api/outside/asks/take"):
        r = client.post(path, json={"tool": "queue_dub", "plan": "p" * 501})
        assert r.status_code == 422


def test_overlapping_takes_of_one_approval_give_it_to_exactly_one():
    aid = _ask()
    _answer(aid, True)
    n = 8
    start = threading.Barrier(n)
    states, errors = [], []

    def take():
        start.wait()
        try:
            states.append(_take("queue_dub", PLAN))
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=take) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    assert sorted(states) == ["approved"] + ["none"] * (n - 1)


def test_the_page_says_which_job_is_open_and_it_goes_stale(monkeypatch):
    now = _clock(monkeypatch)
    assert client.get("/api/outside/screen").json() == {"job_id": None}
    client.get("/api/outside/page?job=abc123")
    assert client.get("/api/outside/screen").json() == {"job_id": "abc123"}
    now[0] += outside.SCREEN_TTL + 1
    assert client.get("/api/outside/screen").json() == {"job_id": None}


def test_a_page_with_no_job_open_or_an_odd_job_id_records_no_job():
    client.get("/api/outside/page?job=abc123")
    client.get("/api/outside/page")
    assert client.get("/api/outside/screen").json() == {"job_id": None}
    client.get("/api/outside/page?job=abc123")
    client.get("/api/outside/page?job=../etc")
    assert client.get("/api/outside/screen").json() == {"job_id": None}


def test_the_log_names_the_tool_and_the_answer_only(caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    aid = _ask(name="secret.mp4", credits=99.0)
    _answer(aid, False)
    text = caplog.text
    assert "OUTSIDE ASK queue_dub" in text and "OUTSIDE ANSWER queue_dub decline credits=99.0" in text
    assert "secret.mp4" not in text


# --- approval in the Claude chat, for people who turned it on in Settings ---------------------
# On unless saved off: a yes passed on by the user's Claude is taken, with Settings off a press
# in the app's window is the only approval. A yes is taken but only for an ask posted with it on, still on at the take,
# older than CHAT_GAP, not declined in the window, and used once.

def _chat(monkeypatch, on=True):
    state = [on]
    monkeypatch.setattr(outside, "chat_approval_on", lambda: state[0])
    return state


def _fresh_kit(tmp_path, monkeypatch):
    kit = tmp_path / "kit"
    kit.mkdir()
    (kit / "kit.env").write_text("PERSODUB_KIT_DIR=/x\n", encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(kit))


def test_chat_approval_is_on_for_a_fresh_kit_until_it_is_saved_off(tmp_path, monkeypatch):
    _fresh_kit(tmp_path, monkeypatch)
    r = client.post("/api/outside/asks", json={"tool": "queue_dub", "plan": PLAN})
    assert r.json()["chat"] is True
    assert client.get("/api/outside/page").json()["asks"] == []
    assert client.post("/api/settings", json={"outside_chat_approval": False}).status_code == 200
    r = client.post("/api/outside/asks", json={"tool": "queue_dub", "plan": PLAN})
    assert r.json()["chat"] is False
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [r.json()["id"]]


def test_with_chat_off_nothing_about_the_ledger_changes(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch, False)
    aid = _ask(name="a.mp4", credits=1.0)
    now[0] += outside.ASK_TTL - 1                      # as old as an ask can be and still live
    for _ in range(3):
        assert _take("queue_dub", PLAN) == "waiting"
    page = client.get("/api/outside/page").json()
    assert [a["id"] for a in page["asks"]] == [aid] and page["chat_approved"] == []
    _answer(aid, True)
    assert _take("queue_dub", PLAN) == "approved"
    assert _take("queue_dub", PLAN) == "none"


def test_a_yes_in_the_chat_is_taken_once_the_question_is_old_enough(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    aid = _ask(name="a.mp4", language="ko", credits=12.0)
    now[0] += outside.CHAT_GAP
    assert _take("queue_dub", PLAN) == "approved"
    assert _take("queue_dub", PLAN) == "none"
    assert client.get("/api/outside/page").json()["asks"] == []
    assert _answer(aid, True).status_code == 404


def test_a_yes_within_seconds_of_the_question_is_early_and_keeps_the_ask(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    _ask()
    now[0] += outside.CHAT_GAP - 0.1
    assert _take("queue_dub", PLAN) == "early"
    assert client.get("/api/outside/page").json()["asks"] == []      # a chat ask has no card
    assert client.get("/api/outside/page").json()["chat_approved"] == []
    now[0] += 0.1
    assert _take("queue_dub", PLAN) == "approved"


def test_a_decline_in_the_window_beats_a_later_yes_in_the_chat(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    aid = _ask()
    now[0] += outside.CHAT_GAP + 1
    _answer(aid, False)
    assert _take("queue_dub", PLAN) == "declined"
    assert _take("queue_dub", PLAN) == "none"
    assert client.get("/api/outside/page").json()["chat_approved"] == []


def test_turning_chat_off_after_the_question_voids_it_and_asking_again_is_a_card(monkeypatch):
    now = _clock(monkeypatch)
    state = _chat(monkeypatch)
    _ask()
    now[0] += outside.CHAT_GAP + 1
    state[0] = False
    assert _take("queue_dub", PLAN) == "none"             # void: nobody is asking it any more
    aid = _ask()
    ask = client.get("/api/outside/page").json()["asks"][0]
    assert ask["id"] == aid and "chat" not in ask         # the new ask is a card: only a press can answer it
    _answer(aid, True)
    assert _take("queue_dub", PLAN) == "approved"


def test_an_ask_posted_with_chat_off_is_not_approved_by_turning_chat_on(monkeypatch):
    now = _clock(monkeypatch)
    state = _chat(monkeypatch, False)
    _ask()
    state[0] = True
    now[0] += outside.CHAT_GAP + 100
    assert _take("queue_dub", PLAN) == "waiting"
    assert len(client.get("/api/outside/page").json()["asks"]) == 1
    assert client.get("/api/outside/page").json()["chat_approved"] == []


def test_a_chat_yes_is_for_its_own_tool_and_plan_only(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    _ask()
    now[0] += outside.CHAT_GAP + 1
    assert _take("queue_dub", "b.mp4|ko|perso|") == "none"
    assert _take("download_model", PLAN) == "none"
    assert _take("queue_dub", PLAN) == "approved"


def test_with_chat_on_the_page_lists_no_card_for_the_ask_and_with_it_off_it_does(monkeypatch):
    state = _chat(monkeypatch)
    _ask(name="a.mp4", credits=2.4)
    assert client.get("/api/outside/page").json()["asks"] == []
    state[0] = False
    aid = _ask(name="a.mp4", credits=2.4)
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [aid]


def test_a_chat_ask_is_void_once_the_switch_is_off_so_no_card_opens_for_it(monkeypatch):
    state = _chat(monkeypatch)
    _ask(name="a.mp4", credits=2.4)
    assert client.get("/api/outside/page").json()["asks"] == []
    state[0] = False
    assert client.get("/api/outside/page").json()["asks"] == []
    assert _take("queue_dub", PLAN) == "none"
    assert outside._asks == {}


def test_asking_again_after_the_switch_went_off_is_a_card_of_its_own(monkeypatch):
    state = _chat(monkeypatch)
    _ask()
    state[0] = False
    aid = _ask()
    assert outside._asks[("queue_dub", PLAN)]["chat"] is False
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [aid]


def test_an_ask_put_with_the_switch_off_keeps_its_card_whatever_the_switch_does_later(monkeypatch):
    state = _chat(monkeypatch, False)
    aid = _ask()
    state[0] = True
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [aid]
    state[0] = False
    assert [a["id"] for a in client.get("/api/outside/page").json()["asks"]] == [aid]


def test_a_settings_file_that_cannot_be_read_voids_a_waiting_chat_ask_without_raising(monkeypatch):
    real = outside.chat_approval_on
    _chat(monkeypatch)
    _ask()
    monkeypatch.setattr(outside, "chat_approval_on", real)

    def unreadable():
        raise OSError("locked")
    monkeypatch.setattr(outside.settings_env, "read_outside_chat_approval", unreadable)
    assert _take("queue_dub", PLAN) == "none"
    assert outside._asks == {}


def test_a_model_download_put_with_chat_on_is_for_the_chat_alone(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    r = client.post("/api/outside/asks", json={"tool": "download_model", "plan": "m1", "name": "M", "gb": 2.5})
    assert r.json()["chat"] is True
    assert client.get("/api/outside/page").json()["asks"] == []
    now[0] += outside.CHAT_GAP - 0.1
    assert _take("download_model", "m1") == "early"
    now[0] += 0.1
    assert _take("download_model", "m1") == "approved"
    assert _take("download_model", "m1") == "none"


def test_a_model_download_put_with_chat_off_is_listed_and_waits_for_the_press(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch, False)
    r = client.post("/api/outside/asks", json={"tool": "download_model", "plan": "m1", "name": "M", "gb": 2.5})
    assert r.json()["chat"] is False
    now[0] += outside.CHAT_GAP + 100
    assert _take("download_model", "m1") == "waiting"
    assert [a["tool"] for a in client.get("/api/outside/page").json()["asks"]] == ["download_model"]


def test_a_download_approved_in_the_window_answers_started_to_one_take_and_none_after(monkeypatch, caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    _chat(monkeypatch, False)
    aid = _ask("download_model", "m1", name="M", gb=2.5)
    assert _answer(aid, True).status_code == 200      # the page has already started the download itself
    assert _take("download_model", "m1") == "started"
    assert _take("download_model", "m1") == "none"
    assert client.get("/api/outside/page").json()["asks"] == []
    assert [r.getMessage() for r in caplog.records if r.getMessage().startswith("OUTSIDE ANSWER")] == [
        "OUTSIDE ANSWER download_model approve gb=2.5"]


def test_a_queue_dub_approved_in_the_window_still_answers_approved_to_its_take_once(monkeypatch):
    _chat(monkeypatch, False)
    aid = _ask(name="a.mp4", credits=2.4)
    _answer(aid, True)
    assert _take("queue_dub", PLAN) == "approved"
    assert _take("queue_dub", PLAN) == "none"


def test_the_log_carries_the_amount_of_every_answer_and_nothing_else(monkeypatch, caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    now = _clock(monkeypatch)
    state = _chat(monkeypatch)
    _ask(name="secret.mp4", credits=2.4)
    client.post("/api/outside/asks", json={"tool": "download_model", "plan": "m1", "name": "M", "gb": 8.1})
    client.post("/api/outside/asks", json={"tool": "set_default", "plan": "stt:perso", "name": "perso"})
    now[0] += outside.CHAT_GAP + 1
    _take("queue_dub", PLAN)
    _take("download_model", "m1")
    _take("set_default", "stt:perso")
    state[0] = False
    aid = _ask("queue_dub", "b.mp4|ko|perso|", credits=2.4)
    _answer(aid, True)
    aid = _ask("queue_dub", "c.mp4|ko|perso|", credits=0.5)
    _answer(aid, False)
    aid = _ask("proofread_dub", "job7")
    _answer(aid, True)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("OUTSIDE ANSWER")]
    assert lines == ["OUTSIDE ANSWER queue_dub chat credits=2.4", "OUTSIDE ANSWER download_model chat gb=8.1",
                     "OUTSIDE ANSWER set_default chat", "OUTSIDE ANSWER queue_dub approve credits=2.4",
                     "OUTSIDE ANSWER queue_dub decline credits=0.5", "OUTSIDE ANSWER proofread_dub approve"]
    assert "secret.mp4" not in caplog.text and PLAN not in caplog.text


def test_a_chat_approved_download_is_handed_to_the_page_once(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    r = client.post("/api/outside/asks", json={"tool": "download_model", "plan": "m1", "name": "Model One", "gb": 2.5})
    now[0] += outside.CHAT_GAP + 1
    _take("download_model", "m1")
    page = client.get("/api/outside/page").json()
    assert page["chat_approved"] == [{"id": r.json()["id"], "tool": "download_model", "name": "Model One",
                                      "language": "", "credits": None, "gb": 2.5}]
    assert client.get("/api/outside/page").json()["chat_approved"] == []


def test_asking_again_starts_the_gap_again(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    _ask()
    now[0] += outside.CHAT_GAP + 1
    _ask()
    assert _take("queue_dub", PLAN) == "early"


def test_chat_approved_asks_are_handed_to_the_page_once(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    aid = _ask(name="a.mp4", language="ko", credits=12.0, balance=40.0)
    now[0] += outside.CHAT_GAP + 1
    _take("queue_dub", PLAN)
    page = client.get("/api/outside/page").json()
    assert page["chat_approved"] == [{"id": aid, "tool": "queue_dub", "name": "a.mp4",
                                      "language": "ko", "credits": 12.0, "gb": None}]
    assert client.get("/api/outside/page").json()["chat_approved"] == []


def test_the_page_keeps_only_the_newest_twenty_chat_approvals(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    ids = []
    for i in range(25):
        ids.append(_ask(plan="p%d" % i))
    now[0] += outside.CHAT_GAP + 1
    for i in range(25):
        assert _take("queue_dub", "p%d" % i) == "approved"
    assert [a["id"] for a in client.get("/api/outside/page").json()["chat_approved"]] == ids[5:]


def test_overlapping_chat_takes_of_one_ask_give_it_to_exactly_one(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    _ask()
    now[0] += outside.CHAT_GAP + 1
    n = 8
    start = threading.Barrier(n)
    states = []

    def take():
        start.wait()
        states.append(_take("queue_dub", PLAN))

    threads = [threading.Thread(target=take) for _ in range(n)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert sorted(states) == ["approved"] + ["none"] * (n - 1)
    assert len(client.get("/api/outside/page").json()["chat_approved"]) == 1


def test_the_setting_survives_a_restart(tmp_path, monkeypatch):
    _fresh_kit(tmp_path, monkeypatch)
    kit = tmp_path / "kit"
    assert outside.chat_approval_on() is True
    assert client.post("/api/settings", json={"outside_chat_approval": False}).status_code == 200
    assert "PERSODUB_OUTSIDE_CHAT=0" in (kit / "kit.env").read_text(encoding="utf-8")
    assert client.get("/api/settings").json()["outside_chat_approval"] is False
    import importlib
    importlib.reload(outside)                    # a fresh load of the ledger reads it back from the file
    assert outside.chat_approval_on() is False
    assert client.post("/api/settings", json={"outside_chat_approval": True}).status_code == 200
    assert outside.chat_approval_on() is True


def test_only_the_settings_dialogs_route_can_change_the_setting():
    src = open(os.path.join(os.path.dirname(__file__), "..", "app", "mcp_server.py"), encoding="utf-8").read()
    assert "outside_chat_approval" not in src and "write_outside_chat" not in src
    # The one write the tool server makes to the settings route is the Perso workspace, with that body and no other field.
    posts = re.findall(r"_api_post\(\s*\"/api/settings\"([^\n]*)", src)
    assert len(posts) == 1 and posts[0].startswith(', json={"perso_space_seq": plan}')


# --- a problem report Claude writes is not taken: nothing an assistant wrote leaves this computer ---

def _kit(tmp_path, monkeypatch, lines=""):
    """A kit whose kit.env holds `lines`: the Privacy switch is read from it, as in the app."""
    kit = tmp_path / "kit"
    kit.mkdir()
    (kit / "kit.env").write_text(lines, encoding="utf-8")
    monkeypatch.setenv("PERSODUB_KIT_DIR", str(kit))
    return kit


def test_the_ledger_takes_no_problem_report_and_the_page_lists_none():
    assert client.post("/api/outside/reports", json={"subject": "s", "details": "d"}).status_code in (404, 405)
    assert "reports" not in client.get("/api/outside/page").json()


# --- a pack approved from outside: the page installs it, the ledger keeps how it went ---

@pytest.fixture
def no_packs():
    outside._packs.clear()
    yield
    outside._packs.clear()


def _pack(pid="engine"):
    return client.post("/api/outside/packs", json={"id": pid})


def _pack_result(pid, state, reason=""):
    return client.post(f"/api/outside/packs/{pid}/result", json={"state": state, "reason": reason})


def _pack_state(pid="engine"):
    return client.get(f"/api/outside/packs/{pid}").json()


def _packs_listed():
    return client.get("/api/outside/page").json()["packs"]


def test_an_approved_pack_is_listed_until_installing_and_done_forgets_it(no_packs):
    assert _pack().json() == {"state": "waiting"}
    assert _packs_listed() == ["engine"]
    assert _packs_listed() == ["engine"], "listed on every poll until the page says it took it"
    assert _pack_state() == {"state": "waiting", "reason": ""}
    assert _pack_result("engine", "installing").status_code == 200
    assert _packs_listed() == []
    assert _pack_state() == {"state": "installing", "reason": ""}
    assert _pack_result("engine", "done").status_code == 200
    assert _pack_state() == {"state": "none", "reason": ""}
    assert outside._packs == {}


def test_a_failed_pack_keeps_its_reason_for_the_next_question_and_then_forgets_it(no_packs):
    _pack("subtitle-eraser")
    _pack_result("subtitle-eraser", "installing")
    assert _pack_result("subtitle-eraser", "failed", "Subtitle eraser: Not enough space.").status_code == 200
    assert _packs_listed() == []
    assert _pack_state("subtitle-eraser") == {"state": "failed", "reason": "Subtitle eraser: Not enough space."}
    assert _pack_state("subtitle-eraser") == {"state": "none", "reason": ""}
    assert _pack("subtitle-eraser").json() == {"state": "waiting"}, "asked again, it is handed over again"


def test_a_pack_read_with_peek_forgets_nothing(no_packs):
    _pack("subtitle-eraser")
    assert client.get("/api/outside/packs/subtitle-eraser?peek=true").json() == {"state": "waiting", "reason": ""}
    _pack_result("subtitle-eraser", "failed", "Not enough space.")
    failed = {"state": "failed", "reason": "Not enough space."}
    assert client.get("/api/outside/packs/subtitle-eraser?peek=true").json() == failed
    assert client.get("/api/outside/packs/subtitle-eraser?peek=true").json() == failed
    assert _pack_state("subtitle-eraser") == failed, "the read without peek still tells it"
    assert _pack_state("subtitle-eraser") == {"state": "none", "reason": ""}


def test_a_failed_pack_asked_again_before_its_reason_was_read_is_handed_over_again(no_packs):
    _pack()
    _pack_result("engine", "failed", "unavailable")
    assert _pack().json() == {"state": "waiting"}
    assert _packs_listed() == ["engine"]


@pytest.mark.parametrize("pid", ["whisper", "demucs", "gemma", "nope"])
def test_an_id_that_is_not_a_pack_row_of_the_catalog_is_refused(no_packs, pid):
    assert _pack(pid).status_code == 422
    assert _packs_listed() == [] and outside._packs == {}


def test_the_same_pack_asked_twice_while_waiting_or_installing_is_one_entry(no_packs):
    _pack()
    assert _pack().json() == {"state": "waiting"}
    assert _packs_listed() == ["engine"]
    _pack_result("engine", "installing")
    assert _pack().json() == {"state": "installing"}
    assert _packs_listed() == [] and list(outside._packs) == ["engine"]


@pytest.mark.parametrize("steps, bad", [([], "done"), (["installing"], "installing"), (["failed"], "installing")])
def test_any_other_move_of_a_pack_is_409_and_an_unknown_one_404(no_packs, steps, bad):
    assert _pack_result("engine", "installing").status_code == 404
    _pack()
    for step in steps:
        assert _pack_result("engine", step).status_code == 200
    assert _pack_result("engine", bad).status_code == 409


def test_a_waiting_or_installing_pack_is_forgotten_after_an_hour(monkeypatch, no_packs):
    now = _clock(monkeypatch)
    _pack()
    _pack("ollama-runtime")
    _pack_result("ollama-runtime", "installing")
    now[0] += outside.PACK_TTL + 1
    assert _packs_listed() == [] and _pack_state("ollama-runtime") == {"state": "none", "reason": ""}


def test_a_pack_waiting_behind_a_long_install_is_kept_while_the_page_lists_it(monkeypatch, no_packs):
    now = _clock(monkeypatch)
    _pack()
    for _ in range(4):           # two hours of polls while another pack installs
        now[0] += outside.PACK_TTL / 2
        assert _packs_listed() == ["engine"]
    now[0] += outside.PACK_TTL + 1   # nobody listed it for an hour: the page is gone
    assert _packs_listed() == []


def test_a_failed_reason_is_masked_cut_and_never_a_state_of_its_own(monkeypatch, no_packs):
    monkeypatch.setenv("HOME", "/Users/someone")
    monkeypatch.setenv("USERPROFILE", "/Users/someone")
    _pack()
    assert _pack_result("engine", "waiting").status_code == 422
    long = "Could not write /Users/someone/kit/engines_venv "
    long += "x" * (outside.PACK_REASON - len(long))
    assert _pack_result("engine", "failed", long + "x").status_code == 422   # the page cuts to the same limit
    assert _pack_result("engine", "failed", long).status_code == 200
    reason = _pack_state()["reason"]
    assert "someone" not in reason and len(reason) <= outside.PACK_REASON


def test_the_pack_log_says_the_state_and_the_id_and_never_the_reason(caplog, no_packs):
    caplog.set_level("INFO", logger="persodub.api.outside")
    _pack()
    _pack_result("engine", "installing")
    _pack_result("engine", "failed", "A secret reason")
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("OUTSIDE PACK")]
    assert lines == ["OUTSIDE PACK waiting engine", "OUTSIDE PACK installing engine", "OUTSIDE PACK failed engine"]
    assert "secret" not in caplog.text


def test_a_pack_changes_nothing_about_the_asks(no_packs):
    aid = _ask(name="a.mp4", credits=12.0)
    _pack()
    body = client.get("/api/outside/page").json()
    assert [a["id"] for a in body["asks"]] == [aid] and body["packs"] == ["engine"]
    assert _take("queue_dub", PLAN) == "waiting"


# --- the two Connect buttons: the tool server told to the user's own Claude ---------
# No test runs the real `claude` or touches the real settings folders: the CLI,
# its lookup and the folder lookup are replaced, and files live under tmp_path.

SETTINGS = "claude_desktop_config.json"
_REAL_PATHS = outside.desktop_config_paths   # the lookup itself, before the stub below hides it
_REAL_LAUNCHER_PATH = outside.launcher_path   # likewise


@pytest.fixture(autouse=True)
def _launcher_in_a_temp_home(monkeypatch, tmp_path):
    """Connect writes the launcher: it goes under the test's folder, never the real home."""
    monkeypatch.setattr(outside, "launcher_path", lambda: str(tmp_path / "home" / ".persodub" / "mcp"))


@pytest.fixture(autouse=True)
def _no_real_claude(monkeypatch):
    """Nothing here may reach a real CLI or a real settings folder unless a test says so."""
    def refuse(*a, **k):
        raise AssertionError("the real CLI was run")
    monkeypatch.setattr(outside.subprocess, "run", refuse)
    monkeypatch.setattr(outside.agent_base, "find_cli", lambda name: None)
    monkeypatch.setattr(outside, "desktop_config_paths", lambda: [])


class _Cli:
    """A stand-in for subprocess.run: records every call, answers by sub-command."""

    def __init__(self, monkeypatch, get=0, add=0, add_said="", get_raises=None, add_raises=None,
                 fallback=None, fallback_said=None, fallback_raises=None):
        self.calls = []
        self.get, self.add, self.add_said = get, add, add_said
        self.get_raises, self.add_raises = get_raises, add_raises
        # `claude mcp add`, tried when add-json will not read standard input: it answers as add-json unless told otherwise.
        self.fallback = add if fallback is None else fallback
        self.fallback_said = add_said if fallback_said is None else fallback_said
        self.fallback_raises = fallback_raises
        monkeypatch.setattr(outside.agent_base, "find_cli", lambda name: "/fake/claude")
        monkeypatch.setattr(outside.subprocess, "run", self._run)

    def _run(self, cmd, **kw):
        self.calls.append((cmd, kw))
        sub = cmd[2]
        if sub == "get" and self.get_raises:
            raise self.get_raises
        if sub == "add-json" and self.add_raises:
            raise self.add_raises
        if sub == "add" and self.fallback_raises:
            raise self.fallback_raises
        code = {"get": self.get, "add-json": self.add, "add": self.fallback}.get(sub, 0)
        said = {"add-json": self.add_said, "add": self.fallback_said}.get(sub, "")
        return subprocess.CompletedProcess(cmd, code, stdout="", stderr=said)


def _folders(monkeypatch, tmp_path, *names):
    """Settings folders under tmp_path; the lookup answers their files."""
    paths = []
    for n in names:
        d = tmp_path / n
        d.mkdir()
        paths.append(str(d / SETTINGS))
    monkeypatch.setattr(outside, "desktop_config_paths", lambda: list(paths))
    return paths


def _connect(who):
    return client.post("/api/outside/connect", json={"client": who})


def test_claude_code_is_given_the_server_on_stdin_never_on_the_command_line(monkeypatch):
    cli = _Cli(monkeypatch)
    r = _connect("claude_code")
    assert r.status_code == 200 and r.json() == {"connected": True}
    cmd, kw = cli.calls[-1]
    assert cmd == ["/fake/claude", "mcp", "add-json", "--scope", "user", "persodub-opensource", "-"]
    assert kw["input"] == json.dumps(outside.server_entry())
    assert cli.calls[0][0] == ["/fake/claude", "mcp", "remove", "--scope", "user", "persodub-opensource"]
    assert all("PERSODUB_OUTSIDE" not in " ".join(c) for c, _ in cli.calls)
    assert all(kw["timeout"] == 30 for _, kw in cli.calls)
    # The plain name is not this app's: no call removes, adds or asks about it (owner, 2026-12-28).
    assert not [c for c, _ in cli.calls if "persodub" in c]


def test_an_entry_and_a_backup_under_the_plain_name_are_left_as_they_were(tmp_path, monkeypatch):
    # "persodub" is not this app's name (owner, 2026-12-28): whoever put that entry and that backup there finds
    # both as they left them, and this app's own entry and backup stand beside them.
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    theirs = {"command": "cmd", "args": ["/c", "C:\\Users\\someone\\.persodub\\mcp.cmd"], "env": {}}
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"mcpServers": {"persodub": theirs}}, f)
    before = open(path, "rb").read()
    with open(path + ".persodub-backup", "wb") as f:
        f.write(b"their backup\r\n")
    assert client.get("/api/outside/connect").json()["claude_desktop"] == {"installed": True, "connected": False}
    assert _connect("claude_desktop").status_code == 200
    now = json.load(open(path, encoding="utf-8"))["mcpServers"]
    assert list(now) == ["persodub", "persodub-opensource"] and now["persodub"] == theirs
    assert now["persodub-opensource"] == outside.server_entry()
    assert open(path + ".persodub-backup", "rb").read() == b"their backup\r\n"
    assert open(path + ".persodub-opensource-backup", "rb").read() == before


def test_the_server_entry_is_marked_outside_and_carries_no_app_address(monkeypatch):
    monkeypatch.delenv("PERSODUB_KIT_DIR", raising=False)
    e = outside.server_entry()
    assert e["env"]["PERSODUB_OUTSIDE"] == "1" and "PERSODUB_API" not in e["env"]
    assert e["args"] == ["-m", "app.mcp_server"] and e["command"]
    assert "PERSODUB_KIT_DIR" not in e["env"]
    assert os.path.isfile(os.path.join(e["env"]["PYTHONPATH"], "app", "mcp_server.py"))
    monkeypatch.setenv("PERSODUB_KIT_DIR", "/kit")
    assert outside.server_entry()["env"]["PERSODUB_KIT_DIR"] == "/kit"


def test_connecting_claude_code_that_is_not_installed_says_so():
    r = _connect("claude_code")
    assert r.status_code == 503 and r.json()["detail"] == "Not installed on this computer"


def test_connecting_the_desktop_app_that_is_not_installed_says_so():
    assert _connect("claude_desktop").status_code == 503


def test_an_unknown_client_is_refused():
    assert _connect("claude_web").status_code == 422


def test_the_desktop_file_keeps_the_users_other_servers_and_settings(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    original = {"theme": "dark", "mcpServers": {"b": {"command": "x"}, "persodub-opensource": {"command": "old"},
                                                "a": {"command": "y", "args": ["z"]}}, "tail": [1, 2]}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(original, f, ensure_ascii=False)
    assert _connect("claude_desktop").status_code == 200
    now = json.load(open(path, encoding="utf-8"))
    assert list(now) == ["theme", "mcpServers", "tail"] and now["tail"] == [1, 2]
    assert list(now["mcpServers"]) == ["b", "persodub-opensource", "a"]
    assert now["mcpServers"]["a"] == original["mcpServers"]["a"] and now["mcpServers"]["b"] == original["mcpServers"]["b"]
    assert now["mcpServers"]["persodub-opensource"] == outside.server_entry()


@pytest.mark.parametrize("text", ["{not json", "[1, 2]", '{"mcpServers": []}', ""])
def test_a_desktop_file_that_is_not_json_is_left_exactly_as_it_was(tmp_path, monkeypatch, text):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    with open(path, "wb") as f:
        f.write(text.encode("utf-8"))
    r = _connect("claude_desktop")
    assert r.status_code == 500
    assert r.json()["detail"] == "Claude's settings file could not be read, so nothing was changed."
    assert open(path, "rb").read() == text.encode("utf-8")
    assert os.listdir(os.path.dirname(path)) == [SETTINGS], "no backup, no leftover temp file"


def test_one_unreadable_file_among_two_leaves_both_exactly_as_they_were(tmp_path, monkeypatch):
    good, bad = _folders(monkeypatch, tmp_path, "One", "Two")
    open(good, "wb").write(b'{"mcpServers": {"x": {"command": "x"}}}')
    open(bad, "wb").write(b"{broken")
    assert _connect("claude_desktop").status_code == 500
    assert open(good, "rb").read() == b'{"mcpServers": {"x": {"command": "x"}}}'
    assert open(bad, "rb").read() == b"{broken"
    assert sorted(os.listdir(os.path.dirname(good))) == [SETTINGS]


def test_the_first_write_keeps_a_backup_and_the_second_does_not_replace_it(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    first = b'{"theme": "dark"}'
    open(path, "wb").write(first)
    assert _connect("claude_desktop").status_code == 200
    backup = path + ".persodub-opensource-backup"
    assert open(backup, "rb").read() == first
    assert _connect("claude_desktop").status_code == 200
    assert open(backup, "rb").read() == first
    assert sorted(os.listdir(os.path.dirname(path))) == [SETTINGS, SETTINGS + ".persodub-opensource-backup"]


def test_no_desktop_file_yet_is_written_fresh(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    assert _connect("claude_desktop").status_code == 200
    assert json.load(open(path, encoding="utf-8")) == {"mcpServers": {"persodub-opensource": outside.server_entry()}}
    assert os.listdir(os.path.dirname(path)) == [SETTINGS], "nothing to back up"


def test_both_windows_folders_that_exist_are_written(tmp_path, monkeypatch):
    # The plain installer build reads %APPDATA%\Claude; the Store build reads
    # %LOCALAPPDATA%\Claude-Data\claude_<publisher id> (measured on a real PC, 2026-12-05).
    roaming, local = tmp_path / "Roaming", tmp_path / "Local"
    store = local / "Claude-Data" / "claude_abc123"
    old_store = local / "Packages" / "Claude_abc123" / "LocalCache" / "Roaming" / "Claude"
    other = local / "Claude-Data" / "other_abc123"
    for d in (roaming / "Claude", store, old_store, other):
        d.mkdir(parents=True)
    monkeypatch.setattr(outside, "_system", lambda: "windows")
    monkeypatch.setattr(outside, "desktop_config_paths", _REAL_PATHS)
    monkeypatch.setenv("APPDATA", str(roaming))
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    paths = _REAL_PATHS()
    assert sorted(paths) == sorted([str(roaming / "Claude" / SETTINGS), str(store / SETTINGS)])
    assert _connect("claude_desktop").status_code == 200
    for p in paths:
        assert json.load(open(p, encoding="utf-8"))["mcpServers"]["persodub-opensource"] == outside.server_entry()
    assert not (other / SETTINGS).exists() and not (old_store / SETTINGS).exists()


@pytest.mark.parametrize("appdata,local", [("", ""), (None, None), ("", None)])
def test_an_unset_windows_folder_variable_never_becomes_a_relative_path(tmp_path, monkeypatch, appdata, local):
    (tmp_path / "Claude").mkdir()
    (tmp_path / "Claude-Data" / "claude_abc123").mkdir(parents=True)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(outside, "_system", lambda: "windows")
    for name, value in (("APPDATA", appdata), ("LOCALAPPDATA", local)):
        monkeypatch.delenv(name, raising=False) if value is None else monkeypatch.setenv(name, value)
    assert _REAL_PATHS() == []


def test_the_mac_settings_folder_is_only_counted_when_it_exists(tmp_path, monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    assert _REAL_PATHS() == []
    folder = tmp_path / "Library" / "Application Support" / "Claude"
    folder.mkdir(parents=True)
    assert _REAL_PATHS() == [str(folder / SETTINGS)]
    monkeypatch.setattr(outside, "_system", lambda: "other")
    assert _REAL_PATHS() == []


def test_status_says_installed_and_connected_for_each(tmp_path, monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    assert client.get("/api/outside/connect").json() == {
        "claude_code": {"installed": False, "connected": False},
        "claude_desktop": {"installed": False, "connected": False}, "system": "mac", "command": None}
    cli = _Cli(monkeypatch, get=0)
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    s = client.get("/api/outside/connect").json()
    assert s["claude_code"] == {"installed": True, "connected": True}
    assert s["claude_desktop"] == {"installed": True, "connected": False}, "folder there, no file yet"
    assert cli.calls[-1][0] == ["/fake/claude", "mcp", "get", "persodub-opensource"] and cli.calls[-1][1]["timeout"] == 10
    _connect("claude_desktop")
    cli.get = 1
    s = client.get("/api/outside/connect").json()
    assert s["claude_code"] == {"installed": True, "connected": False}
    assert s["claude_desktop"] == {"installed": True, "connected": True}


def test_an_entry_left_by_another_install_is_not_connected(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    stale = outside.server_entry()
    stale["command"] = "/gone/python"
    open(path, "w", encoding="utf-8").write(json.dumps({"mcpServers": {"persodub-opensource": stale}}))
    assert client.get("/api/outside/connect").json()["claude_desktop"] == {"installed": True, "connected": False}


def test_two_files_are_connected_only_when_both_are(tmp_path, monkeypatch):
    one, two = _folders(monkeypatch, tmp_path, "One", "Two")
    open(one, "w", encoding="utf-8").write(json.dumps({"mcpServers": {"persodub-opensource": outside.server_entry()}}))
    assert client.get("/api/outside/connect").json()["claude_desktop"]["connected"] is False
    open(two, "w", encoding="utf-8").write(json.dumps({"mcpServers": {"persodub-opensource": outside.server_entry()}}))
    assert client.get("/api/outside/connect").json()["claude_desktop"]["connected"] is True
    open(two, "w", encoding="utf-8").write("{broken")
    assert client.get("/api/outside/connect").json()["claude_desktop"]["connected"] is False


def test_a_cli_error_line_never_carries_the_home_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    said = "starting\nfailed to write %s/.claude.json: denied\n\n" % tmp_path
    _Cli(monkeypatch, add=1, add_said=said)
    r = _connect("claude_code")
    assert r.status_code == 500
    assert r.json()["detail"] == "failed to write ~/.claude.json: denied"
    assert str(tmp_path) not in r.text


def test_a_long_cli_error_line_is_cut_to_200_characters(monkeypatch):
    _Cli(monkeypatch, add=1, add_said="x" * 500)
    assert len(_connect("claude_code").json()["detail"]) == 200


def test_a_cli_that_does_not_answer_is_a_plain_sentence(monkeypatch):
    _Cli(monkeypatch, add_raises=subprocess.TimeoutExpired("claude", 30))
    r = _connect("claude_code")
    assert r.status_code == 500 and r.json()["detail"] == "Claude Code did not answer."


def test_the_status_call_does_not_hang_on_a_cli_that_does_not_answer(monkeypatch):
    cli = _Cli(monkeypatch, get_raises=subprocess.TimeoutExpired("claude", 10))
    assert client.get("/api/outside/connect").json()["claude_code"] == {"installed": True, "connected": False}
    assert cli.calls[-1][1]["timeout"] == 10


def test_a_failed_remove_is_ignored_and_the_add_still_runs(monkeypatch):
    cli = _Cli(monkeypatch)
    real = cli._run
    def run(cmd, **kw):
        if cmd[2] == "remove":
            cli.calls.append((cmd, kw))
            raise subprocess.TimeoutExpired("claude", 30)
        return real(cmd, **kw)
    monkeypatch.setattr(outside.subprocess, "run", run)
    assert _connect("claude_code").status_code == 200
    assert cli.calls[-1][0][2] == "add-json"


def test_the_connect_log_names_the_client_and_the_result_only(tmp_path, monkeypatch, caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    _connect("claude_desktop")
    _Cli(monkeypatch, add=1, add_said="secret trouble at %s" % tmp_path)
    _connect("claude_code")
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("OUTSIDE CONNECT")]
    assert lines == ["OUTSIDE CONNECT claude_desktop ok", "OUTSIDE CONNECT claude_code failed http=500"]
    assert "secret" not in caplog.text and str(tmp_path) not in caplog.text


def test_a_symlinked_desktop_file_stays_a_link_and_its_target_is_what_changes(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "A")
    (tmp_path / "B").mkdir()
    target = str(tmp_path / "B" / "dotfiles.json")
    original = b'{"theme": "dark", "mcpServers": {"x": {"command": "x"}}}'
    open(target, "wb").write(original)
    try:
        os.symlink(target, path)
    except OSError:   # Windows without developer mode forbids links
        pytest.skip("this system does not allow links")
    assert _connect("claude_desktop").status_code == 200
    assert os.path.islink(path) and os.path.realpath(path) == os.path.realpath(target)
    now = json.load(open(target, encoding="utf-8"))
    assert now["theme"] == "dark" and now["mcpServers"]["x"] == {"command": "x"}
    assert now["mcpServers"]["persodub-opensource"] == outside.server_entry()
    assert open(path + ".persodub-opensource-backup", "rb").read() == original
    assert sorted(os.listdir(tmp_path / "A")) == [SETTINGS, SETTINGS + ".persodub-opensource-backup"]
    assert sorted(os.listdir(tmp_path / "B")) == ["dotfiles.json"], "no temp file left"


@pytest.mark.parametrize("line", [
    "failed to write C:\\Users\\someone\\.claude.json: denied",
    "failed to write C:\\\\Users\\\\someone\\\\.claude.json: denied",
    "failed to write C:/Users/someone/.claude.json: denied",
    "failed to write c:\\users\\SOMEONE\\.claude.json: denied",
])
def test_a_windows_home_is_hidden_in_every_slash_form(monkeypatch, line):
    monkeypatch.setattr(outside.os.path, "expanduser", lambda p: "C:\\Users\\someone")
    _Cli(monkeypatch, add=1, add_said=line)
    detail = _connect("claude_code").json()["detail"]
    assert "someone" not in detail.lower() and "Users" not in detail
    assert detail.startswith("failed to write ~") and detail.endswith(".claude.json: denied")


def test_the_server_entry_carries_the_kits_bin_folder_only_when_the_backend_has_one(monkeypatch):
    # The tool server runs ffprobe by name; Claude's PATH does not hold the kit's bin folder.
    monkeypatch.delenv("PERSODUB_BIN_DIR", raising=False)
    assert "PERSODUB_BIN_DIR" not in outside.server_entry()["env"]
    monkeypatch.setenv("PERSODUB_BIN_DIR", "/kit/bin")
    assert outside.server_entry()["env"]["PERSODUB_BIN_DIR"] == "/kit/bin"


def test_the_server_entry_carries_the_installed_apps_path_only_when_the_shell_gave_one(monkeypatch):
    # The tool server opens the app from it when the app is closed; a development run has none.
    monkeypatch.delenv("PERSODUB_APP_PATH", raising=False)
    assert "PERSODUB_APP_PATH" not in outside.server_entry()["env"]
    monkeypatch.setenv("PERSODUB_APP_PATH", "")
    assert "PERSODUB_APP_PATH" not in outside.server_entry()["env"]
    monkeypatch.setenv("PERSODUB_APP_PATH", "/Applications/PersoDub.app/Contents/MacOS/PersoDub")
    assert outside.server_entry()["env"]["PERSODUB_APP_PATH"] == "/Applications/PersoDub.app/Contents/MacOS/PersoDub"


def test_an_entry_saved_without_the_bin_folder_is_not_connected_once_the_backend_has_one(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    monkeypatch.delenv("PERSODUB_BIN_DIR", raising=False)
    _connect("claude_desktop")
    assert client.get("/api/outside/connect").json()["claude_desktop"]["connected"] is True
    monkeypatch.setenv("PERSODUB_BIN_DIR", "/kit/bin")
    assert client.get("/api/outside/connect").json()["claude_desktop"]["connected"] is False
    _connect("claude_desktop")
    assert client.get("/api/outside/connect").json()["claude_desktop"]["connected"] is True


def test_a_settings_file_that_cannot_be_written_whole_leaves_no_temp_file_and_stays_as_it_was(tmp_path, monkeypatch):
    # A lone surrogate in the user's own JSON makes json.dump raise UnicodeEncodeError (a ValueError) mid-write.
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    original = b'{"note": "\\ud800", "mcpServers": {}}'
    open(path, "wb").write(original)
    r = _connect("claude_desktop")
    assert r.status_code == 500 and r.json()["detail"] == "Claude's settings file could not be saved."
    assert open(path, "rb").read() == original
    assert [n for n in os.listdir(os.path.dirname(path)) if n.endswith(".tmp")] == []


def test_a_temp_file_that_cannot_be_removed_does_not_hide_the_reason(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    open(path, "w", encoding="utf-8").write("{}")

    def replace_fails(a, b):
        raise OSError("denied")

    def unlink_fails(p):
        raise PermissionError("denied")

    monkeypatch.setattr(outside.os, "replace", replace_fails)
    monkeypatch.setattr(outside.os, "unlink", unlink_fails)
    r = _connect("claude_desktop")
    assert r.status_code == 500 and r.json()["detail"] == "Claude's settings file could not be saved."


def _fallback_argv():
    entry = outside.server_entry()
    argv = ["/fake/claude", "mcp", "add", "--scope", "user", "persodub-opensource"]
    for k, v in entry["env"].items():
        argv += ["-e", "%s=%s" % (k, v)]
    return argv + ["--", entry["command"], *entry["args"]]


def test_when_the_cli_takes_the_entry_on_stdin_the_fallback_is_never_run(monkeypatch):
    cli = _Cli(monkeypatch)
    assert _connect("claude_code").status_code == 200
    assert [c[2] for c, _ in cli.calls] == ["remove", "add-json"]


def test_an_older_cli_that_will_not_read_stdin_is_given_the_entry_as_options(monkeypatch):
    # Claude Code 2.1.322 answers "Invalid configuration" to `add-json ... -` (measured on Windows).
    cli = _Cli(monkeypatch, add=1, add_said="Invalid configuration: : Invalid input", fallback=0)
    r = _connect("claude_code")
    assert r.status_code == 200 and r.json() == {"connected": True}
    assert [c[2] for c, _ in cli.calls] == ["remove", "add-json", "add"]
    cmd, kw = cli.calls[-1]
    assert cmd == _fallback_argv() and kw["input"] is None and kw["timeout"] == 30
    assert all(('"' not in a and "{" not in a) for a in cmd)


def test_when_both_ways_are_refused_the_error_is_the_fallbacks_last_line_without_the_home_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    _Cli(monkeypatch, add=1, add_said="stdin said no", fallback=1,
         fallback_said="trying\nfailed to write %s/.claude.json: denied\n" % tmp_path)
    r = _connect("claude_code")
    assert r.status_code == 500 and r.json()["detail"] == "failed to write ~/.claude.json: denied"
    assert str(tmp_path) not in r.text


def test_a_cli_that_times_out_on_stdin_is_not_asked_again(monkeypatch):
    cli = _Cli(monkeypatch, add_raises=subprocess.TimeoutExpired("claude", 30))
    r = _connect("claude_code")
    assert r.status_code == 500 and r.json()["detail"] == "Claude Code did not answer."
    assert [c[2] for c, _ in cli.calls] == ["remove", "add-json"]


def test_a_fallback_that_times_out_says_so(monkeypatch):
    _Cli(monkeypatch, add=1, fallback_raises=subprocess.TimeoutExpired("claude", 30))
    r = _connect("claude_code")
    assert r.status_code == 500 and r.json()["detail"] == "Claude Code did not answer."


def test_an_ask_carries_the_word_of_the_cards_yes_button_in_the_apps_language(monkeypatch):
    from app import i18n
    def button(tool):
        return client.post("/api/outside/asks", json={"tool": tool, "plan": PLAN}).json()["button"]
    assert (button("queue_dub"), button("download_model")) == ("Approve", "Download")
    monkeypatch.setattr(i18n, "_language", "ko")
    assert (button("queue_dub"), button("download_model")) == ("승인", "다운로드")


def test_a_change_made_without_asking_the_app_is_logged_by_tool_name_only(caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    r = client.post("/api/outside/did", json={"tool": "edit_script_line"})
    assert r.status_code == 200
    assert [x.getMessage() for x in caplog.records if x.getMessage().startswith("OUTSIDE DID")] == ["OUTSIDE DID edit_script_line"]


def test_a_tool_that_is_not_one_of_those_is_refused_and_not_logged(caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    r = client.post("/api/outside/did", json={"tool": "get_script"})
    assert r.status_code == 422
    assert "OUTSIDE DID" not in caplog.text


def _used(tool="queue_dub", who="claude_code", ok=True, **extra):
    return client.post("/api/outside/used", json={"tool": tool, "client": who, "ok": ok, **extra})


def test_a_note_and_an_ask_from_the_desktop_apps_code_tab_keep_that_word_and_a_longer_one_is_refused():
    assert _used("get_script", "claude_desktop_code").status_code == 200
    assert _used("get_script", "claude_desktop_codex").status_code == 422
    who = {"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop_code"}
    asked = client.post("/api/outside/asks", json={"tool": "queue_dub", "plan": PLAN}, headers=who).json()["id"]
    page = client.get("/api/outside/page").json()
    assert {a["id"]: a for a in page["asks"]}[asked]["client"] == "claude_desktop_code"
    assert [u["client"] for u in page["used"]] == ["claude_desktop_code"]


def test_a_tool_call_is_logged_with_the_callers_word_and_whether_it_worked(caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    assert _used().status_code == 200 and _used("get_script", "claude_desktop", False).status_code == 200
    assert [x.getMessage() for x in caplog.records if x.getMessage().startswith("OUTSIDE TOOL")] == [
        "OUTSIDE TOOL queue_dub claude_code ok", "OUTSIDE TOOL get_script claude_desktop failed"]


def test_a_note_with_a_choice_logs_and_keeps_it_and_one_without_is_as_before(caplog):
    caplog.set_level("INFO", logger="persodub.api.outside")
    assert _used("download_model", what="qwen3").status_code == 200 and _used("get_script").status_code == 200
    assert [x.getMessage() for x in caplog.records if x.getMessage().startswith("OUTSIDE TOOL")] == [
        "OUTSIDE TOOL download_model claude_code ok qwen3", "OUTSIDE TOOL get_script claude_code ok"]
    assert client.get("/api/outside/page").json()["used"] == [
        {"tool": "download_model", "client": "claude_code", "ok": True, "what": "qwen3"},
        {"tool": "get_script", "client": "claude_code", "ok": True}]


@pytest.mark.parametrize("what", ["My Model", "a" * 33, "-x", "a b", "", 5])
def test_a_choice_that_is_not_one_short_lowercase_word_is_refused(caplog, what):
    caplog.set_level("INFO", logger="persodub.api.outside")
    assert _used("download_model", what=what).status_code == 422
    assert "OUTSIDE TOOL" not in caplog.text and client.get("/api/outside/page").json()["used"] == []


@pytest.mark.parametrize("body", [
    {"tool": "Queue Dub", "client": "claude_code", "ok": True},
    {"tool": "a" * 41, "client": "claude_code", "ok": True},
    {"tool": "queue_dub", "client": "cursor", "ok": True},
    {"tool": "queue_dub", "client": "claude_code", "ok": "yes"},
    {"tool": "queue_dub", "client": "claude_code"}])
def test_a_bad_note_is_refused_and_kept_nowhere(caplog, body):
    caplog.set_level("INFO", logger="persodub.api.outside")
    assert client.post("/api/outside/used", json=body).status_code == 422
    assert "OUTSIDE TOOL" not in caplog.text and client.get("/api/outside/page").json()["used"] == []


def test_the_page_takes_the_notes_in_order_once():
    _used("get_script"), _used("queue_dub", "other", False)
    want = [{"tool": "get_script", "client": "claude_code", "ok": True}, {"tool": "queue_dub", "client": "other", "ok": False}]
    assert client.get("/api/outside/page").json()["used"] == want
    assert client.get("/api/outside/page").json()["used"] == []


def test_only_the_last_500_notes_are_kept():
    for i in range(501):
        _used("tool_%s" % ("a" * (i % 20)))
    kept = client.get("/api/outside/page").json()["used"]
    assert len(kept) == 500 and kept[0]["tool"] == "tool_" + "a" * 1


# --- which Claude asked: kept with each ask, chat approval and report, and listed with it -------------------

WHO = {"X-PersoDub-Outside": "1", "X-PersoDub-Client": "claude_desktop"}


def test_an_ask_keeps_which_claude_posted_it_and_the_page_lists_it_only_when_there_was_one():
    asked = client.post("/api/outside/asks", json={"tool": "queue_dub", "plan": PLAN}, headers=WHO).json()["id"]
    bare = client.post("/api/outside/asks", json={"tool": "download_model", "plan": "m1"}).json()["id"]
    asks = {a["id"]: a for a in client.get("/api/outside/page").json()["asks"]}
    assert asks[asked]["client"] == "claude_desktop" and "client" not in asks[bare]


def test_a_chat_approval_keeps_which_claude_asked(monkeypatch):
    now = _clock(monkeypatch)
    _chat(monkeypatch)
    asked = client.post("/api/outside/asks", json={"tool": "queue_dub", "plan": PLAN}, headers=WHO).json()["id"]
    bare = client.post("/api/outside/asks", json={"tool": "download_model", "plan": "m1"}).json()["id"]
    now[0] += outside.CHAT_GAP + 1
    _take("queue_dub", PLAN)
    _take("download_model", "m1")
    approved = {a["id"]: a for a in client.get("/api/outside/page").json()["chat_approved"]}
    assert approved[asked]["client"] == "claude_desktop" and "client" not in approved[bare]


# --- the launcher: one fixed file, so the same one line connects any PC -------------------------------

def _launcher_env(monkeypatch, kit="/kit", python="/opt/py/python"):
    monkeypatch.setenv("PERSODUB_KIT_DIR", kit)
    monkeypatch.setenv("PERSODUB_BIN_DIR", "/kit/bin")
    monkeypatch.delenv("PERSODUB_APP_PATH", raising=False)
    monkeypatch.setattr(outside.sys, "executable", python)


def _windows(monkeypatch):
    # The oem codec exists only on Windows; the text is built the same way with a codec a Mac has.
    monkeypatch.setattr(outside, "_system", lambda: "windows")
    monkeypatch.setattr(outside, "_BATCH_CODEC", "cp437")


def _launcher_file():
    return open(outside.launcher_path(), "rb").read()


def test_the_launcher_is_one_fixed_file_under_the_home_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))   # Windows reads USERPROFILE, the others HOME
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    mac = _REAL_LAUNCHER_PATH()
    # A folder of this app's alone.
    assert os.path.basename(mac) == "mcp" and os.path.basename(os.path.dirname(mac)) == ".persodub-opensource"
    assert mac.startswith(str(tmp_path))
    monkeypatch.setattr(outside, "_system", lambda: "windows")
    assert os.path.basename(_REAL_LAUNCHER_PATH()) == "mcp.cmd"


def test_the_mac_launcher_sets_each_value_quoted_and_ends_in_exec_of_the_python(monkeypatch):
    _launcher_env(monkeypatch, kit="/kit/it's", python="/opt/it's/python")
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    lines = outside.launcher_text().split("\n")
    assert lines[0] == "#!/bin/sh" and lines[1].startswith("# PersoDub rewrites this file each time it starts")
    assert "export PERSODUB_OUTSIDE='1'" in lines and "export PERSODUB_BIN_DIR='/kit/bin'" in lines
    assert "export PERSODUB_KIT_DIR='/kit/it'\\''s'" in lines
    assert lines[-2] == "exec '/opt/it'\\''s/python' -m app.mcp_server" and lines[-1] == ""
    assert [ln for ln in lines if ln.startswith("exec")] == [lines[-2]]
    assert outside.write_launcher() is True
    if os.name == "posix":
        assert os.stat(outside.launcher_path()).st_mode & 0o777 == 0o755


@pytest.mark.skipif(os.name != "posix", reason="runs the Mac and Linux launcher with /bin/sh")
def test_the_mac_launcher_really_starts_the_python_with_the_four_values_and_the_two_arguments(tmp_path, monkeypatch):
    stub = tmp_path / "a b" / "python"   # a space in the path: the quoting is what is tested
    stub.parent.mkdir()
    stub.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\" \"$PERSODUB_OUTSIDE\" \"$PYTHONPATH\" \"$PERSODUB_KIT_DIR\" \"$PERSODUB_BIN_DIR\"\n")
    stub.chmod(0o755)
    _launcher_env(monkeypatch, kit="/kit/it's $HOME `x`", python=str(stub))
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    assert outside.write_launcher() is True
    # Popen: the file's stub hides subprocess.run behind a refusal
    with subprocess.Popen([outside.launcher_path()], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as r:
        r.out, r.err = r.communicate(timeout=20)
    want = outside._direct_entry()
    assert r.returncode == 0 and r.err == ""
    assert r.out.split("\n")[:-1] == ["-m", "app.mcp_server", "1", want["env"]["PYTHONPATH"], "/kit/it's $HOME `x`", "/kit/bin"]


def test_the_windows_launcher_is_a_batch_file_with_crlf_and_percent_signs_doubled(monkeypatch):
    _windows(monkeypatch)
    _launcher_env(monkeypatch, kit="C:\\kit\\50%", python="C:\\Py thon\\python.exe")
    text = outside.launcher_text()
    assert text.startswith("@echo off\r\nrem PersoDub rewrites this file each time it starts")
    assert 'set "PERSODUB_OUTSIDE=1"\r\n' in text and 'set "PERSODUB_KIT_DIR=C:\\kit\\50%%"\r\n' in text
    assert text.endswith('\r\n"C:\\Py thon\\python.exe" -m app.mcp_server\r\n')
    assert "\n" not in text.replace("\r\n", "")


def test_a_launcher_is_written_once_and_a_second_call_with_the_same_text_leaves_it_alone(monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    _launcher_env(monkeypatch)
    assert outside.write_launcher() is True
    first = _launcher_file()
    swaps = []
    monkeypatch.setattr(outside.os, "replace", lambda a, b: swaps.append(b))
    assert outside.write_launcher() is True and swaps == []
    assert _launcher_file() == first and first == outside.launcher_text().encode()


def test_a_changed_value_rewrites_the_launcher(monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    _launcher_env(monkeypatch)
    outside.write_launcher()
    monkeypatch.setenv("PERSODUB_KIT_DIR", "/other")
    assert outside.write_launcher() is True
    assert b"'/other'" in _launcher_file()


@pytest.mark.parametrize("windows,value", [(False, "a\nb"), (True, "a\nb"), (True, 'say "hi"'), (True, "\u65e5\u672c")])
def test_a_value_the_launcher_cannot_hold_means_no_file_and_false_with_a_log_that_names_no_path(
        tmp_path, monkeypatch, caplog, windows, value):
    _launcher_env(monkeypatch, kit=value)
    if windows:
        _windows(monkeypatch)
    else:
        monkeypatch.setattr(outside, "_system", lambda: "mac")
    with caplog.at_level("WARNING", logger="persodub.api.outside"):
        assert outside.write_launcher() is False
    assert not os.path.exists(outside.launcher_path())
    assert len([r for r in caplog.records if r.levelname == "WARNING"]) == 1
    assert str(tmp_path) not in caplog.text


def test_a_folder_that_cannot_be_made_means_false_and_no_error(tmp_path, monkeypatch):
    (tmp_path / "home").write_text("a file where the folder should go")
    assert outside.write_launcher() is False
    assert outside.server_entry() == outside._direct_entry()


def test_the_server_entry_is_the_short_one_once_the_launcher_is_there_on_a_mac(monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    assert outside.server_entry() == outside._direct_entry(), "nothing written yet"
    outside.write_launcher()
    assert outside.server_entry() == {"command": outside.launcher_path(), "args": [], "env": {}}


def test_the_server_entry_is_the_short_one_once_the_launcher_is_there_on_windows(monkeypatch):
    _windows(monkeypatch)
    outside.write_launcher()
    assert outside.server_entry() == {"command": "cmd", "args": ["/c", outside.launcher_path()], "env": {}}


def test_a_launcher_holding_other_text_is_not_used(monkeypatch):
    outside.write_launcher()
    with open(outside.launcher_path(), "ab") as f:
        f.write(b"echo changed\n")
    entry = outside.server_entry()
    assert entry == outside._direct_entry() and entry["command"] == outside.sys.executable and entry["env"]["PERSODUB_OUTSIDE"] == "1"


def test_connecting_writes_the_launcher_first_and_the_settings_hold_the_short_entry(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    assert not os.path.exists(outside.launcher_path())
    assert _connect("claude_desktop").status_code == 200
    assert os.path.isfile(outside.launcher_path())
    got = json.load(open(path, encoding="utf-8"))["mcpServers"]["persodub-opensource"]
    assert got == {"command": outside.launcher_path(), "args": [], "env": {}}


def test_connecting_still_works_with_the_direct_entry_when_the_launcher_cannot_be_written(tmp_path, monkeypatch):
    [path] = _folders(monkeypatch, tmp_path, "Claude")
    tried = []
    monkeypatch.setattr(outside, "write_launcher", lambda: tried.append(1) or False)
    assert _connect("claude_desktop").status_code == 200
    assert tried == [1], "connect tries the launcher first"
    assert json.load(open(path, encoding="utf-8"))["mcpServers"]["persodub-opensource"] == outside._direct_entry()


def test_status_gives_the_one_line_for_claude_code_only_while_the_launcher_is_in_use(monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    assert client.get("/api/outside/connect").json()["command"] is None
    outside.write_launcher()
    assert client.get("/api/outside/connect").json()["command"] == "claude mcp add --scope user persodub-opensource -- ~/.persodub-opensource/mcp"
    _windows(monkeypatch)
    assert client.get("/api/outside/connect").json()["command"] is None, "this system's launcher is not written"
    outside.write_launcher()
    assert client.get("/api/outside/connect").json()["command"] == (
        'claude mcp add --scope user persodub-opensource -- cmd /c "%s"' % outside.launcher_path())


@pytest.mark.parametrize("path", ["C:\\Users\\Jane Doe\\.persodub\\mcp.cmd", "C:\\Users\\홍길동\\.persodub\\mcp.cmd"])
def test_the_windows_line_carries_the_launchers_real_path_in_double_quotes(monkeypatch, path):
    monkeypatch.setattr(outside, "_system", lambda: "windows")
    monkeypatch.setattr(outside, "_launcher_in_use", lambda: True)
    monkeypatch.setattr(outside, "launcher_path", lambda: path)
    assert client.get("/api/outside/connect").json()["command"] == 'claude mcp add --scope user persodub-opensource -- cmd /c "%s"' % path


def test_the_backend_writes_the_launcher_at_startup_only_when_the_desktop_shell_started_it(monkeypatch):
    monkeypatch.delenv("PERSODUB_CLIENT", raising=False)
    with TestClient(app, base_url="http://127.0.0.1"):
        assert not os.path.exists(outside.launcher_path())
    monkeypatch.setenv("PERSODUB_CLIENT", "desktop")
    with TestClient(app, base_url="http://127.0.0.1"):
        assert os.path.isfile(outside.launcher_path())


def test_a_system_without_the_batch_codec_gets_false_not_an_error(monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "windows")
    monkeypatch.setattr(outside, "_BATCH_CODEC", "no-such-codec")
    assert outside.write_launcher() is False


@pytest.mark.skipif(os.name != "posix", reason="the executable bit is a Mac and Linux thing")
def test_a_launcher_that_lost_its_executable_bit_is_not_used_and_is_repaired(monkeypatch):
    monkeypatch.setattr(outside, "_system", lambda: "mac")
    outside.write_launcher()
    os.chmod(outside.launcher_path(), 0o644)
    assert outside.server_entry() == outside._direct_entry()
    assert outside.write_launcher() is True
    assert os.stat(outside.launcher_path()).st_mode & 0o777 == 0o755
    assert outside.server_entry()["command"] == outside.launcher_path()


@pytest.mark.parametrize("python", [None, ""])
def test_no_python_to_start_means_false_and_no_error(monkeypatch, python):
    monkeypatch.setattr(outside.sys, "executable", python)
    assert outside.write_launcher() is False
    assert not os.path.exists(outside.launcher_path())
