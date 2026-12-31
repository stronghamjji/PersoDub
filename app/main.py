"""The app itself: the FastAPI object, its two middlewares, the static mounts,
the page, the health check, and the routers every endpoint now lives in.

Nothing here answers an /api route any more. The endpoints moved out into
app/api/*.py over 2026-09-06, and with them went the names they needed: the
workspace folder and the job store are app/state.py's, and each router imports
what it uses from the module that owns it. That is why this file no longer
imports run_dub, the engine checks or the Perso client -- and why nothing
reads anything back off this module at call time.

The one thing left with any behaviour is the boot-time re-arm below: on
startup the store is read back off disk and jobs that were queued when the app
last closed are put back in line (app/api/dub.py's rearm_queued_jobs, which is
where the work they are queued with is built).
"""
import logging
import os
import re
import secrets
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app import codex_fetch, config, settings_env, state
from app.api import agent as agent_api
from app.api import captions as captions_api
from app.api import chain as chain_api
from app.api import clips as clips_api
from app.api import downloads as downloads_api
from app.api import dub as dub_api
from app.api import erase as erase_api
from app.api import join as join_api
from app.api import media as media_api
from app.api import misc as misc_api
from app.api import models as models_api
from app.api import outside as outside_api
from app.api import report as report_api
from app.api import results as results_api
from app.api import script as script_api
from app.api import separate as separate_api
from app.api import settings as settings_api
from app.api import thumbs as thumbs_api
from app.api import view as view_api
from app.api import voice as voice_api
from app.api._launch import CLIENTS, outside_client
from app.i18n import t
from app.logging_setup import configure_logging
from app.perso_client import APP_VERSION

log = logging.getLogger("persodub.main")
outside_log = logging.getLogger("persodub.api.outside")


@asynccontextmanager
async def lifespan(_app):
    """The app log, the settings check, and the jobs from before this launch.

    The log first, so the settings check and the restore below have somewhere
    to write. Then the settings: a value the environment got wrong (a typo in
    a .env) no longer fails at import time with a traceback -- app/config.py
    collects those and this is where they are reported, once, at ERROR.
    Reported and then passed over: app/config.py has already fallen back to
    the documented default for each one, and refusing to start over an
    optional tuning number would leave a desktop user with a window that never
    opens and no way to read the reason, which is a worse failure than a dub
    made with the default.

    The job store is a dictionary, so quitting the app used to lose every
    record even though the folders were all still there. Reading the job.json
    files back is what lets Projects reopen yesterday's work.

    On startup rather than at import: the workspace is read when the server
    actually starts, so a test that redirects it (tests/conftest.py) is not
    racing an import that already scanned the real one. Best-effort by design
    -- a workspace that isn't there yet simply restores nothing, and one bad
    file is skipped rather than taking the app down.
    """
    configure_logging()
    # The first line of every run, so a log that goes on to say nothing at all
    # still answers the first question asked of it: did the app start, and
    # which build was it?
    log.info("PersoDub %s starting up", APP_VERSION)
    for problem in config.CONFIG_ERRORS:
        log.error("Bad setting, using the default instead -- %s", problem)
    # Settings > Privacy was three switches and is one now: a kit.env that had
    # only some of them off is settled here, once. A file that cannot be read
    # or written is logged and passed over, whatever the error, for the reason
    # above -- the app must still open.
    try:
        settings_env.settle_share_usage()
    except Exception as e:
        log.warning("Could not settle the Share usage data switch (%s)", type(e).__name__)
    if os.environ.get("PERSODUB_CLIENT") == "desktop":   # the shell sets it; a test or a script must not write in the home folder
        outside_api.write_launcher()
    state.job_store.restore(state.WORKSPACE)
    dub_api.rearm_queued_jobs()
    codex_fetch.prefetch()
    log.info("Ready -- %d job(s) restored", len(state.job_store.all()))
    yield


app = FastAPI(title="PersoDub", version=APP_VERSION, lifespan=lifespan)
# GET /api/settings returns saved API key values (single-user desktop app, the
# user owns the file they live in). That makes DNS rebinding the one remote
# read path -- a hostile page whose domain re-resolves to 127.0.0.1 becomes
# same-origin with this server in the victim's browser -- and its requests
# arrive with the attacker's domain in Host, so a strict allowlist shuts it
# out. (Tests pass base_url="http://127.0.0.1" so no test-only host ships here.)
app.add_middleware(TrustedHostMiddleware,
                   allowed_hosts=["127.0.0.1", "localhost"])


