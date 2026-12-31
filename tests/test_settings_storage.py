"""GET /api/settings/storage: how much the finished projects take on this
computer, for Home's "Saved on this computer" line (owner, 2026-11-26)."""
import os

from fastapi.testclient import TestClient

from app import main, state

client = TestClient(main.app, base_url="http://127.0.0.1")


def test_storage_counts_every_file_under_the_workspace(monkeypatch, tmp_path):
    monkeypatch.setattr(state, "WORKSPACE", str(tmp_path))
    (tmp_path / "2026-11-26" / "job-a").mkdir(parents=True)
    (tmp_path / "2026-11-26" / "job-a" / "out.mp4").write_bytes(b"x" * 1500)
    (tmp_path / "loose.json").write_bytes(b"y" * 500)
    r = client.get("/api/settings/storage")
    assert r.status_code == 200
    assert r.json() == {"bytes": 2000}


def test_storage_of_a_workspace_not_made_yet_is_nothing(monkeypatch, tmp_path):
    monkeypatch.setattr(state, "WORKSPACE", os.path.join(str(tmp_path), "not-yet"))
    assert client.get("/api/settings/storage").json() == {"bytes": 0}
