"""The inbox: things captured in a hurry, to be turned into places later."""
import re
import secrets
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from auth import current_user
from db import db, get_setting, today, upload_dir
from places import inbox_out

router = APIRouter(prefix="/api/inbox", dependencies=[Depends(current_user)])

MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_OPEN_ITEMS = 2000  # per person; a full inbox is a sign something is looping
URL_RE = re.compile(r"https?://[^\s<>\"']+", re.I)


def sniff_image(head):
    """Trust the bytes, not the filename or the declared type."""
    if head[:3] == b"\xff\xd8\xff":
        return "image/jpeg", "jpg"
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png", "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp", "webp"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif", "gif"
    if head[4:8] == b"ftyp" and head[8:12] in (b"heic", b"heix", b"mif1", b"heif", b"avif"):
        return ("image/avif", "avif") if head[8:12] == b"avif" else ("image/heic", "heic")
    return None, None


def normalise(url, title, text):
    """Apps disagree on where they put the link. Find it wherever it is."""
    url, title, text = (url or "").strip(), (title or "").strip(), (text or "").strip()
    raw = url
    if not url:
        m = URL_RE.search(text) or URL_RE.search(title)
        if m:
            raw = m.group(0)
            url = raw.rstrip(".,;)")
    if raw:
        text = text.replace(raw, "").strip(" \n\t.,;:|-")
        title = title.replace(raw, "").strip(" \n\t.,;:|-")
    if not url.lower().startswith(("http://", "https://")):
        url = ""
    if not title and text:
        title, text = text, ""
    elif text and text != title:
        title = f"{title} · {text}"
    return url[:2000], title[:300]


CLIENT_KEY = re.compile(r"^[A-Za-z0-9-]{8,64}$")


async def add_item(user_id, url="", title="", text="", words="", file: Optional[UploadFile] = None, client_key=""):
    url, title = normalise(url, title, text)
    client_key = client_key if CLIENT_KEY.match(client_key or "") else ""
    with db() as conn:
        if client_key:  # the same capture sent twice (a retry, a second tab) is stored once
            seen = conn.execute("SELECT * FROM inbox WHERE user_id=? AND client_key=?", (user_id, client_key)).fetchone()
            if seen:
                return inbox_out(seen)
        if conn.execute("SELECT COUNT(*) FROM inbox WHERE user_id=? AND done=0", (user_id,)).fetchone()[0] >= MAX_OPEN_ITEMS:
            raise HTTPException(409, "Your inbox is full. Sort or delete some items first.")
    image_name = image_type = ""
    image_size = 0
    if file is not None and file.filename is not None:
        data = await file.read(MAX_IMAGE_BYTES + 1)
        if len(data) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "Image is larger than 10 MB")
        if data:
            image_type, ext = sniff_image(data[:16])
            if not image_type:
                raise HTTPException(415, "Only images can be saved")
            image_size = len(data)
            with db() as conn:  # each person has a ceiling, set by the admin
                used = conn.execute("SELECT COALESCE(SUM(image_size),0) FROM inbox WHERE user_id=?", (user_id,)).fetchone()[0]
                cap = int(get_setting(conn, "storage_cap_mb")) * 1024 * 1024
            if used + image_size > cap:
                raise HTTPException(413, "Your image storage is full. Sort or delete some inbox images first.")
            image_name = f"{user_id}-{secrets.token_hex(16)}.{ext}"
            (upload_dir() / image_name).write_bytes(data)
    kind = "image" if image_name else "link" if url else "text"
    if kind == "text" and not (title or words.strip()):
        raise HTTPException(400, "Nothing to save")
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO inbox (user_id,kind,url,title,words,image,image_type,image_size,created,client_key) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (user_id, kind, url, title, words.strip()[:1000], image_name, image_type or "", image_size, today(), client_key),
        )
        return inbox_out(conn.execute("SELECT * FROM inbox WHERE id=?", (cur.lastrowid,)).fetchone())


def _own(conn, user, item_id):
    row = conn.execute("SELECT * FROM inbox WHERE id=? AND user_id=?", (item_id, user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "Not found")
    return row


@router.post("")
async def create(url: str = Form(""), title: str = Form(""), text: str = Form(""), words: str = Form(""),
                 client_key: str = Form(""), file: Optional[UploadFile] = File(None), user=Depends(current_user)):
    return {"item": await add_item(user["id"], url, title, text, words, file, client_key)}


class ItemPatch(BaseModel):
    words: Optional[str] = Field(default=None, max_length=1000)
    done: Optional[bool] = None


@router.patch("/{item_id}")
def update(item_id: int, body: ItemPatch, user=Depends(current_user)):
    with db() as conn:
        _own(conn, user, item_id)
        if body.words is not None:
            conn.execute("UPDATE inbox SET words=? WHERE id=?", (body.words.strip(), item_id))
        row = conn.execute("SELECT * FROM inbox WHERE id=?", (item_id,)).fetchone()
        if body.done:
            # Sorted: the places keep the link and the words, so the item and its image can go.
            conn.execute("DELETE FROM inbox WHERE id=?", (item_id,))
    if body.done and row["image"]:
        (upload_dir() / row["image"]).unlink(missing_ok=True)
    return {"item": {**inbox_out(row), "done": bool(body.done)}}


@router.delete("/{item_id}")
def delete(item_id: int, user=Depends(current_user)):
    with db() as conn:
        row = _own(conn, user, item_id)
        conn.execute("DELETE FROM inbox WHERE id=?", (item_id,))
    if row["image"]:
        (upload_dir() / row["image"]).unlink(missing_ok=True)
    return {"ok": True}


@router.get("/{item_id}/image")
def image(item_id: int, user=Depends(current_user)):
    with db() as conn:
        row = _own(conn, user, item_id)
    path = upload_dir() / row["image"] if row["image"] else None
    if not path or not path.is_file():
        raise HTTPException(404, "No image")
    return FileResponse(path, media_type=row["image_type"] or "application/octet-stream",
                        headers={"Cache-Control": "private, max-age=604800", "X-Content-Type-Options": "nosniff"})
