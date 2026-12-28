"""Destinations, places, search and photos. Everything is scoped to the signed-in user."""
import json
from typing import Optional
from xml.sax.saxutils import escape

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

import auth
import geo
import gplaces
from auth import current_user
from db import db, today

router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


# ── serialisers ────────────────────────────────────────────
def _json(value, fallback):
    try:
        out = json.loads(value) if value else fallback
        return out if isinstance(out, type(fallback)) else fallback
    except ValueError:
        return fallback


def place_out(r):
    hours = r["hours"] or ""
    if hours.startswith("["):
        hours_list = _json(hours, [])
    else:  # legacy rows stored "Mon: ... | Tue: ..."
        hours_list = [h.strip() for h in hours.split("|") if h.strip()]
    return {
        "id": r["id"], "destination_id": r["destination_id"], "name": r["name"],
        "local_name": r["local_name"] or "", "address": r["address"] or "", "local_address": r["local_address"] or "",
        "district": r["district"] or "", "country": r["country"] or "",
        "lat": r["lat"], "lng": r["lng"], "located": bool(r["located"]),
        "place_type": r["place_type"] or "", "types": _json(r["types"], []), "parent_id": r["parent_id"],
        "rating": r["rating"] or 0, "rating_count": r["rating_count"] or 0,
        "price_level": r["price_level"] or "", "hours": hours_list, "periods": _json(r["periods"], []),
        "utc_offset": r["utc_offset"], "phone": r["phone"] or "", "website": r["website"] or "",
        "google_maps_url": r["google_maps_url"] or "", "has_google": bool(r["google_place_id"]),
        "photo_count": len(_json(r["photos"], [])),
        "note": r["note"] or "", "source_url": r["source_url"] or "", "source_title": r["source_title"] or "",
        "visited": bool(r["visited"]), "visited_at": r["visited_at"] or "", "saved": r["saved"] or "",
        "favorite": bool(r["favorite"]),
    }


def dest_out(r):
    return {
        "id": r["id"], "name": r["name"], "lat": r["lat"], "lng": r["lng"],
        "radius_km": r["radius_km"], "maps_app": r["maps_app"] or "",
        # Only what the person set by hand. Otherwise the screens take the country from the places inside.
        "country": r["country"] or "",
    }


def route_out(r):
    """A saved route: {"ids": [place ids in order], "start": "me", "point" or a place id,
    "here": {lat, lng} for "me" and "point", "label": the name of a "point"}, with its name and the day it was
    finished. The destinations it runs through are those of its places."""
    return {"id": r["id"], "name": r["name"], "done": r["done"] or "", **_json(r["plan"], {})}


def inbox_out(r):
    return {
        "id": r["id"], "kind": r["kind"], "url": r["url"] or "", "title": r["title"] or "",
        "words": r["words"] or "", "has_image": bool(r["image"]), "done": bool(r["done"]), "created": r["created"],
    }


