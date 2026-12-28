"""Backup and restore. Always scoped to the signed-in user."""
import json
import math

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response

import geo
from auth import current_user
from db import db, today
from gplaces import PHOTO_NAME
from places import _json, _safe_url, dest_out, place_out

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
MAX_IMPORT_BYTES = 20 * 1024 * 1024
MAP_APPS = ("google", "amap", "apple")


@router.get("/export")
def export(user=Depends(current_user)):
    with db() as conn:
        # Saved routes stay behind: they refer to places by their ids on this server, which a restore does not keep.
        dests = {r["id"]: dest_out(r)
                 for r in conn.execute("SELECT * FROM destinations WHERE user_id=?", (user["id"],))}
        places = []
        for r in conn.execute("SELECT * FROM places WHERE user_id=? ORDER BY id", (user["id"],)):
            p = place_out(r)
            p.pop("parent_id", None)  # an id on this server, which a restore does not keep. Google's grouping is found again.
            p["google_place_id"] = r["google_place_id"] or ""
            p["photos"] = [n for n in _json(r["photos"], []) if isinstance(n, str) and PHOTO_NAME.match(n)]
            p["destination"] = dests.get(r["destination_id"], {}).get("name", "")
            p["filed_by_hand"] = bool(r["dest_manual"])
            places.append(p)
        inbox = [dict(url=r["url"], title=r["title"], words=r["words"], created=r["created"])
                 for r in conn.execute("SELECT * FROM inbox WHERE user_id=?", (user["id"],))]
    body = json.dumps({"version": 2, "exported": today(), "destinations": list(dests.values()),
                       "places": places, "inbox": inbox}, indent=2, ensure_ascii=False)
    return Response(content=body.encode("utf-8"), media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="places-backup-{today()}.json"'})


# ── reading a backup: trust nothing in the file ────────────
def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _text(v, limit):
    return str(v or "")[:limit] if isinstance(v, (str, int, float)) else ""


def _hours(v):
    if isinstance(v, str):
        v = [h.strip() for h in v.split("|")]
    if not isinstance(v, list):
        return []
    return [h[:160] for h in v if isinstance(h, str) and h.strip()][:14]


def _point(v):
    if not isinstance(v, dict):
        return None
    try:
        day, hour, minute = int(v.get("day")), int(v.get("hour") or 0), int(v.get("minute") or 0)
    except (TypeError, ValueError):
        return None
    return {"day": day, "hour": hour, "minute": minute} if 0 <= day <= 6 and 0 <= hour <= 23 and 0 <= minute <= 59 else None


def _periods(v):
    out = []
    for p in v[:60] if isinstance(v, list) else []:
        opens = _point(p.get("open")) if isinstance(p, dict) else None
        if not opens:
            continue
        closes = _point(p.get("close"))
        out.append({"open": opens, "close": closes} if closes else {"open": opens})
    return out


def _coords(p):
    lat, lng = _num(p.get("lat")), _num(p.get("lng"))
    ok = (lat is not None and lng is not None and (lat or lng) and p.get("located", True)
          and -90 <= lat <= 90 and -180 <= lng <= 180)
    return (lat, lng) if ok else (None, None)


@router.post("/import")
async def import_backup(file: UploadFile = File(...), user=Depends(current_user)):
    """Restores this app's backups, including those made before the redesign.
    Adds what is missing. Never overwrites or deletes."""
    raw = await file.read(MAX_IMPORT_BYTES + 1)
    if len(raw) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Backup is larger than 20 MB")
    try:
        data = json.loads(raw)
        items = data["places"]
        assert isinstance(items, list)
    except Exception:
        raise HTTPException(400, "This is not a Places backup file")

    uid, added, skipped, notes, touched, created = user["id"], 0, 0, 0, set(), set()
    with db() as conn:
        # Destinations first, so places return to the ones they were in, with the same reach.
        by_name = {}
        for d in data.get("destinations") if isinstance(data.get("destinations"), list) else []:
            name = _text(d.get("name"), 80).strip() if isinstance(d, dict) else ""
            if not name:
                continue
            row = conn.execute("SELECT id FROM destinations WHERE user_id=? AND lower(name)=lower(?)", (uid, name)).fetchone()
            if not row:
                lat, lng = _coords({**d, "located": True})
                radius = min(500.0, max(1.0, _num(d.get("radius_km")) or geo.DEFAULT_RADIUS_KM))
                app = d.get("maps_app") if d.get("maps_app") in MAP_APPS else ""
                cur = conn.execute(
                    "INSERT INTO destinations (user_id,name,lat,lng,radius_km,maps_app,country,created) VALUES (?,?,?,?,?,?,?,?)",
                    (uid, name, lat, lng, radius, app, _text(d.get("country"), 60).strip(), today()))
                created.add(cur.lastrowid)
            by_name[name.lower()] = row["id"] if row else cur.lastrowid

        for p in items:
            name = _text(p.get("name"), 200).strip() if isinstance(p, dict) else ""
            if not name:
                skipped += 1
                continue
            gid = _text(p.get("google_place_id"), 300)
            lat, lng = _coords(p)
            located = lat is not None
            if gid and conn.execute("SELECT 1 FROM places WHERE user_id=? AND google_place_id=?", (uid, gid)).fetchone():
                skipped += 1
                continue
            if conn.execute("SELECT 1 FROM places WHERE user_id=? AND name=? AND abs(lat-?)<0.0001 AND abs(lng-?)<0.0001",
                            (uid, name, lat or 0, lng or 0)).fetchone():
                skipped += 1
                continue

            named = _text(p.get("destination"), 80).strip()
            hint = named or _text(p.get("city"), 80) or _text(p.get("country"), 80) or "Imported"
            if named.lower() in by_name:
                dest, manual = by_name[named.lower()], 1 if p.get("filed_by_hand") else 0
            elif located:
                dest, manual = geo.assign(conn, uid, lat, lng, hint, country=_text(p.get("country"), 80)), 0
            else:
                dest, manual = geo.find_or_create_by_name(conn, uid, hint), 0

            photos = [x for x in (p.get("photos") if isinstance(p.get("photos"), list) else [])
                      if isinstance(x, str) and PHOTO_NAME.match(x)][:8]
            offset = p.get("utc_offset")
            conn.execute(
                """INSERT INTO places (user_id,destination_id,dest_manual,located,name,lat,lng,saved,address,country,city,
                   district,local_name,local_address,photos,google_place_id,google_maps_url,phone,website,rating,
                   rating_count,price_level,hours,periods,utc_offset,place_type,note,source_url,source_title,visited,visited_at,
                   favorite)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (uid, dest, manual, 1 if located else 0, name, lat or 0, lng or 0,
                 _text(p.get("saved"), 10) or today(), _text(p.get("address"), 400), _text(p.get("country"), 80),
                 hint, _text(p.get("district"), 120), _text(p.get("local_name"), 200), _text(p.get("local_address"), 400),
                 json.dumps(photos), gid, _safe_url(p.get("google_maps_url")), _text(p.get("phone"), 60),
                 _safe_url(p.get("website")), _num(p.get("rating")) or 0, int(_num(p.get("rating_count")) or 0),
                 _text(p.get("price_level"), 8), json.dumps(_hours(p.get("hours"))), json.dumps(_periods(p.get("periods"))),
                 offset if isinstance(offset, int) and -900 <= offset <= 900 else None,
                 _text(p.get("place_type"), 120), _text(p.get("note") or p.get("notes"), 4000),
                 _safe_url(p.get("source_url")), _text(p.get("source_title"), 300),
                 1 if p.get("visited") else 0, _text(p.get("visited_at"), 10), 1 if p.get("favorite") is True else 0),
            )
            touched.add(dest)
            added += 1

        for dest in touched:
            geo.recentre(conn, dest)
        for dest in created - touched:  # everything in it was already here
            if not conn.execute("SELECT 1 FROM places WHERE destination_id=? LIMIT 1", (dest,)).fetchone():
                conn.execute("DELETE FROM destinations WHERE id=?", (dest,))

        # Unsorted captures. Images are not part of a backup.
        for i in data.get("inbox") if isinstance(data.get("inbox"), list) else []:
            if not isinstance(i, dict):
                continue
            url, title, words = _safe_url(i.get("url")), _text(i.get("title"), 300), _text(i.get("words"), 1000)
            if not (url or title or words):
                continue
            if conn.execute("SELECT 1 FROM inbox WHERE user_id=? AND url=? AND title=? AND words=?",
                            (uid, url, title, words)).fetchone():
                continue
            conn.execute("INSERT INTO inbox (user_id,kind,url,title,words,created) VALUES (?,?,?,?,?,?)",
                         (uid, "link" if url else "text", url, title, words, _text(i.get("created"), 10) or today()))
            notes += 1
    return {"imported": added, "skipped": skipped, "inbox": notes}