@app.exception_handler(Exception)
async def unhandled_exception(request, exc):
    """The one safety net under every route.

    Without it a bug in a route reached the client as Starlette's own 500 --
    an HTML page whose body is the traceback when the server runs with
    debug on, and nothing at all when it does not. Either way the UI, which
    only ever reads {"detail": ...}, showed the user nothing it could name.

    The traceback goes to the app log (the whole point of having one) and the
    response carries a fixed sentence: an exception's text can hold a file
    path, a request or an API key, and none of that belongs on the screen.
    HTTPException never arrives here -- FastAPI keeps its own handler for it,
    so every deliberate 4xx/5xx detail in app/api/*.py is untouched.
    """
    log.exception("Unhandled error on %s %s", request.method, request.url.path, exc_info=exc)
    return JSONResponse(
        status_code=500,
        content={"detail": t("Something went wrong in {app}. Try again, and if it happens again, "
                             "quit and reopen {app}.")},
    )


# TrustedHost can't stop cross-origin WRITES: a hostile page POSTing to
# 127.0.0.1 sends Host: 127.0.0.1 (passes the allowlist) and, without CORS
# middleware, the browser withholds the response but the side effect still
# fires -- e.g. swapping in an attacker's Perso key via /api/settings.
# Browsers always attach Origin to cross-origin POSTs, so rejecting foreign
# Origins closes that; requests without Origin (our Electron UI same-origin
# GETs, curl, tests) are untouched.
def _same_origin(o, url) -> bool:
    def port(p, scheme):
        return p or (443 if scheme == "https" else 80)
    return (o.hostname in ("127.0.0.1", "localhost")
            and port(o.port, o.scheme) == port(url.port, url.scheme))


@app.middleware("http")
async def reject_cross_origin_writes(request, call_next):
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        # The port too: another program on this computer serves pages from
        # 127.0.0.1 on a port of its own, and those are not ours either.
        if origin and not _same_origin(urlparse(origin), request.url):
            return Response(t("Cross-origin requests are not allowed"), status_code=403)
        # A user's own Claude started this: a failure report carries the log's end, and nothing else says so. The path only, never the query or the body.
        if request.headers.get("x-persodub-outside") == "1" and not request.url.path.startswith("/api/outside/"):
            outside_log.info("OUTSIDE CALL %s %s", request.method, request.url.path)
    word = request.headers.get("x-persodub-client")
    token = outside_client.set(word if request.headers.get("x-persodub-outside") == "1" and word in CLIENTS else None)
    try:
        return await call_next(request)
    finally:
        outside_client.reset(token)


# Every endpoint the app answers on. The URLs are unchanged by the move; the
# list they add up to is pinned in tests/test_routes_table.py, which is what
# notices a router that quietly stops being mounted.
app.include_router(agent_api.router)
app.include_router(clips_api.router)
app.include_router(downloads_api.router)
app.include_router(dub_api.router)
app.include_router(erase_api.router)
app.include_router(join_api.router)
app.include_router(separate_api.router)
app.include_router(captions_api.router)
app.include_router(chain_api.router)
app.include_router(media_api.router)
app.include_router(misc_api.router)
app.include_router(models_api.router)
app.include_router(outside_api.router)
app.include_router(report_api.router)
app.include_router(results_api.router)
app.include_router(script_api.router)
app.include_router(settings_api.router)
app.include_router(thumbs_api.router)
app.include_router(view_api.router)
app.include_router(voice_api.router)


# The page's ES modules (ui/src/*.mjs -- the screens, the API layer, the
# formatting helpers), imported by static/index.html as /js/<name>.mjs and by
# each other as ./<name>.mjs. Served straight from ui/src rather than copied
# into static/ so there is one source of truth: the same files the node:test
# suites in ui/src cover.
#
# Every launch stamps a fresh token onto every module URL (in the page and
# inside the modules' own imports) and answers with Cache-Control: no-cache.
# Without that a browser keeps a module for days on its own heuristics, and
# the first launch after an update ran the new page against a module cached
# from the version before -- one missing export, and every button on the
# page was dead (2026-09-07). A new URL per launch cannot hit an old entry.
ASSET_TOKEN = secrets.token_hex(4)
_MODULE_DIR = os.path.join(state.APP_DIR, "ui", "src")
_MODULE_NAME = re.compile(r"^[A-Za-z0-9_-]+\.mjs$")
_MODULE_IMPORT = re.compile(r'(from\s+["\'])(\./|/js/)([A-Za-z0-9_-]+\.mjs)(["\'])')
_NO_CACHE = {"Cache-Control": "no-cache"}


