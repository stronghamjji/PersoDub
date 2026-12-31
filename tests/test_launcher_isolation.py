"""The suite never writes the launcher under the real home folder, even when it is started from a process the app
started (which carries PERSODUB_CLIENT=desktop): the backend's real startup runs in a few tests."""
import os
import subprocess
import sys


def test_a_suite_started_by_the_app_writes_nothing_in_the_home_folder(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    env = {**os.environ,   # HOME for Mac and Linux, USERPROFILE for Windows: the home folder is whichever the system reads
           "PERSODUB_CLIENT": "desktop", "HOME": str(home), "USERPROFILE": str(home)}
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    # A test that enters the real startup, in a pytest of its own, with a temp folder as its home.
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider",
                        "tests/test_config_errors.py::test_the_app_still_starts_on_a_bad_setting"],
                       cwd=root, env=env, capture_output=True, text=True, timeout=120)
    assert "1 passed" in r.stdout, r.stdout[-500:]
    assert not [n for n in os.listdir(home) if n.startswith(".persodub")]
