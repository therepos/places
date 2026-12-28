"""Distance maths and the rule that files a place under a destination.

A destination is something the user owns: a name, a centre and a radius.
A new place joins the nearest destination whose radius covers it; otherwise
a new destination is created around it. Google's "city" is only a naming hint.
A border is never crossed: a place in Singapore does not join Johor Bahru,
however near, when its country is known.
"""
import math
from datetime import date

DEFAULT_RADIUS_KM = 40.0


def haversine_km(lat1, lng1, lat2, lng2):
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def countries(conn, user_id):
    """The country of each destination, by id: the one set by hand, else the one most of its places are in."""
    out = {}
    for r in conn.execute(
        """SELECT destination_id, country, COUNT(*) AS n FROM places
           WHERE user_id=? AND country<>'' AND destination_id IS NOT NULL
           GROUP BY destination_id, country ORDER BY n, country""", (user_id,)
    ):
        out[r["destination_id"]] = r["country"]  # the last one seen for a destination has the most places
    for d in conn.execute("SELECT id, country FROM destinations WHERE user_id=? AND country<>''", (user_id,)):
        out[d["id"]] = d["country"]
    return out


def nearest(conn, user_id, lat, lng, country=""):
    """Nearest destination whose radius covers the point, as (row, km), or (None, None).

    With the place's country known, a destination known to be in another country is passed over.
    """
    theirs = countries(conn, user_id) if country else {}
    best, best_km = None, None
    for d in conn.execute(
        "SELECT * FROM destinations WHERE user_id=? AND lat IS NOT NULL", (user_id,)
    ):
        if country and theirs.get(d["id"], country).lower() != country.lower():
            continue
        km = haversine_km(lat, lng, d["lat"], d["lng"])
        if km <= d["radius_km"] and (best_km is None or km < best_km):
            best, best_km = d, km
    return best, best_km


def preview(conn, user_id, lat, lng, name_hint, country=""):
    """What saving a place here would do, without doing it."""
    d, km = nearest(conn, user_id, lat, lng, country)
    if d:
        return {"id": d["id"], "name": d["name"], "km": round(km, 1)}
    return {"id": None, "name": name_hint or "", "km": None}  # no name: the screen asks for one


def create_destination(conn, user_id, name, lat=None, lng=None, radius_km=None):
    name = (name or "").strip() or "New destination"
    cur = conn.execute(
        "INSERT INTO destinations (user_id,name,lat,lng,radius_km,created) VALUES (?,?,?,?,?,?)",
        (user_id, name[:80], lat, lng, float(radius_km or DEFAULT_RADIUS_KM), date.today().isoformat()),
    )
    return cur.lastrowid


def assign(conn, user_id, lat, lng, name_hint, radius_km=None, country=""):
    """Return the destination id for a located place, creating one if none in its country covers it."""
    d, _ = nearest(conn, user_id, lat, lng, country)
    if d:
        return d["id"]
    return create_destination(conn, user_id, name_hint, lat, lng, radius_km)


def assign_near(conn, user_id, lat, lng, name, radius_km=None):
    """For a place known only to be roughly here: join the destination that covers
    the area, else one with this name, else start one centred on the area."""
    d, _ = nearest(conn, user_id, lat, lng)
    if d:
        return d["id"]
    name = (name or "").strip() or "New destination"
    row = conn.execute(
        "SELECT id FROM destinations WHERE user_id=? AND lower(name)=lower(?)", (user_id, name)
    ).fetchone()
    return row["id"] if row else create_destination(conn, user_id, name, lat, lng, radius_km)


def find_or_create_by_name(conn, user_id, name, radius_km=None):
    """For places saved without coordinates: match a destination by name."""
    name = (name or "").strip() or "Unsorted"
    row = conn.execute(
        "SELECT id FROM destinations WHERE user_id=? AND lower(name)=lower(?)", (user_id, name)
    ).fetchone()
    return row["id"] if row else create_destination(conn, user_id, name, radius_km=radius_km)


def recentre(conn, dest_id):
    """Keep the centre at the middle of the places that joined by distance.

    Places the user filed here by hand are left out: a Kyoto café moved into "Tokyo"
    must not pull Tokyo's centre towards Kyoto. A destination with no centre yet
    takes one from whatever located places it has.
    """
    query = "SELECT AVG(lat) AS lat, AVG(lng) AS lng, COUNT(*) AS n FROM places WHERE destination_id=? AND located=1"
    row = conn.execute(query + " AND dest_manual=0", (dest_id,)).fetchone()
    if not row["n"]:
        has_centre = conn.execute("SELECT lat FROM destinations WHERE id=?", (dest_id,)).fetchone()
        if has_centre and has_centre["lat"] is not None:
            return
        row = conn.execute(query, (dest_id,)).fetchone()
    if row["n"]:
        conn.execute("UPDATE destinations SET lat=?, lng=? WHERE id=?", (row["lat"], row["lng"], dest_id))
