"""Travel: capture places in a hurry, sort them later, open a destination when you go."""
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse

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
    yield


app = FastAPI(title="Travel", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(auth.router)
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
        target = (STATIC_DIR / full_path).resolve()
        if target.is_relative_to(STATIC_DIR) and target.is_file():
            if full_path.startswith("assets/"):
                return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})
            return FileResponse(target, headers=NO_CACHE)
    if not index.is_file():
        raise HTTPException(404, "Frontend is not built")
    return FileResponse(index, headers=NO_CACHE)
