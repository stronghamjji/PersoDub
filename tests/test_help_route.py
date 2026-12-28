"""Bangul's Help shows a picture of each feature's screen (static/help,
<lang>-<key>.jpg, read by ui/src/helpSheet.mjs), served by name only
(app/main.py), so it is there with no network at all. A picture that is not
there is a bare 404: the window then shows the words alone."""
from fastapi.testclient import TestClient

import app.main
from app.main import app as the_app

client = TestClient(the_app, base_url="http://127.0.0.1")


def test_a_picture_is_served_uncacheable_by_its_name(tmp_path, monkeypatch):
    (tmp_path / "ko-start.jpg").write_bytes(b"\xff\xd8 a picture")
    monkeypatch.setattr(app.main, "_HELP_DIR", str(tmp_path))
    r = client.get("/help/ko-start.jpg")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/jpeg"
    assert r.headers["cache-control"] == "no-cache"
    assert r.content == b"\xff\xd8 a picture"
    assert client.get("/help/en-start.jpg").status_code == 404


def test_only_a_picture_s_own_name_is_answered(tmp_path, monkeypatch):
    (tmp_path / "ko-start.jpg").write_bytes(b"x")
    monkeypatch.setattr(app.main, "_HELP_DIR", str(tmp_path))
    for name in ("ko-start.png", "KO-start.jpg", "ko-Start.jpg", "ko-start.jpg.bak", "kor-start.jpg", "ko-1.jpg",
                 "..%2Fmascot.png", "..%2F..%2Fapp%2Fmain.py", "%2Fetc%2Fpasswd", "ko-start.jpg%0A"):
        assert client.get(f"/help/{name}").status_code == 404, name
