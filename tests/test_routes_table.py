# -*- coding: utf-8 -*-
"""Every route the app answers on, and the methods it answers with.

Endpoints moved out of app/main.py into app/api/*.py routers. A router that
stops being mounted -- a deleted include_router line, a bad import swallowed
somewhere, a prefix typed twice -- takes its whole area of the app with it, and
every unit test around it still passes, because the tests call the handlers,
not the app. This is the one check that notices.

Methods, not just paths: this used to compare `app.openapi()["paths"]`, which
is blind twice over. A route that loses one of its methods keeps its path, so
dropping PUT from /api/dub/jobs/{jid}/subtitle_style would not have shown up
here at all; and a route declared include_in_schema=False is not in the schema
in the first place, which is exactly what HEAD /api/dub/result/{jid}/srt is.
Walking app.routes sees both.

The walk recurses because this FastAPI keeps an included router as a single
wrapper object in app.routes (the routes themselves hang off its
original_router) rather than flattening them in.

FastAPI's own /docs, /redoc and /openapi.json are in the list too. They are
routes the app serves, and pinning them costs nothing but a line each; the
alternative is a filter with a rule nobody can check.

Update the list on purpose when you add or move a route: a router that
silently fails to mount shows up here, and so does a route that quietly
changed its path or lost a method.
"""
from starlette.routing import Route

import app.main