def _own_place(conn, user, place_id):
    row = conn.execute("SELECT * FROM places WHERE id=? AND user_id=?", (place_id, user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "Place not found")
    return row


def _own_dest(conn, user, dest_id):
    row = conn.execute("SELECT * FROM destinations WHERE id=? AND user_id=?", (dest_id, user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "Destination not found")
    return row


def _tidy_groups(conn, user_id):
    """Keep grouping sound after places are saved, moved or deleted, and group what Google says belongs together.

    A place is shown under one other place in the same destination, one level deep.
    """
    # A group does not reach across destinations, and does not outlive the place at its head.
    conn.execute(
        """UPDATE places SET parent_id=NULL, parent_manual=0 WHERE user_id=? AND parent_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM places p WHERE p.id=places.parent_id AND p.user_id=places.user_id AND p.destination_id=places.destination_id)""",
        (user_id,))
    rows = conn.execute("SELECT id, destination_id, google_place_id, parent_id, parent_manual, containing FROM places WHERE user_id=?", (user_id,)).fetchall()
    by_google = {(r["destination_id"], r["google_place_id"]): r["id"] for r in rows if r["google_place_id"]}
    parent = {r["id"]: r["parent_id"] for r in rows}
    heads = {pid for pid in parent.values() if pid}
    for r in rows:
        if r["parent_id"] or r["parent_manual"] or r["id"] in heads:
            continue  # already grouped, decided by hand, or itself the head of a group
        for gid in _json(r["containing"], []):
            head = by_google.get((r["destination_id"], gid))
            if head and head != r["id"] and not parent.get(head):
                conn.execute("UPDATE places SET parent_id=? WHERE id=?", (head, r["id"]))
                parent[r["id"]] = head
                heads.add(head)
                break


def _drop_dest(conn, dest_id):
    """Delete an empty destination. A route kept there that still has a place elsewhere moves to it first;
    one with no place left goes with the destination."""
    for r in conn.execute("SELECT id, user_id, plan FROM saved_routes WHERE destination_id=?", (dest_id,)).fetchall():
        homes = {p["id"]: p["destination_id"] for p in conn.execute("SELECT id, destination_id FROM places WHERE user_id=?", (r["user_id"],))}
        home = next((homes[i] for i in _json(r["plan"], {}).get("ids", []) if homes.get(i) not in (None, dest_id)), None)
        if home:
            conn.execute("UPDATE saved_routes SET destination_id=? WHERE id=?", (home, r["id"]))
    conn.execute("DELETE FROM destinations WHERE id=?", (dest_id,))


def _drop_if_empty(conn, dest_id):
    if dest_id and not conn.execute("SELECT 1 FROM places WHERE destination_id=? LIMIT 1", (dest_id,)).fetchone():
        _drop_dest(conn, dest_id)


# ── everything the app needs, in one call ──────────────────
@router.get("/state")
def state(user=Depends(current_user)):
    with db() as conn:
        uid = user["id"]
        return {
            "destinations": [dest_out(r) for r in conn.execute(
                "SELECT * FROM destinations WHERE user_id=? ORDER BY id DESC", (uid,))],
            "places": [place_out(r) for r in conn.execute(
                "SELECT * FROM places WHERE user_id=? ORDER BY id DESC", (uid,))],
            "inbox": [inbox_out(r) for r in conn.execute(
                "SELECT * FROM inbox WHERE user_id=? AND done=0 ORDER BY id DESC", (uid,))],
            "routes": [route_out(r) for r in conn.execute(
                "SELECT * FROM saved_routes WHERE user_id=? ORDER BY id", (uid,))],
        }


# ── search and link resolving ──────────────────────────────
def _with_preview(conn, user, results):
    for r in results:
        saved = conn.execute(
            "SELECT id FROM places WHERE user_id=? AND google_place_id=? AND google_place_id!=''",
            (user["id"], r["google_place_id"]),
        ).fetchone()
        r["saved_id"] = saved["id"] if saved else None
        r["joins"] = geo.preview(conn, user["id"], r["lat"], r["lng"], r["hint"], r.get("country", ""))
    return results


@router.get("/search")
async def search(q: str = Query(min_length=2, max_length=200), lat: Optional[float] = None,
                 lng: Optional[float] = None, user=Depends(current_user)):
    near = (lat, lng) if lat is not None and lng is not None else None
    try:
        results = await gplaces.search_text(q, near, key=auth.google_key_for(user))
    except gplaces.GoogleError as e:
        raise HTTPException(503, str(e))
    with db() as conn:
        return {"results": _with_preview(conn, user, results)}


class LinkIn(BaseModel):
    url: str = Field(max_length=2000)


@router.post("/resolve-link")
async def resolve_link(body: LinkIn, user=Depends(current_user)):
    """Turn a Google Maps link into a name and coordinates. Other links are not fetched."""
    if not gplaces.is_maps_url(body.url):
        return {"kind": "other"}
    full = await gplaces.expand_maps_url(body.url)
    if not full:
        return {"kind": "maps", "name": "", "lat": None, "lng": None, "url": body.url}
    parsed = gplaces.parse_maps_url(full)
    out = {"kind": "maps", **parsed, "url": body.url}
    with db() as conn:
        if parsed["lat"] is not None:
            # A new destination is named after the area, never after the place itself.
            area = gplaces.guess_area_name(parsed["name"]) if "," in parsed["name"] else ""
            out["joins"] = geo.preview(conn, user["id"], parsed["lat"], parsed["lng"], area)
        elif parsed["near_lat"] is not None:
            # A phone link: no exact position, but enough to say which destination it belongs to.
            guess = gplaces.guess_area_name(parsed["name"])
            out["joins"] = {**geo.preview(conn, user["id"], parsed["near_lat"], parsed["near_lng"], guess), "km": None}
    return out


# ── places ─────────────────────────────────────────────────
class PlaceIn(BaseModel):
    google_place_id: str = Field(default="", max_length=300)
    name: str = Field(default="", max_length=200)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    google_maps_url: str = Field(default="", max_length=2000)
    # Rough area for a place with no exact position. Used to choose a destination, never stored as a pin.
    near_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    near_lng: Optional[float] = Field(default=None, ge=-180, le=180)
    destination_id: Optional[int] = None
    destination_name: str = Field(default="", max_length=80)
    note: str = Field(default="", max_length=4000)
    source_url: str = Field(default="", max_length=2000)
    source_title: str = Field(default="", max_length=300)
    # The address a Maps link carried, for places saved without a Google lookup.
    address: str = Field(default="", max_length=400)


def tidy_saved_cn_names():
    """Once: places saved before `gplaces.tidy_cn_name` existed may carry "Shang Hai Shi" as their city.

    Fix the city and district on those places. A destination is renamed only when its name is exactly
    the untidy city Google supplied, which means the person never chose that name themselves.
    """
    with db() as conn:
        if conn.execute("SELECT 1 FROM meta WHERE key='tidy_cn_v1'").fetchone():
            return 0
        renamed = 0
        for p in conn.execute("SELECT id, user_id, destination_id, city, district FROM places WHERE country='China'").fetchall():
            city, district = gplaces.tidy_cn_name(p["city"]), gplaces.tidy_cn_name(p["district"])
            if (city, district) == (p["city"], p["district"]):
                continue
            conn.execute("UPDATE places SET city=?, district=? WHERE id=?", (city, district, p["id"]))
            taken = conn.execute("SELECT 1 FROM destinations WHERE user_id=? AND lower(name)=lower(?)", (p["user_id"], city)).fetchone()
            if city != p["city"] and not taken:
                renamed += conn.execute("UPDATE destinations SET name=? WHERE id=? AND user_id=? AND name=?",
                                        (city, p["destination_id"], p["user_id"], p["city"])).rowcount
        conn.execute("INSERT OR REPLACE INTO meta (key,value) VALUES ('tidy_cn_v1','1')")
        return renamed


def _safe_url(url):
    """Only web links are stored. Blocks javascript: and similar schemes that would run when tapped."""
    url = str(url or "").strip()
    return url[:2000] if url.lower().startswith(("http://", "https://")) else ""


@router.post("/places")
async def create_place(body: PlaceIn, user=Depends(current_user)):
    uid = user["id"]
    d = None
    if body.google_place_id:
        with db() as conn:
            dup = conn.execute(
                "SELECT * FROM places WHERE user_id=? AND google_place_id=?", (uid, body.google_place_id)
            ).fetchone()
            if dup:
                dest = conn.execute("SELECT * FROM destinations WHERE id=?", (dup["destination_id"],)).fetchone()
                return {"place": place_out(dup), "destination": dest_out(dest), "duplicate": True}
        try:
            d = await gplaces.details(body.google_place_id, key=auth.google_key_for(user))
        except gplaces.GoogleError as e:
            raise HTTPException(503, str(e))
    elif not body.name.strip():
        raise HTTPException(400, "A place needs a name")

    with db() as conn:
        if d:
            name, lat, lng, hint = d["name"], d["lat"], d["lng"], d["hint"]
        else:
            name, lat, lng, hint = body.name.strip(), body.lat, body.lng, body.destination_name or body.name
        located = lat is not None and lng is not None
        reach = user["prefs"]["radius_km"]  # how far a new destination of this person's reaches

        manual = 0
        if body.destination_id:
            dest_id = _own_dest(conn, user, body.destination_id)["id"]
            manual = 1
        elif located:
            country = d["country"] if d else gplaces.country_from_address(body.address)
            dest_id = geo.assign(conn, uid, lat, lng, body.destination_name or hint, reach, country)
        elif body.near_lat is not None and body.near_lng is not None:
            dest_id = geo.assign_near(conn, uid, body.near_lat, body.near_lng, body.destination_name, reach)
        else:
            dest_id = geo.find_or_create_by_name(conn, uid, body.destination_name, reach)

        g = d or {"address": body.address.strip(), "country": gplaces.country_from_address(body.address)}
        cur = conn.execute(
            """INSERT INTO places (user_id,destination_id,dest_manual,located,name,lat,lng,saved,
               address,country,city,district,local_name,local_address,photos,google_place_id,google_maps_url,
               phone,website,rating,rating_count,price_level,hours,periods,utc_offset,place_type,types,containing,
               note,source_url,source_title)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (uid, dest_id, manual, 1 if located else 0, name[:200], lat or 0, lng or 0, today(),
             g.get("address", ""), g.get("country", ""), g.get("hint", ""), g.get("district", ""),
             g.get("local_name", ""), g.get("local_address", ""), json.dumps(g.get("photos", [])),
             g.get("google_place_id", ""), g.get("google_maps_url", "") or _safe_url(body.google_maps_url),
             g.get("phone", ""), g.get("website", ""), g.get("rating", 0), g.get("rating_count", 0),
             g.get("price_level", ""), json.dumps(g.get("hours", [])), json.dumps(g.get("periods", [])),
             g.get("utc_offset"), g.get("place_type", ""), json.dumps(g.get("types", [])), json.dumps(g.get("containing", [])),
             body.note.strip(), _safe_url(body.source_url), body.source_title.strip()),
        )
        if located and not manual:
            geo.recentre(conn, dest_id)
        _tidy_groups(conn, uid)
        row = conn.execute("SELECT * FROM places WHERE id=?", (cur.lastrowid,)).fetchone()
        dest = conn.execute("SELECT * FROM destinations WHERE id=?", (dest_id,)).fetchone()
        return {"place": place_out(row), "destination": dest_out(dest), "duplicate": False}


class PlacePatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    note: Optional[str] = Field(default=None, max_length=4000)
    source_url: Optional[str] = Field(default=None, max_length=2000)
    visited: Optional[bool] = None
    favorite: Optional[bool] = None
    destination_id: Optional[int] = None
    # Grouping by hand: the place to show this one under, or 0 for none.
    parent_id: Optional[int] = Field(default=None, ge=0)


@router.patch("/places/{place_id}")
def update_place(place_id: int, body: PlacePatch, user=Depends(current_user)):
    with db() as conn:
        row = _own_place(conn, user, place_id)
        sets, vals = [], []
        if body.name is not None:
            sets.append("name=?"); vals.append(body.name.strip())
        if body.note is not None:
            sets.append("note=?"); vals.append(body.note.strip())
        if body.source_url is not None:
            sets.append("source_url=?"); vals.append(_safe_url(body.source_url))
        if body.visited is not None:
            sets += ["visited=?", "visited_at=?"]; vals += [1 if body.visited else 0, today() if body.visited else ""]
        if body.favorite is not None:
            sets.append("favorite=?"); vals.append(1 if body.favorite else 0)
        old_dest = row["destination_id"]
        if body.destination_id is not None and body.destination_id != old_dest:
            new_dest = _own_dest(conn, user, body.destination_id)["id"]
            sets += ["destination_id=?", "dest_manual=1"]; vals.append(new_dest)
        if body.parent_id is not None:
            if body.parent_id:
                head = _own_place(conn, user, body.parent_id)
                dest_now = body.destination_id if body.destination_id is not None else old_dest
                if head["id"] == place_id or head["destination_id"] != dest_now:
                    raise HTTPException(400, "Choose another place in the same destination")
                if head["parent_id"]:
                    raise HTTPException(400, "That place is already grouped under another")
                if conn.execute("SELECT 1 FROM places WHERE parent_id=? LIMIT 1", (place_id,)).fetchone():
                    raise HTTPException(400, "Other places are grouped under this one")
            sets += ["parent_id=?", "parent_manual=1"]; vals.append(body.parent_id or None)
        if sets:
            conn.execute(f"UPDATE places SET {','.join(sets)} WHERE id=?", (*vals, place_id))
        if body.destination_id is not None and body.destination_id != old_dest:
            _drop_if_empty(conn, old_dest)
        _tidy_groups(conn, user["id"])
        return {"place": place_out(conn.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone())}


@router.delete("/places/{place_id}")
def delete_place(place_id: int, user=Depends(current_user)):
    with db() as conn:
        row = _own_place(conn, user, place_id)
        conn.execute("DELETE FROM places WHERE id=?", (place_id,))
        _drop_if_empty(conn, row["destination_id"])
        _tidy_groups(conn, user["id"])
    return {"ok": True}


class Bulk(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=500)
    action: str = Field(pattern="^(visited|unvisited|favorite|unfavorite|delete|move)$")
    # For "move": an existing destination, or the name of a new one.
    destination_id: Optional[int] = None
    destination_name: str = Field(default="", max_length=80)


@router.post("/places/bulk")
def bulk(body: Bulk, user=Depends(current_user)):
    """One action on several places at once. Places that are not this person's are silently left alone."""
    with db() as conn:
        marks = ",".join("?" * len(body.ids))
        own = conn.execute(f"SELECT id, destination_id, lat, lng, located FROM places WHERE user_id=? AND id IN ({marks})",
                           (user["id"], *body.ids)).fetchall()
        ids = [r["id"] for r in own]
        out = {"changed": len(ids)}
        if not ids:
            return out
        marks = ",".join("?" * len(ids))
        left = {r["destination_id"] for r in own}
        if body.action == "delete":
            conn.execute(f"DELETE FROM places WHERE id IN ({marks})", ids)
        elif body.action == "move":
            name = body.destination_name.strip()
            if body.destination_id is not None:
                target = _own_dest(conn, user, body.destination_id)["id"]
            elif name:
                existing = conn.execute("SELECT id FROM destinations WHERE user_id=? AND lower(name)=lower(?)", (user["id"], name)).fetchone()
                pinned = [r for r in own if r["located"]]
                # A new destination is centred on what is moved into it, so later places nearby can join it.
                centre = (sum(r["lat"] for r in pinned) / len(pinned), sum(r["lng"] for r in pinned) / len(pinned)) if pinned else (None, None)
                target = existing["id"] if existing else geo.create_destination(conn, user["id"], name, *centre, user["prefs"]["radius_km"])
            else:
                raise HTTPException(400, "Choose where to move them")
            # Filed by hand: a later change to either destination never moves them back.
            conn.execute(f"UPDATE places SET destination_id=?, dest_manual=1 WHERE id IN ({marks})", (target, *ids))
            left.discard(target)
            out["destination"] = dest_out(conn.execute("SELECT * FROM destinations WHERE id=?", (target,)).fetchone())
        elif body.action in ("favorite", "unfavorite"):
            conn.execute(f"UPDATE places SET favorite=? WHERE id IN ({marks})", (1 if body.action == "favorite" else 0, *ids))
            left = set()
        else:
            on = body.action == "visited"
            conn.execute(f"UPDATE places SET visited=?, visited_at=? WHERE id IN ({marks})",
                         (1 if on else 0, today() if on else "", *ids))
            left = set()
        for dest_id in left:
            _drop_if_empty(conn, dest_id)
        if body.action in ("delete", "move"):
            _tidy_groups(conn, user["id"])
    return out


@router.post("/places/{place_id}/refresh")
async def refresh_place(place_id: int, user=Depends(current_user)):
    """Re-fetch hours, rating and photos. Never touches the name, note or destination."""
    with db() as conn:
        row = _own_place(conn, user, place_id)
    if not row["google_place_id"]:
        raise HTTPException(400, "This place has no Google reference")
    try:
        g = await gplaces.refresh(row["google_place_id"], key=auth.google_key_for(user))
    except gplaces.GoogleError as e:
        raise HTTPException(503, str(e))
    with db() as conn:
        conn.execute(
            """UPDATE places SET google_maps_url=?,phone=?,website=?,rating=?,rating_count=?,price_level=?,
               hours=?,periods=?,utc_offset=?,photos=?,photo='',types=?,containing=? WHERE id=? AND user_id=?""",
            (g["google_maps_url"] or row["google_maps_url"], g["phone"], g["website"], g["rating"],
             g["rating_count"], g["price_level"], json.dumps(g["hours"]), json.dumps(g["periods"]),
             g["utc_offset"], json.dumps(g["photos"]),
             json.dumps(g["types"]) if g.get("types") else row["types"],  # a place saved before codes were kept gains them
             json.dumps(g["containing"]) if g.get("containing") else row["containing"],
             place_id, user["id"]),
        )
        _tidy_groups(conn, user["id"])
        return {"place": place_out(conn.execute("SELECT * FROM places WHERE id=?", (place_id,)).fetchone())}


@router.get("/places/{place_id}/photo")
async def place_photo(place_id: int, i: int = Query(0, ge=0, le=20), w: int = Query(600, ge=100, le=1600),
                      user=Depends(current_user)):
    """Streams the image through the server so the API key stays here."""
    with db() as conn:
        row = _own_place(conn, user, place_id)
    names = _json(row["photos"], [])
    if i >= len(names):
        raise HTTPException(404, "No photo")
    try:
        data, ctype = await gplaces.photo(names[i], w, key=auth.google_key_for(user))
    except gplaces.GoogleError:
        raise HTTPException(404, "Photo unavailable")
    return Response(content=data, media_type=ctype, headers={"Cache-Control": "private, max-age=604800"})


# ── destinations ───────────────────────────────────────────
class DestPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    radius_km: Optional[float] = Field(default=None, ge=1, le=500)
    maps_app: Optional[str] = Field(default=None, pattern="^(google|amap|apple|)$")
    country: Optional[str] = Field(default=None, max_length=60)


@router.patch("/destinations/{dest_id}")
def update_destination(dest_id: int, body: DestPatch, user=Depends(current_user)):
    with db() as conn:
        _own_dest(conn, user, dest_id)
        for col in ("name", "radius_km", "maps_app", "country"):
            val = getattr(body, col)
            if val is not None:
                conn.execute(f"UPDATE destinations SET {col}=? WHERE id=?", (val.strip() if isinstance(val, str) else val, dest_id))
        return {"destination": dest_out(conn.execute("SELECT * FROM destinations WHERE id=?", (dest_id,)).fetchone())}


class Here(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class RouteIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)
    start: Optional[int] = None  # a place id to start from. None means the point given in `here`
    here: Optional[Here] = None
    label: str = Field(default="", max_length=120)  # the name of `here` when it is a place that was searched for
    name: str = Field(default="", max_length=60)  # left empty, the route is called "Route 1", "Route 2" and so on


MAX_ROUTES = 500  # for one person, finished ones included


def _own_route(conn, user, route_id):
    row = conn.execute("SELECT * FROM saved_routes WHERE id=? AND user_id=?", (route_id, user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "Route not found")
    return row


def _plan(conn, user, body):
    """Check a route against the person's own places, wherever they are. Answers the form it is stored in, and
    the destination of its first stop, which is where it is kept."""
    mine = {r["id"]: r["destination_id"] for r in conn.execute("SELECT id, destination_id FROM places WHERE user_id=?", (user["id"],))}
    ids = list(dict.fromkeys(body.ids))
    if any(i not in mine for i in ids) or (body.start is not None and body.start not in ids):
        raise HTTPException(400, "A route can only use places you have saved")
    if body.start is None and body.here is None:
        raise HTTPException(400, "A route needs a place to start from")
    label = body.label.strip() if body.start is None else ""
    return {"ids": ids, "start": body.start if body.start is not None else ("point" if label else "me"),
            "here": body.here.model_dump() if body.start is None else None, "label": label}, mine[ids[0]]


@router.post("/routes")
def save_route(body: RouteIn, user=Depends(current_user)):
    """Keep a route through some of a person's places, so it need not be worked out again."""
    with db() as conn:
        plan, home = _plan(conn, user, body)
        names = [r["name"].lower() for r in conn.execute("SELECT name FROM saved_routes WHERE user_id=?", (user["id"],))]
        if len(names) >= MAX_ROUTES:
            raise HTTPException(400, "You have too many routes. Delete one first.")
        name = " ".join(body.name.split()) or next(f"Route {n}" for n in range(1, MAX_ROUTES + 2) if f"route {n}" not in names)
        cur = conn.execute("INSERT INTO saved_routes (user_id,destination_id,name,plan,created) VALUES (?,?,?,?,?)",
                           (user["id"], home, name, json.dumps(plan), today()))
        return {"route": route_out(conn.execute("SELECT * FROM saved_routes WHERE id=?", (cur.lastrowid,)).fetchone())}


@router.put("/routes/{route_id}")
def change_route(route_id: int, body: RouteIn, user=Depends(current_user)):
    """Give a route other stops, a new order or a new start. Its name stays unless one is sent."""
    with db() as conn:
        row = _own_route(conn, user, route_id)
        plan, home = _plan(conn, user, body)
        name = " ".join(body.name.split()) or row["name"]
        conn.execute("UPDATE saved_routes SET plan=?, name=?, destination_id=?, done='' WHERE id=?", (json.dumps(plan), name, home, route_id))
        return {"route": route_out(conn.execute("SELECT * FROM saved_routes WHERE id=?", (route_id,)).fetchone())}


class RouteName(BaseModel):
    name: str = Field(min_length=1, max_length=60)


@router.patch("/routes/{route_id}")
def rename_route(route_id: int, body: RouteName, user=Depends(current_user)):
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(400, "Give the route a name")
    with db() as conn:
        _own_route(conn, user, route_id)
        conn.execute("UPDATE saved_routes SET name=? WHERE id=?", (name, route_id))
        return {"route": route_out(conn.execute("SELECT * FROM saved_routes WHERE id=?", (route_id,)).fetchone())}


@router.delete("/routes/{route_id}")
def remove_route(route_id: int, user=Depends(current_user)):
    with db() as conn:
        _own_route(conn, user, route_id)
        conn.execute("DELETE FROM saved_routes WHERE id=?", (route_id,))
    return {"ok": True}


def _stops(conn, user, row, visited):
    """The ids of a route's places that are, or are not, visited."""
    ids = [i for i in _json(row["plan"], {}).get("ids", []) if isinstance(i, int)]
    marks = ",".join("?" * len(ids))
    return [r["id"] for r in conn.execute(f"SELECT id FROM places WHERE user_id=? AND visited=? AND id IN ({marks})",
                                          (user["id"], 1 if visited else 0, *ids))]


@router.post("/routes/{route_id}/done")
def finish_route(route_id: int, user=Depends(current_user)):
    """The route was walked: mark every stop still to visit as visited. The route is kept, as a finished one."""
    with db() as conn:
        left = _stops(conn, user, _own_route(conn, user, route_id), visited=False)
        if left:
            conn.execute(f"UPDATE places SET visited=1, visited_at=? WHERE id IN ({','.join('?' * len(left))})", (today(), *left))
        conn.execute("UPDATE saved_routes SET done=? WHERE id=?", (today(), route_id))
    return {"visited": left}


class Reopen(BaseModel):
    ids: Optional[list[int]] = Field(default=None, max_length=200)  # the stops to put back; left out, all of them


@router.post("/routes/{route_id}/reopen")
def reopen_route(route_id: int, body: Reopen, user=Depends(current_user)):
    """Take a finished route up again: its stops are to visit once more."""
    with db() as conn:
        back = [i for i in _stops(conn, user, _own_route(conn, user, route_id), visited=True) if body.ids is None or i in body.ids]
        if back:
            conn.execute(f"UPDATE places SET visited=0, visited_at='' WHERE id IN ({','.join('?' * len(back))})", back)
        conn.execute("UPDATE saved_routes SET done='' WHERE id=?", (route_id,))
    return {"unvisited": back}


class MergeIn(BaseModel):
    into: int


@router.post("/destinations/{dest_id}/merge")
def merge_destination(dest_id: int, body: MergeIn, user=Depends(current_user)):
    if body.into == dest_id:
        raise HTTPException(400, "Pick a different destination")
    with db() as conn:
        _own_dest(conn, user, dest_id)
        target = _own_dest(conn, user, body.into)
        conn.execute("UPDATE places SET destination_id=?, dest_manual=1 WHERE destination_id=? AND user_id=?",
                     (target["id"], dest_id, user["id"]))
        _drop_dest(conn, dest_id)
        geo.recentre(conn, target["id"])
        # Widen the target so it still covers what it now holds.
        centre = conn.execute("SELECT lat,lng,radius_km FROM destinations WHERE id=?", (target["id"],)).fetchone()
        if centre["lat"] is not None:
            far = max((geo.haversine_km(centre["lat"], centre["lng"], p["lat"], p["lng"]) for p in conn.execute(
                "SELECT lat,lng FROM places WHERE destination_id=? AND located=1", (target["id"],))), default=0)
            if far > centre["radius_km"]:
                conn.execute("UPDATE destinations SET radius_km=? WHERE id=?", (min(500, round(far + 5)), target["id"]))
    return {"ok": True}


@router.delete("/destinations/{dest_id}")
def delete_destination(dest_id: int, user=Depends(current_user)):
    with db() as conn:
        _own_dest(conn, user, dest_id)
        if conn.execute("SELECT 1 FROM places WHERE destination_id=? LIMIT 1", (dest_id,)).fetchone():
            raise HTTPException(409, "Move or delete its places first")
        _drop_dest(conn, dest_id)
    return {"ok": True}


@router.get("/destinations/{dest_id}/kml")
def destination_kml(dest_id: int, user=Depends(current_user)):
    """Bulk hand-off to Google My Maps or any other map tool."""
    with db() as conn:
        dest = _own_dest(conn, user, dest_id)
        rows = conn.execute(
            "SELECT name,note,lat,lng FROM places WHERE destination_id=? AND user_id=? AND located=1",
            (dest_id, user["id"])).fetchall()
    marks = "".join(
        f"<Placemark><name>{escape(r['name'])}</name><description>{escape(r['note'] or '')}</description>"
        f"<Point><coordinates>{r['lng']},{r['lat']},0</coordinates></Point></Placemark>"
        for r in rows
    )
    kml = (f'<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2">'
           f"<Document><name>{escape(dest['name'])}</name>{marks}</Document></kml>")
    return Response(content=kml.encode("utf-8"), media_type="application/vnd.google-earth.kml+xml",
                    headers={"Content-Disposition": f'attachment; filename="destination-{dest_id}.kml"'})
