import json
import os
import sqlite3

import gplaces
import inbox
from db import init_db

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def _save(client, gid, **extra):
    r = client.post("/api/places", json={"google_place_id": gid, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def test_places_join_the_nearest_destination(alice, fake_google):
    a = _save(alice, "gid_fuhehui_0001", note="book ahead", source_url="https://instagram.com/p/abc")
    b = _save(alice, "gid_rockbund_0002")
    c = _save(alice, "gid_suzhou_00003")   # about 80 km away
    d = _save(alice, "gid_afuri_000004")
    assert a["destination"]["name"] == "Shanghai"
    assert b["place"]["destination_id"] == a["place"]["destination_id"]
    assert c["destination"]["name"] == "Suzhou"
    assert d["destination"]["name"] == "Tokyo"
    assert a["place"]["local_name"] == "福和慧" and a["place"]["note"] == "book ahead"
    assert a["place"]["source_url"] == "https://instagram.com/p/abc"

    state = alice.get("/api/state").json()
    assert sorted(x["name"] for x in state["destinations"]) == ["Shanghai", "Suzhou", "Tokyo"]
    shanghai = next(x for x in state["destinations"] if x["name"] == "Shanghai")
    assert 31.22 < shanghai["lat"] < 31.24  # centre sits between its two places

    assert _save(alice, "gid_fuhehui_0001")["duplicate"] is True
    assert len(alice.get("/api/state").json()["places"]) == 4


def test_search_shows_where_a_result_would_be_filed(alice, fake_google):
    _save(alice, "gid_fuhehui_0001")
    res = alice.get("/api/search?q=rockbund").json()["results"][0]
    assert res["joins"]["name"] == "Shanghai" and res["joins"]["id"] and res["joins"]["km"] < 10
    res = alice.get("/api/search?q=afuri").json()["results"][0]
    assert res["joins"] == {"id": None, "name": "Tokyo", "km": None}
    assert alice.get("/api/search?q=fu he").json()["results"][0]["saved_id"]


def test_search_without_a_key_fails_cleanly(alice):
    r = alice.get("/api/search?q=anything")
    assert r.status_code == 503 and "not set up" in r.json()["detail"]
    assert alice.get("/api/auth/me").json()["google"] is False


def test_a_place_never_joins_a_destination_across_a_border(alice, fake_google):
    mall = _save(alice, "gid_midvalley_05")
    assert mall["destination"]["name"] == "Johor Bahru"
    # Within reach of Johor Bahru, but in another country: the search says so, and saving starts Singapore.
    found = next(r for r in alice.get("/api/search", params={"q": "Maxwell Food Centre"}).json()["results"] if r["name"] == "Maxwell Food Centre")
    assert found["joins"] == {"id": None, "name": "Singapore", "km": None}
    hawker = _save(alice, "gid_maxwell_0007")
    assert hawker["destination"]["name"] == "Singapore" and hawker["destination"]["id"] != mall["destination"]["id"]
    # A second place on the Malaysian side still joins Johor Bahru, and one on this side joins Singapore.
    assert _save(alice, "gid_sumido_00006")["destination"]["id"] == mall["destination"]["id"]
    near = alice.post("/api/places", json={"name": "Lau Pa Sat", "lat": 1.2807, "lng": 103.8504, "address": "18 Raffles Quay, Singapore"}).json()
    assert near["destination"]["id"] == hawker["destination"]["id"]
    # A country set by hand decides, whatever the places inside say.
    alice.patch(f"/api/destinations/{mall['destination']['id']}", json={"country": "Singapore"})
    pin = alice.post("/api/places", json={"name": "Woodlands", "lat": 1.4382, "lng": 103.7890, "address": "Woodlands, Singapore"}).json()
    assert pin["destination"]["id"] == mall["destination"]["id"]  # nearer than Singapore's centre, and now the same country
    # With no country known, distance alone decides, as before.
    bare = alice.post("/api/places", json={"name": "Somewhere", "lat": 1.4990, "lng": 103.7760}).json()
    assert bare["destination"]["id"] == mall["destination"]["id"]


def test_place_without_google_and_manual_destination(alice):
    r = alice.post("/api/places", json={"name": "Dumpling place near the Bund", "destination_name": "Shanghai"}).json()
    assert r["place"]["located"] is False and r["destination"]["name"] == "Shanghai"
    r2 = alice.post("/api/places", json={"name": "Wukang Mansion", "lat": 31.2059, "lng": 121.4347,
                                         "destination_id": r["destination"]["id"]}).json()
    assert r2["place"]["destination_id"] == r["destination"]["id"] and r2["place"]["located"] is True
    assert alice.post("/api/places", json={"name": "  "}).status_code == 400
    assert alice.post("/api/places", json={"name": "x", "lat": 999, "lng": 0}).status_code == 422


def test_edit_visit_move_and_delete(alice, fake_google):
    a = _save(alice, "gid_fuhehui_0001")["place"]
    t = _save(alice, "gid_afuri_000004")
    r = alice.patch(f"/api/places/{a['id']}", json={"visited": True, "note": "went, superb", "name": "FHH"}).json()["place"]
    assert r["visited"] and r["visited_at"] and r["note"] == "went, superb" and r["name"] == "FHH"

    # Refresh updates Google's facts but keeps what the user wrote.
    r = alice.post(f"/api/places/{a['id']}/refresh").json()["place"]
    assert r["name"] == "FHH" and r["note"] == "went, superb" and r["destination_id"] == a["destination_id"]

    # Moving the only place out of a destination removes the empty destination.
    alice.patch(f"/api/places/{a['id']}", json={"destination_id": t["destination"]["id"]})
    names = [d["name"] for d in alice.get("/api/state").json()["destinations"]]
    assert names == ["Tokyo"]
    assert alice.patch(f"/api/places/{a['id']}", json={"source_url": "javascript:alert(1)"}).json()["place"]["source_url"] == ""

    assert alice.delete(f"/api/places/{a['id']}").status_code == 200
    assert alice.delete(f"/api/places/{t['place']['id']}").status_code == 200
    assert alice.get("/api/state").json() == {"destinations": [], "places": [], "inbox": [], "routes": []}


def test_destination_rename_merge_delete_and_kml(alice, fake_google):
    sh = _save(alice, "gid_fuhehui_0001")["destination"]
    sz = _save(alice, "gid_suzhou_00003")["destination"]
    assert alice.patch(f"/api/destinations/{sh['id']}", json={"name": "上海 & <Shanghai>", "maps_app": "amap"}).status_code == 200
    assert alice.patch(f"/api/destinations/{sh['id']}", json={"maps_app": "bogus"}).status_code == 422
    assert alice.delete(f"/api/destinations/{sz['id']}").status_code == 409

    kml = alice.get(f"/api/destinations/{sh['id']}/kml")
    assert kml.status_code == 200 and "&lt;Shanghai&gt;" in kml.text and "上海" in kml.text

    assert alice.post(f"/api/destinations/{sz['id']}/merge", json={"into": sh["id"]}).status_code == 200
    state = alice.get("/api/state").json()
    assert len(state["destinations"]) == 1 and state["destinations"][0]["radius_km"] >= 40
    assert {p["destination_id"] for p in state["places"]} == {sh["id"]}


def test_inbox_capture_and_resolve(alice, fake_google):
    r = alice.post("/api/inbox", data={"text": "5 hidden cafés https://www.instagram.com/reel/abc/ ", "words": "matcha one"})
    item = r.json()["item"]
    assert item["kind"] == "link" and item["url"] == "https://www.instagram.com/reel/abc/"
    assert item["title"] == "5 hidden cafés" and item["words"] == "matcha one"

    note = alice.post("/api/inbox", data={"text": "Mei said try the dumpling place"}).json()["item"]
    assert note["kind"] == "text" and note["title"].startswith("Mei said")
    assert alice.post("/api/inbox", data={}).status_code == 400

    img = alice.post("/api/inbox", data={"words": "rooftop bar"}, files={"file": ("s.png", PNG, "image/png")}).json()["item"]
    assert img["kind"] == "image" and img["has_image"]
    got = alice.get(f"/api/inbox/{img['id']}/image")
    assert got.content == PNG and got.headers["content-type"] == "image/png"
    bad = alice.post("/api/inbox", files={"file": ("x.png", b"<html><script>alert(1)</script>", "image/png")})
    assert bad.status_code == 415

    assert len(alice.get("/api/state").json()["inbox"]) == 3
    alice.patch(f"/api/inbox/{item['id']}", json={"done": True})
    assert len(alice.get("/api/state").json()["inbox"]) == 2
    uploads = os.path.join(os.path.dirname(os.environ["DB_PATH"]), "uploads")
    assert len(os.listdir(uploads)) == 1
    # Marking an item as sorted removes it and its image for good.
    assert alice.patch(f"/api/inbox/{img['id']}", json={"done": True}).json()["item"]["done"] is True
    assert os.listdir(uploads) == []
    assert alice.patch(f"/api/inbox/{img['id']}", json={"done": True}).status_code == 404


def test_a_capture_sent_twice_is_stored_once(alice):
    key = "0b6c1d3e-7a2f-4c55-9d10-aa11bb22cc33"
    a = alice.post("/api/inbox", data={"url": "https://instagram.com/p/x", "client_key": key}).json()["item"]
    b = alice.post("/api/inbox", data={"url": "https://instagram.com/p/x", "client_key": key}).json()["item"]
    assert a["id"] == b["id"] and len(alice.get("/api/state").json()["inbox"]) == 1
    alice.post("/api/inbox", data={"url": "https://instagram.com/p/x"})  # no key: a deliberate second save
    assert len(alice.get("/api/state").json()["inbox"]) == 2


def test_a_hand_filed_place_does_not_move_the_centre(alice, fake_google):
    tokyo = _save(alice, "gid_afuri_000004")["destination"]
    before = alice.get("/api/state").json()["destinations"][0]
    far = alice.post("/api/places", json={"name": "Kyoto café", "lat": 35.0116, "lng": 135.7681,
                                          "destination_id": tokyo["id"]}).json()
    assert far["place"]["destination_id"] == tokyo["id"]
    after = next(d for d in alice.get("/api/state").json()["destinations"] if d["id"] == tokyo["id"])
    assert (after["lat"], after["lng"]) == (before["lat"], before["lng"])
    # The next Tokyo place still joins Tokyo instead of starting a second one.
    r = alice.post("/api/places", json={"name": "Nezu Museum", "lat": 35.6622, "lng": 139.7170}).json()
    assert r["place"]["destination_id"] == tokyo["id"]
    assert len(alice.get("/api/state").json()["destinations"]) == 1


def test_restore_rebuilds_destinations_and_inbox(alice, bob, fake_google):
    tokyo = _save(alice, "gid_afuri_000004")["destination"]
    kyoto = alice.post("/api/places", json={"name": "Kyoto café", "lat": 35.0116, "lng": 135.7681,
                                            "destination_name": "Kyoto"}).json()
    assert kyoto["destination"]["name"] == "Kyoto"
    alice.patch(f"/api/destinations/{kyoto['destination']['id']}", json={"radius_km": 15, "maps_app": "apple"})
    moved = alice.post("/api/places", json={"name": "Day trip", "lat": 35.30, "lng": 139.50}).json()["place"]
    alice.patch(f"/api/places/{moved['id']}", json={"destination_id": kyoto["destination"]["id"]})
    alice.post("/api/inbox", data={"url": "https://instagram.com/p/x", "words": "matcha"})

    backup = alice.get("/api/export").content
    r = bob.post("/api/import", files={"file": ("b.json", backup, "application/json")}).json()
    assert r == {"imported": 3, "skipped": 0, "inbox": 1}
    theirs = bob.get("/api/state").json()
    dests = {d["name"]: d for d in theirs["destinations"]}
    assert sorted(dests) == ["Kyoto", "Tokyo"]
    assert dests["Kyoto"]["radius_km"] == 15 and dests["Kyoto"]["maps_app"] == "apple"
    by_name = {p["name"]: p for p in theirs["places"]}
    assert by_name["Day trip"]["destination_id"] == dests["Kyoto"]["id"]  # hand-filed membership survives
    assert theirs["inbox"][0]["words"] == "matcha"
    again = bob.post("/api/import", files={"file": ("b.json", backup, "application/json")}).json()
    assert again == {"imported": 0, "skipped": 3, "inbox": 0}


def test_a_malformed_backup_cannot_break_the_app(alice):
    bad = {"version": 2, "destinations": ["x", {"name": "D", "radius_km": "NaN", "lat": "abc"}], "inbox": ["x", {"url": "javascript:1"}],
           "places": [{"name": "Odd", "lat": 10, "lng": 10, "hours": {"a": 1}, "periods": [1, {"open": "x"}, {"open": {"day": 9}},
                       {"open": {"day": 1, "hour": 9, "minute": 0}, "close": {"day": 1, "hour": 99}}],
                       "rating": "NaN", "rating_count": float("inf"), "utc_offset": "x", "photos": ["https://evil/x?key=1", 5],
                       "destination": "D"}]}
    body = json.dumps(bad).replace("Infinity", "1e999").encode()
    r = alice.post("/api/import", files={"file": ("b.json", body, "application/json")})
    assert r.status_code == 200 and r.json()["imported"] == 1
    p = alice.get("/api/state").json()["places"][0]
    assert p["hours"] == [] and p["rating"] == 0 and p["rating_count"] == 0 and p["utc_offset"] is None and p["photo_count"] == 0
    assert p["periods"] == [{"open": {"day": 1, "hour": 9, "minute": 0}}]


def test_share_target_fallback(alice, anon):
    r = alice.post("/share", data={"title": "Nice bar", "text": "https://vt.tiktok.com/xyz"})
    assert r.status_code == 303 and r.headers["location"].startswith("/share?id=")
    item = alice.get("/api/state").json()["inbox"][0]
    assert item["url"] == "https://vt.tiktok.com/xyz" and item["title"] == "Nice bar"


def test_share_target_when_signed_out(anon):
    r = anon.post("/share", data={"text": "https://example.com"})
    assert r.status_code == 303 and r.headers["location"] == "/"


def test_normalise_shared_text():
    assert inbox.normalise("", "", "look https://a.com/x.") == ("https://a.com/x", "look")
    assert inbox.normalise("https://a.com", "Title", "") == ("https://a.com", "Title")
    assert inbox.normalise("javascript:alert(1)", "T", "") == ("", "T")
    assert inbox.normalise("", "", "just words") == ("", "just words")


def test_maps_links():
    full = "https://www.google.com/maps/place/Fu+He+Hui/@31.22,121.42,17z/data=!3d31.2205!4d121.4291"
    assert gplaces.parse_maps_url(full) == {"name": "Fu He Hui", "lat": 31.2205, "lng": 121.4291, "url": full,
                                            "near_lat": None, "near_lng": None}
    assert gplaces.is_maps_url("https://maps.app.goo.gl/AbC123")
    for bad in ("https://evil.com/maps/place/x", "http://google.com.evil.io/maps", "file:///etc/passwd",
                "https://169.254.169.254/maps", "https://www.google.com/search?q=maps", "not a url"):
        assert not gplaces.is_maps_url(bad), bad


def test_resolve_link(alice, fake_google):
    _save(alice, "gid_fuhehui_0001")
    full = "https://www.google.com/maps/place/Wukang+Mansion/@31.2,121.4,17z/data=!3d31.2059!4d121.4347"
    r = alice.post("/api/resolve-link", json={"url": full}).json()
    assert r["kind"] == "maps" and r["name"] == "Wukang Mansion" and r["joins"]["name"] == "Shanghai"
    assert alice.post("/api/resolve-link", json={"url": "https://instagram.com/p/x"}).json() == {"kind": "other"}
    assert alice.post("/api/resolve-link", json={"url": "http://169.254.169.254/latest"}).json() == {"kind": "other"}


def test_backup_round_trip_stays_with_its_owner(alice, bob, fake_google):
    _save(alice, "gid_fuhehui_0001", note="book ahead")
    _save(alice, "gid_afuri_000004")
    alice.post("/api/places", json={"name": "No coords", "destination_name": "Shanghai"})
    backup = alice.get("/api/export")
    assert "attachment" in backup.headers["content-disposition"]

    r = bob.post("/api/import", files={"file": ("b.json", backup.content, "application/json")}).json()
    assert r == {"imported": 3, "skipped": 0, "inbox": 0}
    theirs = bob.get("/api/state").json()
    assert sorted(d["name"] for d in theirs["destinations"]) == ["Shanghai", "Tokyo"]
    assert next(p for p in theirs["places"] if p["name"] == "Fu He Hui")["note"] == "book ahead"
    assert len(alice.get("/api/state").json()["places"]) == 3  # untouched

    again = bob.post("/api/import", files={"file": ("b.json", backup.content, "application/json")}).json()
    assert again == {"imported": 0, "skipped": 3, "inbox": 0}
    assert bob.post("/api/import", files={"file": ("b.json", b"not json", "application/json")}).status_code == 400


def test_import_of_a_pre_redesign_backup(alice):
    old = {"places": [
        {"name": "Jay Fai", "lat": 13.7527, "lng": 100.5047, "city": "Bangkok", "country": "Thailand",
         "notes": "crab omelette", "hours": "Mon: 9-5 | Tue: 9-5", "tags": ["must visit"],
         "photo": "https://places.googleapis.com/v1/places/x/photos/y/media?key=LEAKED", "google_place_id": "old1"},
        {"name": "Wat Arun", "lat": 13.7437, "lng": 100.4889, "city": "Bangkok", "country": "Thailand"},
        {"nonsense": True},
    ], "routes": [{"name": "x", "stops": [1]}]}
    r = alice.post("/api/import", files={"file": ("old.json", json.dumps(old).encode(), "application/json")}).json()
    assert r == {"imported": 2, "skipped": 1, "inbox": 0}
    state = alice.get("/api/state").json()
    assert [d["name"] for d in state["destinations"]] == ["Bangkok"]
    jay = next(p for p in state["places"] if p["name"] == "Jay Fai")
    assert jay["note"] == "crab omelette" and jay["hours"] == ["Mon: 9-5", "Tue: 9-5"]
    assert "LEAKED" not in alice.get("/api/export").text


OLD_SCHEMA = """
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, display_name TEXT DEFAULT '',
  password TEXT NOT NULL, color TEXT DEFAULT '#1A73E8', created TEXT NOT NULL, email TEXT DEFAULT '', notify_digest INTEGER DEFAULT 0);
CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT NOT NULL);
CREATE TABLE places (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER DEFAULT 0, name TEXT NOT NULL,
  address TEXT DEFAULT '', country TEXT DEFAULT '', city TEXT DEFAULT '', district TEXT DEFAULT '', region TEXT DEFAULT '',
  lat REAL NOT NULL, lng REAL NOT NULL, photo TEXT DEFAULT '', photos TEXT DEFAULT '[]', tags TEXT DEFAULT '[]',
  auto_tags TEXT DEFAULT '[]', notes TEXT DEFAULT '', google_place_id TEXT DEFAULT '', google_maps_url TEXT DEFAULT '',
  phone TEXT DEFAULT '', website TEXT DEFAULT '', rating REAL DEFAULT 0, rating_count INTEGER DEFAULT 0,
  price_level TEXT DEFAULT '', hours TEXT DEFAULT '', editorial_summary TEXT DEFAULT '', dining TEXT DEFAULT '[]',
  serves TEXT DEFAULT '[]', amenities TEXT DEFAULT '[]', place_type TEXT DEFAULT '', payment TEXT DEFAULT '[]',
  reviews TEXT DEFAULT '[]', intent TEXT DEFAULT '', cuisine TEXT DEFAULT '', sub_type TEXT DEFAULT '', saved TEXT NOT NULL);
CREATE TABLE routes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER DEFAULT 0, name TEXT NOT NULL,
  stops TEXT DEFAULT '[]', route_url TEXT DEFAULT '', created TEXT NOT NULL, updated TEXT NOT NULL);
"""


def test_existing_database_is_migrated_in_place(app_env):
    import hashlib
    from conftest import make_client
    path = os.environ["DB_PATH"]
    os.makedirs(os.path.dirname(path))
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    pw = "salt1234:" + hashlib.pbkdf2_hmac("sha256", b"oldpw", b"salt1234", 100000).hex()
    conn.execute("INSERT INTO users (username,display_name,password,created) VALUES ('ryan','Ryan',?,'2025-01-01')", (pw,))
    conn.execute("INSERT INTO sessions VALUES ('plaintext-token',1,'2025-01-01')")
    rows = [
        (1, "Fu He Hui", "Shanghai", "China", 31.2205, 121.4291, "tasting menu",
         "https://places.googleapis.com/v1/places/AAA/photos/BBB/media?maxWidthPx=800&key=OLD-LEAKED-KEY", "[]"),
        (1, "Rockbund Art Museum", "Shanghai", "China", 31.2416, 121.4878, "", "", '["places/CCC/photos/DDD"]'),
        (1, "Nezu Museum", "Minato City", "Japan", 35.6622, 139.7170, "", "", "[]"),
        (1, "Koffee Mameya", "Shibuya", "Japan", 35.6690, 139.7080, "", "", "[]"),
        (0, "Imported and lost", "Lisbon", "Portugal", 38.7070, -9.1459, "", "", "[]"),
    ]
    for uid, name, city, country, lat, lng, notes, photo, photos in rows:
        conn.execute("INSERT INTO places (user_id,name,city,country,lat,lng,notes,photo,photos,hours,saved) "
                     "VALUES (?,?,?,?,?,?,?,?,?,?,'2025-06-01')",
                     (uid, name, city, country, lat, lng, notes, photo, photos, "Mon: 9-5 | Tue: 9-5"))
    conn.commit(); conn.close()

    init_db()
    init_db()  # running twice must change nothing

    with make_client() as c:
        c.cookies.set("session", "plaintext-token")
        assert c.get("/api/state").status_code == 401  # old sessions are gone
        c.cookies.clear()
        assert c.post("/api/auth/login", json={"username": "ryan", "password": "oldpw"}).status_code == 200
        state = c.get("/api/state").json()

    by_name = {p["name"]: p for p in state["places"]}
    dests = {d["id"]: d["name"] for d in state["destinations"]}
    assert len(by_name) == 5  # the ownerless import is recovered for the only account
    assert dests[by_name["Fu He Hui"]["destination_id"]] == "Shanghai"
    assert by_name["Fu He Hui"]["destination_id"] == by_name["Rockbund Art Museum"]["destination_id"]
    # Two Tokyo wards that Google names differently end up in one destination.
    assert by_name["Nezu Museum"]["destination_id"] == by_name["Koffee Mameya"]["destination_id"]
    assert by_name["Fu He Hui"]["note"] == "tasting menu" and by_name["Fu He Hui"]["photo_count"] == 1
    assert by_name["Fu He Hui"]["hours"] == ["Mon: 9-5", "Tue: 9-5"]
    assert len(dests) == 3
    for f in os.listdir(os.path.dirname(path)):  # including WAL files and freed pages
        full = os.path.join(os.path.dirname(path), f)
        if os.path.isfile(full):
            blob = open(full, "rb").read()
            assert b"OLD-LEAKED-KEY" not in blob and b"plaintext-token" not in blob, f
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM places WHERE photo LIKE '%key=%'").fetchone()[0] == 0
    assert "sessions" not in {r[0] for r in conn.execute("SELECT name FROM sqlite_master")}
    conn.close()


PHONE_LINK = ("https://www.google.com/maps/place/2+Yishun+Walk,+HomeTeamNS+Khatib,+Singapore+767944/"
              "data=!4m2!3m1!1s0x31da15a34c552e0b:0xce04f2db376b4770!18m1!1e1?utm_source=mstt_1&entry=gps")


def test_phone_share_links_give_an_area_but_no_pin():
    p = gplaces.parse_maps_url(PHONE_LINK)
    assert p["name"] == "2 Yishun Walk, HomeTeamNS Khatib, Singapore 767944"
    assert p["lat"] is None and p["lng"] is None
    assert abs(p["near_lat"] - 1.42) < 0.1 and abs(p["near_lng"] - 103.85) < 0.1  # Singapore, within a few km
    assert gplaces.guess_area_name(p["name"]) == "Singapore"
    assert gplaces.guess_area_name("Fu He Hui, 1037 Yuyuan Rd, Shanghai, China, 200050") == "China"
    assert gplaces.guess_area_name("") == ""
    # A laptop link has exact coordinates, so no rough area is needed.
    exact = gplaces.parse_maps_url("https://www.google.com/maps/place/X/@1.3,103.8,17z/data=!1s0x31da15a34c552e0b:0x1!3d1.30!4d103.80")
    assert exact["lat"] == 1.30 and exact["near_lat"] is None
    assert gplaces.area_of_feature(0x60188bbd9009ec09)[0] == __import__("pytest").approx(35.6587, abs=0.01)  # Tokyo Tower


def test_phone_link_saves_under_the_right_destination_without_a_key(alice, monkeypatch):
    async def expand(url):
        return PHONE_LINK
    monkeypatch.setattr(gplaces, "expand_maps_url", expand)
    short = "https://maps.app.goo.gl/irQ9gyWfnAzcs8dj9?g_st=ac"

    r = alice.post("/api/resolve-link", json={"url": short}).json()
    assert r["lat"] is None and r["near_lat"] and r["joins"] == {"id": None, "name": "Singapore", "km": None}

    body = {"name": "HomeTeamNS Khatib", "google_maps_url": short, "near_lat": r["near_lat"], "near_lng": r["near_lng"],
            "destination_name": "Singapore"}
    first = alice.post("/api/places", json=body).json()
    assert first["destination"]["name"] == "Singapore" and first["place"]["located"] is False
    assert first["place"]["google_maps_url"] == short  # Directions can still open the exact place

    # A second phone link in the same city joins it, and the search preview says so.
    again = alice.post("/api/resolve-link", json={"url": short}).json()
    assert again["joins"]["id"] == first["destination"]["id"] and again["joins"]["km"] is None
    second = alice.post("/api/places", json={**body, "name": "Another place", "destination_name": ""}).json()
    assert second["place"]["destination_id"] == first["destination"]["id"]
    assert len(alice.get("/api/state").json()["destinations"]) == 1

    # A place with a real position nearby still joins the same destination.
    exact = alice.post("/api/places", json={"name": "Marina Bay Sands", "lat": 1.2834, "lng": 103.8607}).json()
    assert exact["place"]["destination_id"] == first["destination"]["id"] and exact["place"]["located"] is True


# ── countries ─────────────────────────────────────────────────────────────
def test_country_is_read_from_the_end_of_a_full_address():
    from gplaces import country_from_address as c
    assert c("400 Orchard Rd, #04-02 LaPasta, Orchard Towers, Singapore 238875") == "Singapore"
    assert c("1 Chome-1-2 Oshiage, Sumida City, Tokyo 131-0045, Japan") == "Japan"
    assert c("221B Baker St, London NW1 6XE, UK") == "United Kingdom"
    assert c("1 Infinite Loop, Cupertino, CA 95014, USA") == "United States"
    assert c("LaPasta, Orchard Towers") == ""       # a name, not an address
    assert c("LaPasta") == "" and c("") == ""
    assert c("12 Some Rd, Area, 238875") == ""       # nothing but a postcode at the end


def test_a_place_filed_from_a_phone_link_keeps_its_address_and_country(alice):
    r = alice.post("/api/places", json={"name": "LaPasta", "near_lat": 1.3, "near_lng": 103.83, "destination_name": "Singapore",
                                        "address": "400 Orchard Rd, #04-02 LaPasta, Orchard Towers, Singapore 238875"})
    assert r.status_code == 200, r.text
    place = r.json()["place"]
    assert place["name"] == "LaPasta" and place["country"] == "Singapore" and place["address"].startswith("400 Orchard Rd")


def test_a_destination_country_can_be_set_by_hand(alice, bob):
    dest = alice.post("/api/places", json={"name": "Warung", "destination_name": "Bali"}).json()["destination"]
    assert dest["country"] == ""
    r = alice.patch(f"/api/destinations/{dest['id']}", json={"country": "  Indonesia "})
    assert r.json()["destination"]["country"] == "Indonesia"
    assert [d["country"] for d in alice.get("/api/state").json()["destinations"]] == ["Indonesia"]
    assert bob.patch(f"/api/destinations/{dest['id']}", json={"country": "Mine"}).status_code == 404
    # It survives a backup and restore.
    backup = alice.get("/api/export").content
    restored = bob.post("/api/import", files={"file": ("backup.json", backup, "application/json")})
    assert restored.status_code == 200, restored.text
    assert [d["country"] for d in bob.get("/api/state").json()["destinations"]] == ["Indonesia"]


def test_a_new_destination_is_never_named_after_the_place_in_the_link(alice):
    link = "https://www.google.com/maps/place/Tsutaya+Books/@31.2139,121.427,17z/data=!3d31.2139!4d121.4270"
    r = alice.post("/api/resolve-link", json={"url": link}).json()
    assert r["name"] == "Tsutaya Books" and r["joins"] == {"id": None, "name": "", "km": None}


# ── the rename from Travel to Places ──────────────────────────────────────
def test_the_old_database_file_is_carried_over_once(tmp_path, monkeypatch):
    import sqlite3
    import db
    old, new = tmp_path / "travel.db", tmp_path / "places.db"
    conn = sqlite3.connect(old); conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE keep (v TEXT)"); conn.execute("INSERT INTO keep VALUES ('mine')"); conn.commit()
    (tmp_path / "travel.db-wal").touch()  # as left behind by an unclean stop
    conn.close()
    monkeypatch.setenv("DB_PATH", str(new))
    assert db.adopt_old_database() is True
    assert new.exists() and not old.exists() and not (tmp_path / "travel.db-wal").exists()
    assert sqlite3.connect(new).execute("SELECT v FROM keep").fetchone()[0] == "mine"
    assert db.adopt_old_database() is False  # nothing left to carry over

    # A database that is already there is never replaced.
    sqlite3.connect(old).execute("CREATE TABLE stray (v TEXT)")
    assert db.adopt_old_database() is False and old.exists()
    assert sqlite3.connect(new).execute("SELECT v FROM keep").fetchone()[0] == "mine"

    # Someone who chose their own file name is left alone.
    monkeypatch.setenv("DB_PATH", str(tmp_path / "custom.db"))
    assert db.adopt_old_database() is False and not (tmp_path / "custom.db").exists()


# ── Chinese place names from Google ───────────────────────────────────────
def test_syllable_by_syllable_chinese_names_are_tidied():
    from gplaces import parse_components, destination_hint, tidy_cn_name as t
    assert t("Shang Hai Shi") == "Shanghai" and t("Chang Ning Qu") == "Changning" and t("Bei Jing Shi") == "Beijing"
    assert t("Pu Dong Xin Qu") == "Pudong" and t("Zhe Jiang Sheng") == "Zhejiang"
    for untouched in ("Shanghai", "Hong Kong", "Inner Mongolia", "New York", "Wu Xian", "San Qu", "", "Xu Hui District"):
        assert t(untouched) == untouched, untouched
    comp = lambda text, kind, short="": {"longText": text, "shortText": short, "types": [kind]}
    parts = parse_components([comp("Chang Ning Qu", "sublocality_level_1"), comp("Shang Hai Shi", "locality"), comp("China", "country", "CN")])
    assert destination_hint(parts) == "Shanghai" and parts["district"] == "Changning"
    # The same spelling outside China is somebody's real name for a place and is left alone.
    parts = parse_components([comp("Shang Hai Shi", "locality"), comp("Malaysia", "country", "MY")])
    assert destination_hint(parts) == "Shang Hai Shi"


def test_names_saved_before_the_tidy_are_fixed_once(alice, bob):
    import places
    from db import db
    a = alice.post("/api/places", json={"name": "Fu He Hui", "lat": 31.2186, "lng": 121.4302, "destination_name": "Shang Hai Shi"}).json()
    b = bob.post("/api/places", json={"name": "Lost Heaven", "lat": 31.2355, "lng": 121.4900, "destination_name": "My Shang Hai Shi trip"}).json()
    with db() as conn:
        conn.execute("UPDATE places SET country='China', city='Shang Hai Shi', district='Chang Ning Qu'")
        conn.execute("DELETE FROM meta WHERE key='tidy_cn_v1'")
    assert places.tidy_saved_cn_names() == 1
    state = alice.get("/api/state").json()
    assert [d["name"] for d in state["destinations"]] == ["Shanghai"] and state["places"][0]["district"] == "Changning"
    # A name the person typed themselves is never touched, and the tidy does not run twice.
    assert [d["name"] for d in bob.get("/api/state").json()["destinations"]] == ["My Shang Hai Shi trip"]
    alice.patch(f"/api/destinations/{a['destination']['id']}", json={"name": "Shang Hai Shi"})
    assert places.tidy_saved_cn_names() == 0
    assert [d["name"] for d in alice.get("/api/state").json()["destinations"]] == ["Shang Hai Shi"]
    assert b["destination"]["name"] == "My Shang Hai Shi trip"


def test_addresses_in_china_are_tidied_too():
    from gplaces import _slim
    comp = lambda text, kind, short="": {"longText": text, "shortText": short, "types": [kind]}
    place = {"id": "x", "displayName": {"text": "Fu He Hui"}, "location": {"latitude": 31.2, "longitude": 121.4},
             "formattedAddress": "1037 Yu Yuan Lu, Chang Ning Qu, Shang Hai Shi, China, 200085",
             "addressComponents": [comp("Chang Ning Qu", "sublocality_level_1"), comp("Shang Hai Shi", "locality"), comp("China", "country", "CN")]}
    assert _slim(place)["address"] == "1037 Yu Yuan Lu, Changning, Shanghai, China, 200085"
    place["addressComponents"][-1] = comp("Japan", "country", "JP")
    assert _slim(place)["address"] == "1037 Yu Yuan Lu, Chang Ning Qu, Shang Hai Shi, China, 200085"


# ── favorites, routes and acting on several places ────────────────────────
def test_a_place_can_be_a_favorite_and_it_survives_a_backup(alice, bob):
    p = alice.post("/api/places", json={"name": "Mong Bakery", "destination_name": "Batu Pahat"}).json()["place"]
    assert p["favorite"] is False
    assert alice.patch(f"/api/places/{p['id']}", json={"favorite": True, "visited": True}).json()["place"]["favorite"] is True
    assert bob.patch(f"/api/places/{p['id']}", json={"favorite": False}).status_code == 404
    backup = alice.get("/api/export").content
    bob.post("/api/import", files={"file": ("backup.json", backup, "application/json")})
    restored = bob.get("/api/state").json()["places"][0]
    assert restored["favorite"] is True and restored["visited"] is True
    assert alice.patch(f"/api/places/{p['id']}", json={"favorite": False}).json()["place"]["favorite"] is False


def test_several_places_at_once(alice, bob):
    ids = [alice.post("/api/places", json={"name": f"Stop {i}", "lat": 1.28 + i / 100, "lng": 103.85, "destination_name": "Singapore"}).json()["place"]["id"] for i in range(4)]
    theirs = bob.post("/api/places", json={"name": "Bob's", "destination_name": "Tokyo"}).json()["place"]["id"]
    assert alice.post("/api/places/bulk", json={"ids": ids[:2] + [theirs], "action": "visited"}).json() == {"changed": 2}
    state = alice.get("/api/state").json()
    assert sorted(p["id"] for p in state["places"] if p["visited"]) == ids[:2]
    assert bob.get("/api/state").json()["places"][0]["visited"] is False  # someone else's place is left alone
    assert alice.post("/api/places/bulk", json={"ids": ids[:1], "action": "unvisited"}).json() == {"changed": 1}
    assert alice.post("/api/places/bulk", json={"ids": ids[:3] + [theirs], "action": "delete"}).json() == {"changed": 3}
    assert [p["id"] for p in alice.get("/api/state").json()["places"]] == ids[3:]
    assert len(bob.get("/api/state").json()["places"]) == 1
    # Deleting the last place takes the empty destination with it, as deleting one by one does.
    alice.post("/api/places/bulk", json={"ids": ids[3:], "action": "delete"})
    assert alice.get("/api/state").json()["destinations"] == []
    for bad in ({"ids": [], "action": "delete"}, {"ids": ids, "action": "explode"}, {"ids": list(range(600)), "action": "delete"}):
        assert alice.post("/api/places/bulk", json=bad).status_code == 422


def test_routes_are_saved_and_kept(alice, bob):
    made = [alice.post("/api/places", json={"name": f"Stop {i}", "lat": 1.28 + i / 100, "lng": 103.85, "destination_name": "Singapore"}).json() for i in range(3)]
    dest, ids = made[0]["destination"]["id"], [m["place"]["id"] for m in made]
    other = alice.post("/api/places", json={"name": "Elsewhere", "lat": 35.6, "lng": 139.7, "destination_name": "Tokyo"}).json()["place"]["id"]
    routes = lambda who=alice: who.get("/api/state").json()["routes"]
    assert routes() == [] and "route" not in made[0]["destination"]
    # A person keeps several, each with a name. Left unnamed they are numbered.
    one = alice.post("/api/routes", json={"ids": [ids[2], ids[0]], "start": ids[2]}).json()["route"]
    assert one == {"id": one["id"], "name": "Route 1", "done": "", "ids": [ids[2], ids[0]], "start": ids[2], "here": None, "label": ""}
    two = alice.post("/api/routes", json={"ids": ids, "here": {"lat": 1.3, "lng": 103.8}}).json()["route"]
    assert (two["name"], two["start"], two["here"]) == ("Route 2", "me", {"lat": 1.3, "lng": 103.8})
    # A start that was searched for is a named point. It is kept with the route, not added to the places.
    three = alice.post("/api/routes", json={"ids": ids, "here": {"lat": 1.2838, "lng": 103.8591}, "label": " Marina Bay Sands ", "name": "  Day   1 "}).json()["route"]
    assert (three["name"], three["start"], three["label"]) == ("Day 1", "point", "Marina Bay Sands")
    assert len(alice.get("/api/state").json()["places"]) == 4
    assert [r["name"] for r in routes()] == ["Route 1", "Route 2", "Day 1"] and routes(bob) == []
    assert alice.post("/api/routes", json={"ids": ids, "here": {"lat": 1.3, "lng": 103.8}, "label": "x" * 121}).status_code == 422
    # Only places this person saved, a start that is on the route, and somewhere to start from.
    assert alice.post("/api/routes", json={"ids": [ids[0], 99999], "start": ids[0]}).status_code == 400
    assert alice.post("/api/routes", json={"ids": ids[:2], "start": ids[2]}).status_code == 400
    assert alice.post("/api/routes", json={"ids": ids}).status_code == 400
    assert bob.post("/api/routes", json={"ids": ids, "start": ids[0]}).status_code == 400
    # Renaming, and nobody else's.
    assert alice.patch(f"/api/routes/{two['id']}", json={"name": " Food crawl "}).json()["route"]["name"] == "Food crawl"
    assert alice.patch(f"/api/routes/{two['id']}", json={"name": "   "}).status_code == 400
    assert bob.patch(f"/api/routes/{two['id']}", json={"name": "Mine"}).status_code == 404
    assert bob.delete(f"/api/routes/{two['id']}").status_code == 404 and bob.post(f"/api/routes/{two['id']}/done").status_code == 404
    assert bob.post(f"/api/routes/{two['id']}/reopen", json={}).status_code == 404
    # A route can be given other stops and another start. It keeps its name unless one is sent.
    changed = alice.put(f"/api/routes/{two['id']}", json={"ids": [ids[1], ids[0]], "start": ids[1]}).json()["route"]
    assert (changed["id"], changed["name"], changed["ids"], changed["start"], changed["here"]) == (two["id"], "Food crawl", [ids[1], ids[0]], ids[1], None)
    assert alice.put(f"/api/routes/{two['id']}", json={"ids": ids, "here": {"lat": 1.3, "lng": 103.8}, "name": "Lunch"}).json()["route"]["name"] == "Lunch"
    assert alice.put(f"/api/routes/{two['id']}", json={"ids": [ids[0], 99999], "start": ids[0]}).status_code == 400
    assert bob.put(f"/api/routes/{two['id']}", json={"ids": ids, "start": ids[0]}).status_code == 404
    alice.patch(f"/api/routes/{two['id']}", json={"name": "Food crawl"})
    # A freed number is used again.
    assert alice.delete(f"/api/routes/{one['id']}").json() == {"ok": True}
    assert alice.post("/api/routes", json={"ids": ids[:2], "start": ids[0]}).json()["route"]["name"] == "Route 1"
    # Done marks the stops still to visit as visited, and keeps the route as a finished one. Others are untouched.
    alice.patch(f"/api/places/{ids[0]}", json={"visited": True})
    visited = lambda: sorted(p["id"] for p in alice.get("/api/state").json()["places"] if p["visited"])
    assert sorted(alice.post(f"/api/routes/{three['id']}/done").json()["visited"]) == [ids[1], ids[2]]
    assert visited() == ids
    assert {r["name"]: bool(r["done"]) for r in routes()} == {"Food crawl": False, "Day 1": True, "Route 1": False}
    # Undo puts back only what Done changed. Reopening on its own puts every stop back.
    alice.post(f"/api/routes/{three['id']}/reopen", json={"ids": [ids[1], ids[2], other]})
    assert visited() == ids[:1] and not any(r["done"] for r in routes())
    alice.post(f"/api/routes/{three['id']}/done")
    assert sorted(alice.post(f"/api/routes/{three['id']}/reopen", json={}).json()["unvisited"]) == ids and visited() == []
    # A backup does not carry routes, because place ids change on restore.
    exported = json.loads(alice.get("/api/export").content)
    assert "routes" not in exported and all("route" not in d for d in exported["destinations"])
    # Routes go with their last place.
    alice.post("/api/places/bulk", json={"ids": ids, "action": "delete"})
    assert routes() == []


def test_a_route_from_the_single_route_days_is_carried_over(alice):
    import sqlite3, os
    from db import db_path, init_db
    made = alice.post("/api/places", json={"name": "Stop", "lat": 1.28, "lng": 103.85, "destination_name": "Singapore"}).json()
    dest, pid = made["destination"]["id"], made["place"]["id"]
    old = json.dumps({"ids": [pid], "start": "me", "here": {"lat": 1.3, "lng": 103.8}, "label": ""})
    conn = sqlite3.connect(db_path()); conn.execute("UPDATE destinations SET route=? WHERE id=?", (old, dest)); conn.commit(); conn.close()
    init_db(); init_db()  # starting twice must not copy it twice
    routes = alice.get("/api/state").json()["routes"]
    assert [(r["name"], r["ids"], r["start"], r["done"]) for r in routes] == [("Route 1", [pid], "me", "")]


def test_a_route_can_run_through_several_destinations(alice):
    save = lambda name, lat, where: alice.post("/api/places", json={"name": name, "lat": lat, "lng": 103.8, "destination_name": where}).json()
    bugis, mall, kopi = save("Bugis+", 1.30, "Singapore"), save("Mid Valley", 2.50, "Johor Bahru"), save("Kopi", 3.85, "Batu Pahat")
    ids = [m["place"]["id"] for m in (bugis, mall, kopi)]
    sg, jb, bp = [m["destination"]["id"] for m in (bugis, mall, kopi)]
    assert len({sg, jb, bp}) == 3
    one = alice.post("/api/routes", json={"ids": ids, "start": ids[0]}).json()["route"]
    kept = lambda: [r["id"] for r in alice.get("/api/state").json()["routes"]]
    # It outlives the destination it began in, however that goes: merged, or emptied place by place.
    assert alice.post(f"/api/destinations/{sg}/merge", json={"into": jb}).status_code == 200 and kept() == [one["id"]]
    alice.post("/api/places/bulk", json={"ids": ids[:2], "action": "delete"})
    assert [d["id"] for d in alice.get("/api/state").json()["destinations"]] == [bp] and kept() == [one["id"]]
    assert alice.post(f"/api/routes/{one['id']}/done").json()["visited"] == ids[2:]
    alice.delete(f"/api/places/{ids[2]}")
    assert kept() == []


def test_adding_a_place_already_saved_says_where_it_is(alice, fake_google):
    first = alice.post("/api/places", json={"google_place_id": "gid_midvalley_05"}).json()
    found = alice.get("/api/search", params={"q": "Mid Valley"}).json()["results"][0]
    assert found["saved_id"] == first["place"]["id"]
    again = alice.post("/api/places", json={"google_place_id": "gid_midvalley_05"}).json()
    assert again["duplicate"] is True and again["destination"] == first["destination"]


def test_several_places_can_be_moved_to_another_destination(alice, bob):
    made = [alice.post("/api/places", json={"name": f"Stop {i}", "lat": 1.28 + i / 100, "lng": 103.85, "destination_name": "Singapore"}).json() for i in range(3)]
    sg, ids = made[0]["destination"]["id"], [m["place"]["id"] for m in made]
    tokyo = alice.post("/api/places", json={"name": "Elsewhere", "lat": 35.6, "lng": 139.7, "destination_name": "Tokyo"}).json()["destination"]["id"]
    theirs = bob.post("/api/places", json={"name": "Bob's", "destination_name": "Osaka"}).json()
    # To an existing destination. Someone else's place and someone else's destination are out of reach.
    r = alice.post("/api/places/bulk", json={"ids": ids[:1] + [theirs["place"]["id"]], "action": "move", "destination_id": tokyo}).json()
    assert r["changed"] == 1 and r["destination"]["id"] == tokyo
    assert alice.post("/api/places/bulk", json={"ids": ids, "action": "move", "destination_id": theirs["destination"]["id"]}).status_code == 404
    assert alice.post("/api/places/bulk", json={"ids": ids, "action": "move"}).status_code == 400
    assert bob.get("/api/state").json()["places"][0]["destination_id"] == theirs["destination"]["id"]
    # To a new one, named by the person and centred on what was moved.
    r = alice.post("/api/places/bulk", json={"ids": ids[1:], "action": "move", "destination_name": " Sentosa "}).json()
    assert r["destination"]["name"] == "Sentosa" and abs(r["destination"]["lat"] - 1.295) < 0.001
    state = alice.get("/api/state").json()
    assert {p["id"]: p["destination_id"] for p in state["places"] if p["id"] in ids} == {ids[0]: tokyo, ids[1]: r["destination"]["id"], ids[2]: r["destination"]["id"]}
    # Moving everything out is a merge: the emptied destination goes.
    assert sg not in [d["id"] for d in state["destinations"]]
    # An existing name is reused, not duplicated.
    again = alice.post("/api/places/bulk", json={"ids": ids[:1], "action": "move", "destination_name": "sentosa"}).json()
    assert again["destination"]["id"] == r["destination"]["id"]


def test_several_places_can_be_made_favorites(alice, bob):
    ids = [alice.post("/api/places", json={"name": f"Stop {i}", "destination_name": "Singapore"}).json()["place"]["id"] for i in range(3)]
    theirs = bob.post("/api/places", json={"name": "Bob's", "destination_name": "Osaka"}).json()["place"]["id"]
    assert alice.post("/api/places/bulk", json={"ids": ids[:2] + [theirs], "action": "favorite"}).json() == {"changed": 2}
    stars = {p["id"]: p["favorite"] for p in alice.get("/api/state").json()["places"]}
    assert stars == {ids[0]: True, ids[1]: True, ids[2]: False}
    assert bob.get("/api/state").json()["places"][0]["favorite"] is False
    assert alice.post("/api/places/bulk", json={"ids": ids, "action": "unfavorite"}).json() == {"changed": 3}
    assert not any(p["favorite"] for p in alice.get("/api/state").json()["places"])


def test_googles_codes_for_a_place_are_kept(alice, fake_google):
    # The main code first, no repeats, and nothing that is not a plain code.
    assert gplaces.type_codes({"primaryType": "cafe", "types": ["food", "cafe", "store", "Not A Code", 7, "x" * 61]}) == ["cafe", "food", "store"]
    assert gplaces.type_codes({}) == []
    gid = alice.get("/api/search", params={"q": "Fu He Hui"}).json()["results"][0]["google_place_id"]
    place = alice.post("/api/places", json={"google_place_id": gid}).json()["place"]
    assert place["types"][:2] == ["vegetarian_restaurant", "restaurant"]
    # A place saved by hand has none, and one saved before codes were kept gains them on refresh.
    assert alice.post("/api/places", json={"name": "By hand", "destination_name": "Anywhere"}).json()["place"]["types"] == []
    import sqlite3
    from db import db_path
    conn = sqlite3.connect(db_path()); conn.execute("UPDATE places SET types='[]' WHERE id=?", (place["id"],)); conn.commit(); conn.close()
    assert alice.post(f"/api/places/{place['id']}/refresh").json()["place"]["types"][0] == "vegetarian_restaurant"


def test_a_place_is_grouped_under_the_place_it_is_in(alice, bob, fake_google):
    save = lambda who, gid: who.post("/api/places", json={"google_place_id": gid}).json()["place"]
    parent_of = lambda pid: next(p for p in alice.get("/api/state").json()["places"] if p["id"] == pid)["parent_id"]
    assert gplaces.containing_ids({"containingPlaces": [{"name": "places/gid_midvalley_05", "id": "gid_midvalley_05"}, {"id": "no"}, "junk", {"id": "gid_midvalley_05"}]}) == ["gid_midvalley_05"]
    # Google says the restaurant is in the mall. Whichever is saved first, they end up grouped.
    sumido = save(alice, "gid_sumido_00006")
    assert sumido["parent_id"] is None
    mall = save(alice, "gid_midvalley_05")
    assert parent_of(sumido["id"]) == mall["id"] and parent_of(mall["id"]) is None
    theirs = bob.post("/api/places", json={"name": "Bob's", "lat": 1.5004, "lng": 103.7769, "destination_name": "Johor Bahru"}).json()["place"]
    # By hand: another place in the same destination, one level deep.
    stall = alice.post("/api/places", json={"name": "Stall", "lat": 1.5004, "lng": 103.7769, "destination_id": mall["destination_id"]}).json()["place"]
    assert alice.patch(f"/api/places/{stall['id']}", json={"parent_id": mall["id"]}).json()["place"]["parent_id"] == mall["id"]
    assert alice.patch(f"/api/places/{stall['id']}", json={"parent_id": stall["id"]}).status_code == 400
    assert alice.patch(f"/api/places/{mall['id']}", json={"parent_id": stall["id"]}).status_code == 400          # the mall heads a group
    other = alice.post("/api/places", json={"name": "Loose", "lat": 1.5010, "lng": 103.7775, "destination_id": mall["destination_id"]}).json()["place"]
    assert alice.patch(f"/api/places/{other['id']}", json={"parent_id": stall["id"]}).status_code == 400         # the stall is already under the mall
    tokyo = alice.post("/api/places", json={"name": "Far", "lat": 35.6, "lng": 139.7, "destination_name": "Tokyo"}).json()["place"]
    assert alice.patch(f"/api/places/{other['id']}", json={"parent_id": tokyo["id"]}).status_code == 400         # another destination
    assert bob.patch(f"/api/places/{stall['id']}", json={"parent_id": 0}).status_code == 404
    assert alice.patch(f"/api/places/{other['id']}", json={"parent_id": theirs["id"]}).status_code == 404                 # someone else's place
    # Taken out by hand, it stays out: Google's word does not put it back.
    assert alice.patch(f"/api/places/{sumido['id']}", json={"parent_id": 0}).json()["place"]["parent_id"] is None
    alice.post(f"/api/places/{sumido['id']}/refresh")
    assert parent_of(sumido["id"]) is None
    assert alice.patch(f"/api/places/{sumido['id']}", json={"parent_id": mall["id"]}).json()["place"]["parent_id"] == mall["id"]
    # A group does not reach across destinations, and does not outlive the place at its head.
    alice.patch(f"/api/places/{stall['id']}", json={"destination_id": tokyo["destination_id"]})
    assert parent_of(stall["id"]) is None and parent_of(sumido["id"]) == mall["id"]
    assert all("parent_id" not in p for p in json.loads(alice.get("/api/export").content)["places"])
    alice.delete(f"/api/places/{mall['id']}")
    assert parent_of(sumido["id"]) is None