ROUTES = [
    ('DELETE', '/api/dub/jobs/{jid}/join/video'),
    ('DELETE', '/api/dub/jobs/{jid}/workspace'),
    ('DELETE', '/api/models/{mid}'),
    ('GET', '/'),
    ('GET', '/api/agent/login/progress'),
    ('GET', '/api/agent/status'),
    ('GET', '/api/downloads'),
    ('GET', '/api/downloads/{did}'),
    ('GET', '/api/downloads/{did}/video'),
    ('GET', '/api/dub/jobs'),
    ('GET', '/api/dub/jobs/{jid}'),
    ('GET', '/api/dub/jobs/{jid}/join'),   # a video brought into an audio project (app/api/join.py)
    ('GET', '/api/dub/jobs/{jid}/join/video'),
    ('GET', '/api/dub/jobs/{jid}/perso/edit'),
    ('GET', '/api/dub/jobs/{jid}/script'),
    ('GET', '/api/dub/jobs/{jid}/script.xlsx'),   # the script as Perso's spreadsheet (app/api/script.py)
    ('GET', '/api/dub/jobs/{jid}/script/stamp'),
    ('GET', '/api/dub/jobs/{jid}/script/{line}/audio'),
    ('GET', '/api/dub/jobs/{jid}/subtitle_style'),
    ('GET', '/api/dub/jobs/{jid}/thumb'),
    ('GET', '/api/dub/jobs/{jid}/view'),   # the ratio the player was left on (app/api/view.py)
    ('GET', '/api/dub/result/{jid}'),
    ('GET', '/api/dub/result/{jid}/audio'),
    ('GET', '/api/dub/result/{jid}/joined'),
    ('GET', '/api/dub/result/{jid}/original'),
    ('GET', '/api/dub/result/{jid}/srt'),
    ('GET', '/api/dub/result/{jid}/stem/{which}'),
    ('GET', '/api/dub/result/{jid}/stems'),
    ('GET', '/api/dub/result/{jid}/subtitle_preview'),
    ('GET', '/api/dub/result/{jid}/subtitled'),
    ('GET', '/api/engines'),
    ('GET', '/api/erase/{jid}'),
    ('GET', '/api/erase/{jid}/original'),
    ('GET', '/api/erase/{jid}/video'),
    ('GET', '/api/languages'),
    ('GET', '/api/media/{kind}/{ident}/filmstrip'),   # the timeline's film strip (app/api/media.py)
    ('GET', '/api/media/{kind}/{ident}/waveform'),
    ('GET', '/api/models'),
    ('GET', '/api/outside/connect'),
    ('GET', '/api/outside/packs/{pid}'),
    ('GET', '/api/outside/page'),
    ('GET', '/api/outside/screen'),
    ('GET', '/api/perso/spaces'),
    ('GET', '/api/report/bundle'),
    ('GET', '/api/separate/{jid}'),
    ('GET', '/api/separate/{jid}/waveform/{which}'),
    ('GET', '/api/settings'),
    ('GET', '/api/settings/storage'),
    ('GET', '/api/setup'),
    ('GET', '/api/subtitles/estimate'),
    ('GET', '/api/tts/engines'),
    ('GET', '/api/voice/models'),
    ('GET', '/api/voice/perso/voices'),
    ('GET', '/api/voice/{jid}'),
    ('GET', '/api/voice/{jid}/audio'),
    ('GET', '/api/voice/{jid}/lines/{n}/audio'),
    ('GET', '/api/voice/{jid}/video'),
    ('GET', '/api/whats-new'),
    ('GET', '/css/{name}'),   # the page's stylesheets, uncacheable (app/main.py)
    ('GET', '/docs'),
    ('GET', '/docs/oauth2-redirect'),
    ('GET', '/fonts/{name}'),   # the interface's bundled fonts (app/api/misc.py)
    ('GET', '/health'),
    ('GET', '/help/{name}'),   # Bangul's Help: its pictures, uncacheable (app/main.py)
    ('GET', '/i18n/{name}'),   # the page's translation tables, uncacheable (app/main.py)
    ('GET', '/js/{name}'),   # the page's ES modules, token-stamped and uncacheable (app/main.py)
    ('GET', '/logo.png'),
    ('GET', '/mascot.png'),
    ('GET', '/openapi.json'),
    ('GET', '/perso-dubbing.svg'),
    ('GET', '/redoc'),
    ('HEAD', '/api/dub/result/{jid}/srt'),
    ('HEAD', '/docs'),
    ('HEAD', '/docs/oauth2-redirect'),
    ('HEAD', '/openapi.json'),
    ('HEAD', '/redoc'),
    ('POST', '/api/agent/chat'),
    ('POST', '/api/agent/login'),
    ('POST', '/api/agent/login/cancel'),
    ('POST', '/api/agent/stop'),
    ('POST', '/api/captions/import'),
    ('POST', '/api/clips/cut'),
    ('POST', '/api/downloads'),
    ('POST', '/api/downloads/upload'),
    ('POST', '/api/downloads/{did}/hold'),
    ('POST', '/api/downloads/{did}/save'),
    ('POST', '/api/dub/jobs/{jid}/again'),
    ('POST', '/api/dub/jobs/{jid}/cancel'),
    ('POST', '/api/dub/jobs/{jid}/join/video'),
    ('POST', '/api/dub/jobs/{jid}/perso/materialize'),
    ('POST', '/api/dub/jobs/{jid}/perso/proofread'),
    ('POST', '/api/dub/jobs/{jid}/perso/script/{line}/fit'),
    ('POST', '/api/dub/jobs/{jid}/perso/script/{line}/reset'),
    ('POST', '/api/dub/jobs/{jid}/perso/script/{line}/voice'),
    ('POST', '/api/dub/jobs/{jid}/perso/speaker'),
    ('POST', '/api/dub/jobs/{jid}/redub'),
    ('POST', '/api/dub/jobs/{jid}/resume'),
    ('POST', '/api/dub/jobs/{jid}/retranslate'),
    ('POST', '/api/dub/jobs/{jid}/retry'),
    ('POST', '/api/dub/jobs/{jid}/script/{line}'),
    ('POST', '/api/dub/jobs/{jid}/script/{line}/noted'),
    ('POST', '/api/dub/jobs/{jid}/script/{line}/revert'),
    ('POST', '/api/dub/jobs/{jid}/script/{line}/voice'),
    ('POST', '/api/dub/jobs/{jid}/title'),
    ('POST', '/api/dub/jobs/{jid}/voices/all'),
    ('POST', '/api/dub/jobs/{jid}/voices/stale'),
    ('POST', '/api/dub/start'),
    ('POST', '/api/erase'),
    ('POST', '/api/erase/suggest'),
    ('POST', '/api/erase/{jid}/dub'),
    ('POST', '/api/erase/{jid}/retry'),
    ('POST', '/api/erase/{jid}/save'),
    ('POST', '/api/jobs/{jid}/continue'),
    ('POST', '/api/models/{mid}/cancel'),
    ('POST', '/api/models/{mid}/download'),
    ('POST', '/api/outside/asks'),
    ('POST', '/api/outside/asks/take'),
    ('POST', '/api/outside/asks/withdraw'),
    ('POST', '/api/outside/asks/{aid}/answer'),
    ('POST', '/api/outside/connect'),
    ('POST', '/api/outside/did'),
    ('POST', '/api/outside/packs'),
    ('POST', '/api/outside/packs/{pid}/result'),
    ('POST', '/api/outside/used'),
    ('POST', '/api/perso/spaces/preview'),
    ('POST', '/api/separate'),
    ('POST', '/api/separate/{jid}/open'),
    ('POST', '/api/separate/{jid}/retry'),
    ('POST', '/api/settings'),
    ('POST', '/api/settings/reveal-output'),
    ('POST', '/api/setup'),
    ('POST', '/api/source/probe'),
    ('POST', '/api/subtitles/burn'),
    ('POST', '/api/subtitles/extract'),
    ('POST', '/api/translate'),
    ('POST', '/api/tts/say'),
    ('POST', '/api/voice'),
    ('POST', '/api/voice/perso/quote'),
    ('POST', '/api/voice/preview'),
    ('POST', '/api/voice/script-file'),
    ('POST', '/api/voice/{jid}/lines/{n}/make'),
    ('POST', '/api/voice/{jid}/make'),
    ('POST', '/api/voice/{jid}/place'),
    ('POST', '/api/voice/{jid}/save'),
    ('POST', '/api/voice/{jid}/video'),
    ('PUT', '/api/dub/jobs/{jid}/join'),
    ('PUT', '/api/dub/jobs/{jid}/subtitle_style'),
    ('PUT', '/api/dub/jobs/{jid}/view'),
    ('PUT', '/api/voice/{jid}/lines/{n}'),
    ('PUT', '/api/voice/{jid}/lines/{n}/length'),
    ('PUT', '/api/voice/{jid}/lines/{n}/start'),
    ('PUT', '/api/voice/{jid}/mood'),
    ('PUT', '/api/voice/{jid}/speed'),
    ('PUT', '/api/voice/{jid}/voice'),
]


def _method_and_path(routes):
    """(method, path) for every route reachable from `routes`, routers included.

    OPTIONS-only and websocket routes have no `methods`; a Mount would have no
    methods either and is not a route table entry. The app mounts no file
    servers: the page's modules and stylesheets are the routes /js/{name} and
    /css/{name} (app/main.py), listed above.
    """
    for route in routes:
        included = getattr(route, "original_router", None)
        if included is not None:
            yield from _method_and_path(included.routes)
        elif isinstance(route, Route) and route.methods:
            for method in route.methods:
                yield (method, route.path)


def test_the_app_serves_exactly_these_routes():
    assert sorted(set(_method_and_path(app.main.app.routes))) == ROUTES


def test_the_srt_route_answers_head_even_though_it_is_not_in_the_schema():
    """The one route the old paths-only table structurally could not see."""
    assert ('HEAD', '/api/dub/result/{jid}/srt') in ROUTES
    assert '/api/dub/result/{jid}/srt' in app.main.app.openapi()["paths"]
