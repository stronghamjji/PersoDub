"""A translator's unreadable answer leaves a line in the app's log before it is asked again."""
import logging

from app.text.dub_prompt import ask_with_retry


def test_a_bad_answer_is_logged_and_asked_again(caplog):
    answers = iter(["not json", '["a", "b"]'])
    with caplog.at_level(logging.WARNING, logger="persodub.translate"):
        assert ask_with_retry(lambda _prompt: next(answers), "p", 2) == ["a", "b"]
    assert [r.getMessage() for r in caplog.records] == [
        "translator's answer could not be read, try 1 of 3: "
        "Could not find a JSON array in the translation response (response length 8)"]