def stamp_module_imports(text: str) -> str:
    """Every module import in `text` gets this launch's token as its query."""
    return _MODULE_IMPORT.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}?v={ASSET_TOKEN}{m.group(4)}", text)


@app.get("/js/{name}", include_in_schema=False)
def page_module(name: str):
    if not _MODULE_NAME.match(name):
        raise HTTPException(404, t("No such module"))
    path = os.path.join(_MODULE_DIR, name)
    if not os.path.isfile(path):
        raise HTTPException(404, t("No such module"))
    with open(path, encoding="utf-8") as f:
        text = f.read()
    return Response(stamp_module_imports(text), media_type="text/javascript; charset=utf-8",
                    headers=_NO_CACHE)


# The page's stylesheets (static/css: app.css, and agent.css for the Dub Agent
# strip), linked from static/index.html where its <style> blocks used to be.
# Uncacheable for the same reason as the modules: a sheet a browser kept from
# the version before would dress the new page's markup in the old rules. No
# token on the URL: these URLs are new, so no old entry can answer for them,
# and no-cache sends the browser back to the app every time. A name only,
# never a path.
_CSS_DIR = os.path.join(state.STATIC_DIR, "css")
_CSS_NAME = re.compile(r"^[a-z0-9-]+\.css$")


@app.get("/css/{name}", include_in_schema=False)
def page_stylesheet(name: str):
    path = os.path.join(_CSS_DIR, name)
    if not _CSS_NAME.match(name) or not os.path.isfile(path):
        raise HTTPException(404, t("No such stylesheet"))
    return FileResponse(path, media_type="text/css", headers=_NO_CACHE)


# The page's translation tables (static/i18n/ui.<code>.json, read by
# ui/src/i18n.mjs). Uncacheable like the stylesheets: a table kept from the
# version before would miss every sentence the update added. A name only.
_I18N_DIR = os.path.join(state.STATIC_DIR, "i18n")
_I18N_NAME = re.compile(r"^ui\.[a-z]{2}(-[A-Za-z]{2,4})?\.json$")   # en, ko ... zh-Hant, es-MX


@app.get("/i18n/{name}", include_in_schema=False)
def page_translations(name: str):
    path = os.path.join(_I18N_DIR, name)
    if not _I18N_NAME.match(name) or not os.path.isfile(path):
        raise HTTPException(404, t("No such table"))
    return FileResponse(path, media_type="application/json", headers=_NO_CACHE)


# Bangul's Help (static/help: a picture of each feature's screen,
# <lang>-<key>.jpg, read by ui/src/helpSheet.mjs). Served uncacheable, a name
# only, never a path, and a bare 404 for one that is not there (the window
# then shows the words alone).
_HELP_DIR = os.path.join(state.STATIC_DIR, "help")
_HELP_NAME = re.compile(r"^[a-z]{2}-[a-z]+\.jpg$")


@app.get("/help/{name}", include_in_schema=False)
def help_picture(name: str):
    path = os.path.join(_HELP_DIR, name)
    if not _HELP_NAME.match(name) or not os.path.isfile(path):
        raise HTTPException(404)
    return FileResponse(path, media_type="image/jpeg", headers=_NO_CACHE)


@app.get("/", response_class=HTMLResponse)
def index():
    """Dubbing app screen."""
    with open(os.path.join(state.STATIC_DIR, "index.html"), encoding="utf-8") as f:
        page = stamp_module_imports(f.read())
    # The logo's address is new each launch too: a profile that ran the version
    # before kept its old logo.png for days (the dark tile in Settings > About
    # after the logo went onto white, Windows 2026-12-01).
    return HTMLResponse(page.replace('src="/logo.png"', f'src="/logo.png?v={ASSET_TOKEN}"'), headers=_NO_CACHE)


@app.get("/health")
def health():
    """Health check to confirm the app is alive."""
    return {"status": "ok"}
