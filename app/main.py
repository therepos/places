"""Places: capture places in a hurry, sort them later, open a destination when you go."""
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from starlette.requests import cookie_parser

import admin
import auth
import inbox
import places
import transfer
from db import init_db

STATIC_DIR = Path(os.environ.get("STATIC_DIR", "/app/ui/dist")).resolve()
TILE_URL = os.environ.get("MAP_TILE_URL", "https://tile.openstreetmap.org/{z}/{x}/{y}.png")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    places.tidy_saved_cn_names()
    yield


app = FastAPI(title="Places", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(places.router)
app.include_router(inbox.router)
app.include_router(transfer.router)


def _tile_origin():
    u = urlparse(TILE_URL.replace("{s}", "*"))
    return f"{u.scheme}://{u.netloc}" if u.scheme and u.netloc else ""


CSP = "; ".join([
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    f"img-src 'self' data: blob: {_tile_origin()}".strip(), "connect-src 'self'", "worker-src 'self'",
    "manifest-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
])


MAX_BODY_BYTES = 25 * 1024 * 1024  # uploads: images and backups
MAX_JSON_BYTES = 64 * 1024         # everything else is a small JSON document
UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


class BodyTooLarge(Exception):
    pass


class Guard:
    """Runs before any request body is read.

    - Refuses writes that a browser marks as coming from another site.
    - Refuses writes from signed-out callers before their upload is parsed.
    - Caps the size of any request body, declared or streamed.
    """

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] not in UNSAFE:
            return await self.inner(scope, receive, send)
        path = scope["path"]
        headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"]}

        async def reply(status, body=b"", extra=()):
            await send({"type": "http.response.start", "status": status,
                        "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store"), *extra]})
            await send({"type": "http.response.body", "body": body})

        # Browsers label where a request came from. Only this site itself, or a direct
        # user action such as a share, may write. A sibling subdomain may not.
        if headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none") and path != "/share":
            return await reply(403, b'{"detail":"Cross-site request refused"}')
        is_upload = headers.get("content-type", "").startswith("multipart/form-data") and not path.startswith("/api/auth/")
        limit = MAX_BODY_BYTES if is_upload else MAX_JSON_BYTES
        try:
            if int(headers.get("content-length", "0")) > limit:
                return await reply(413, b'{"detail":"Request is too large"}')
        except ValueError:
            return await reply(400, b'{"detail":"Bad request"}')

        needs_user = path == "/share" or (path.startswith("/api/") and not path.startswith("/api/auth/"))
        if needs_user:
            # Same parser the routes use, so both always agree on who is signed in.
            token = cookie_parser(headers.get("cookie", "")).get(auth.COOKIE)
            if not auth.user_from_token(token):
                if path == "/share":
                    return await reply(303, extra=[(b"location", b"/")])
                return await reply(401, b'{"detail":"Not signed in"}')

        seen = 0
        over = False       # the body went past the cap
        started = False    # the app has begun its own response
        replaced = False   # we answered 413 in the app's place

        async def limited():
            nonlocal seen, over
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    over = True
                    raise BodyTooLarge()
            return message

        async def tracked(message):
            nonlocal started, replaced
            if replaced:
                return
            if over and not started:
                # Whatever error the framework made of the aborted read, the honest answer is 413.
                replaced = True
                return await reply(413, b'{"detail":"Request is too large"}')
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.inner(scope, limited, tracked)
        except BodyTooLarge:
            if not started and not replaced:
                await reply(413, b'{"detail":"Request is too large"}')


app.add_middleware(Guard)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Content-Security-Policy", CSP)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("X-Frame-Options", "DENY")
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.get("/api/config")
def config():
    return {"tiles": TILE_URL}


@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.post("/share")
async def share_fallback(request: Request, title: str = Form(""), text: str = Form(""), url: str = Form(""),
                         file: Optional[UploadFile] = File(None)):
    """Android share target. The service worker normally handles this so a capture
    works offline; this is the path when the worker is not yet in control."""
    user = auth.lookup_user(request)
    if not user:
        return RedirectResponse("/", status_code=303)
    try:
        item = await inbox.add_item(user["id"], url, title, text, "", file)
    except HTTPException:
        return RedirectResponse("/inbox", status_code=303)
    return RedirectResponse(f"/share?id={item['id']}", status_code=303)


@app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
def api_not_found(rest: str):
    return JSONResponse({"detail": "Not found"}, status_code=404)


NO_CACHE = {"Cache-Control": "no-cache"}


@app.get("/{full_path:path}")
def frontend(full_path: str):
    """Serve the built app. A request can never resolve to a file outside STATIC_DIR."""
    index = STATIC_DIR / "index.html"
    if full_path:
        try:
            target = (STATIC_DIR / full_path).resolve()
            found = target.is_relative_to(STATIC_DIR) and target.is_file()
        except (ValueError, OSError):  # for example a NUL byte in the path
            found = False
        if found:
            if full_path.startswith("assets/"):
                return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})
            return FileResponse(target, headers=NO_CACHE)
        # A missing file must not be answered with the app shell, or it would be cached as that file.
        if full_path.startswith(("assets/", "icons/")) or "." in full_path.rsplit("/", 1)[-1]:
            raise HTTPException(404, "Not found")
    if not index.is_file():
        raise HTTPException(404, "Frontend is not built")
    return FileResponse(index, headers=NO_CACHE)
