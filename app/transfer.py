"""Backup and restore. Always scoped to the signed-in user."""
import json

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response

import geo
from auth import current_user
from db import db, today
from places import _json, dest_out, place_out

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])
MAX_IMPORT_BYTES = 20 * 1024 * 1024


@router.get("/export")
def export(user=Depends(current_user)):
    with db() as conn:
        dests = {r["id"]: dest_out(r) for r in conn.execute("SELECT * FROM destinations WHERE user_id=?", (user["id"],))}
        places = []
        for r in conn.execute("SELECT * FROM places WHERE user_id=? ORDER BY id", (user["id"],)):
            p = place_out(r)
            p["google_place_id"] = r["google_place_id"] or ""
            p["photos"] = _json(r["photos"], [])
            p["destination"] = dests.get(r["destination_id"], {}).get("name", "")
            places.append(p)
        inbox = [dict(url=r["url"], title=r["title"], words=r["words"], created=r["created"])
                 for r in conn.execute("SELECT * FROM inbox WHERE user_id=? AND done=0", (user["id"],))]
    body = json.dumps({"version": 2, "exported": today(), "destinations": list(dests.values()),
                       "places": places, "inbox": inbox}, indent=2, ensure_ascii=False)
    return Response(content=body.encode("utf-8"), media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="travel-backup-{today()}.json"'})


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


@router.post("/import")
async def import_backup(file: UploadFile = File(...), user=Depends(current_user)):
    """Reads this app's backups, including those made before the redesign."""
    raw = await file.read(MAX_IMPORT_BYTES + 1)
    if len(raw) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Backup is larger than 20 MB")
    try:
        data = json.loads(raw)
        items = data["places"]
        assert isinstance(items, list)
    except Exception:
        raise HTTPException(400, "This is not a Travel backup file")

    uid, added, skipped, touched = user["id"], 0, 0, set()
    with db() as conn:
        for p in items:
            if not isinstance(p, dict) or not str(p.get("name", "")).strip():
                skipped += 1
                continue
            name = str(p["name"]).strip()[:200]
            gid = str(p.get("google_place_id") or "")
            lat, lng = _num(p.get("lat")), _num(p.get("lng"))
            located = lat is not None and lng is not None and (lat or lng) and p.get("located", True) \
                and -90 <= lat <= 90 and -180 <= lng <= 180
            if gid and conn.execute("SELECT 1 FROM places WHERE user_id=? AND google_place_id=?", (uid, gid)).fetchone():
                skipped += 1
                continue
            if conn.execute("SELECT 1 FROM places WHERE user_id=? AND name=? AND abs(lat-?)<0.0001 AND abs(lng-?)<0.0001",
                            (uid, name, lat or 0, lng or 0)).fetchone():
                skipped += 1
                continue
            hint = str(p.get("destination") or p.get("city") or p.get("country") or "Imported")[:80]
            dest = geo.assign(conn, uid, lat, lng, hint) if located else geo.find_or_create_by_name(conn, uid, hint)
            hours = p.get("hours") or []
            if isinstance(hours, str):
                hours = [h.strip() for h in hours.split("|") if h.strip()]
            photos = [x for x in (p.get("photos") or []) if isinstance(x, str) and x.startswith("places/")]
            src = str(p.get("source_url") or "")
            conn.execute(
                """INSERT INTO places (user_id,destination_id,located,name,lat,lng,saved,address,country,city,district,
                   local_name,local_address,photos,google_place_id,google_maps_url,phone,website,rating,rating_count,
                   price_level,hours,periods,utc_offset,place_type,note,source_url,source_title,visited,visited_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (uid, dest, 1 if located else 0, name, lat or 0 if located else 0, lng or 0 if located else 0,
                 str(p.get("saved") or today())[:10], str(p.get("address") or ""), str(p.get("country") or ""),
                 hint, str(p.get("district") or ""), str(p.get("local_name") or ""), str(p.get("local_address") or ""),
                 json.dumps(photos), gid, str(p.get("google_maps_url") or ""), str(p.get("phone") or ""),
                 str(p.get("website") or ""), _num(p.get("rating")) or 0, int(_num(p.get("rating_count")) or 0),
                 str(p.get("price_level") or ""), json.dumps(hours),
                 json.dumps(p.get("periods") if isinstance(p.get("periods"), list) else []),
                 p.get("utc_offset") if isinstance(p.get("utc_offset"), int) else None,
                 str(p.get("place_type") or ""), str(p.get("note") or p.get("notes") or "")[:4000],
                 src if src.lower().startswith(("http://", "https://")) else "", str(p.get("source_title") or "")[:300],
                 1 if p.get("visited") else 0, str(p.get("visited_at") or "")[:10]),
            )
            touched.add(dest)
            added += 1
        for dest in touched:
            geo.recentre(conn, dest)
    return {"imported": added, "skipped": skipped}
