"""A failure must not vanish: an `except` that neither raises nor logs is counted per file, and the count may not grow.

New one that swallows: put a log line in it, or, when swallowing is right (a best-effort cleanup), raise the number
in tests/swallow_allowlist.json and say why in the code beside it. A count that went down must be lowered here too.
"""
import ast
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
ALLOWED = json.loads((pathlib.Path(__file__).parent / "swallow_allowlist.json").read_text(encoding="utf-8"))
LOG_METHODS = {"debug", "info", "warning", "warn", "error", "exception", "critical", "log", "trace", "append_log", "print_exc"}
LOG_FUNCTIONS = {"log", "trace", "print", "_log", "logger"}


def _calls_log(handler: ast.ExceptHandler) -> bool:
    for node in ast.walk(handler):
        if isinstance(node, ast.Call):
            f = node.func
            if (isinstance(f, ast.Attribute) and f.attr in LOG_METHODS) or (isinstance(f, ast.Name) and f.id in LOG_FUNCTIONS):
                return True
    return False


def _raises(handler: ast.ExceptHandler, kind=None) -> bool:
    return any(isinstance(n, ast.Raise) and (kind is None or _raises_http(n)) for n in ast.walk(handler))


def _raises_http(node: ast.Raise) -> bool:
    call = node.exc
    return isinstance(call, ast.Call) and getattr(call.func, "id", getattr(call.func, "attr", "")) == "HTTPException"


def _count(paths, rule) -> dict:
    out = {}
    for path in paths:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        n = sum(1 for h in ast.walk(tree) if isinstance(h, ast.ExceptHandler) and rule(h))
        if n:
            out[path.relative_to(ROOT).as_posix()] = n
    return out


def _swallows(h):
    return not _raises(h) and not _calls_log(h)


def _turns_into_http_error_unlogged(h):
    return _raises(h, "http") and not _calls_log(h)


def _check(found: dict, allowed: dict, what: str):
    grew = {f: (n, allowed.get(f, 0)) for f, n in found.items() if n > allowed.get(f, 0)}
    shrank = {f: (found.get(f, 0), n) for f, n in allowed.items() if found.get(f, 0) < n}
    assert not grew, ("%s that is new: log in it, or if it may stay quiet raise its number in tests/swallow_allowlist.json "
                      "(now, allowed): %s" % (what, grew))
    assert not shrank, "%s fewer than the allow list says: lower the numbers in tests/swallow_allowlist.json (now, listed): %s" % (what, shrank)


def test_no_except_in_app_swallows_a_failure_unlogged():
    _check(_count(sorted((ROOT / "app").rglob("*.py")), _swallows), ALLOWED["swallowed"], "An except that neither raises nor logs")


def test_no_api_except_turns_a_failure_into_an_http_error_unlogged():
    _check(_count(sorted((ROOT / "app" / "api").glob("*.py")), _turns_into_http_error_unlogged), ALLOWED["http_error_unlogged"],
           "An except that raises HTTPException with no log")
