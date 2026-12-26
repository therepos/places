import sqlite3
import os

import pytest
from fastapi.routing import APIRoute

import auth
import main
from conftest import make_client

PUBLIC = {"/api/auth/me", "/api/auth/login", "/api/auth/register", "/api/auth/logout", "/api/config", "/api/{rest:path}",
          # These exist for people who cannot sign in. Each is throttled and reveals nothing about accounts.
          "/api/auth/invite", "/api/auth/forgot", "/api/auth/reset", "/api/auth/verify", "/api/auth/resend"}


def test_every_data_endpoint_requires_login(anon):
    checked = 0
    for route in main.app.routes:
        if not isinstance(route, APIRoute) or not route.path.startswith("/api/") or route.path in PUBLIC:
            continue
        path = route.path
        for param in ("place_id", "dest_id", "item_id", "user_id", "invite_id"):
            path = path.replace("{%s}" % param, "1")
        for method in route.methods:
            r = anon.request(method, path)
            assert r.status_code == 401, f"{method} {path} answered {r.status_code} without a session"
            checked += 1
    assert checked >= 30


@pytest.mark.parametrize("path", [
    "/../secret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/%2e%2e%2f%2e%2e%2fsecret.txt",
    "/assets/..%2f..%2fsecret.txt", "/assets/../../secret.txt", "//etc/passwd", "/..%2f..%2f..%2f..%2f..%2fetc%2fpasswd",
    "/....//....//secret.txt", "/%2fetc%2fpasswd",
])
def test_cannot_read_files_outside_the_site(anon, path):
    r = anon.get(path)
    assert "TOP-SECRET" not in r.text
    assert "root:" not in r.text
    assert r.status_code == 404 or "INDEX" in r.text  # refused, or the app shell: never the file


def test_database_is_not_downloadable(alice, app_env):
    db_file = app_env / "data" / "places.db"
    assert db_file.is_file()
    for path in (f"/..%2f..%2f..%2f..%2f..%2f..%2f..%2f{db_file}", f"/{db_file}", f"//{db_file}"):
        r = alice.get(path)
        assert not r.content.startswith(b"SQLite format"), path


def test_static_files_are_served(anon):
    assert anon.get("/assets/app.js").text == "console.log('app')"
    assert "immutable" in anon.get("/assets/app.js").headers["cache-control"]
    assert "INDEX" in anon.get("/d/12").text
    assert anon.get("/api/nope").status_code == 404


def test_security_headers(anon):
    h = anon.get("/").headers
    assert "frame-ancestors 'none'" in h["content-security-policy"]
    assert h["x-content-type-options"] == "nosniff"
    assert anon.get("/api/auth/me").headers["cache-control"] == "no-store"
    assert anon.get("/docs").text.count("INDEX") == 1  # API docs are not exposed


def test_signup_closes_after_first_account(anon):
    assert anon.get("/api/auth/me").json()["signup"] == {"first": True, "open": True}
    assert anon.post("/api/auth/register", json={"username": "", "password": ""}).status_code == 422
    assert anon.post("/api/auth/register", json={"username": "al", "password": "short"}).status_code == 400
    assert anon.post("/api/auth/register", json={"username": "a b", "password": "long-enough-1"}).status_code == 400
    assert anon.post("/api/auth/register", json={"username": "Alice", "password": "long-enough-1"}).status_code == 200
    assert anon.get("/api/auth/me").json()["user"]["role"] == "admin"  # the first account runs the server
    with make_client() as other:
        assert other.get("/api/auth/me").json()["signup"] == {"first": False, "open": False}
        assert other.post("/api/auth/register", json={"username": "mallory", "password": "long-enough-1"}).status_code == 403
        bad = other.post("/api/auth/register", json={"username": "mallory", "password": "long-enough-1", "invite": "made-up"})
        assert bad.status_code == 403


def test_login_is_throttled(alice):
    with make_client() as c:
        codes = [c.post("/api/auth/login", json={"username": "alice", "password": "wrong"}).status_code for _ in range(10)]
        assert codes[:8] == [401] * 8 and codes[8:] == [429, 429]
        assert c.post("/api/auth/login", json={"username": "alice", "password": "alice-pass-1"}).status_code == 429


def test_session_tokens_are_hashed_and_revocable(alice, app_env):
    token = alice.cookies.get("session")
    conn = sqlite3.connect(os.environ["DB_PATH"])
    stored = [r[0] for r in conn.execute("SELECT token_hash FROM auth_sessions")]
    assert stored and token not in stored
    assert all("alice-pass-1" not in r[0] for r in conn.execute("SELECT password FROM users"))
    conn.close()

    with make_client() as second:
        assert second.post("/api/auth/login", json={"username": "alice", "password": "alice-pass-1"}).status_code == 200
        assert second.get("/api/state").status_code == 200
        r = alice.post("/api/auth/password", json={"current_password": "alice-pass-1", "new_password": "new-pass-123"})
        assert r.status_code == 200
        assert second.get("/api/state").status_code == 401  # other devices are signed out
        assert alice.get("/api/state").status_code == 200

    alice.post("/api/auth/logout")
    alice.cookies.set("session", token)
    assert alice.get("/api/state").status_code == 401


def test_expired_session_is_rejected(alice):
    conn = sqlite3.connect(os.environ["DB_PATH"])
    conn.execute("UPDATE auth_sessions SET expires='2000-01-01T00:00:00+00:00'")
    conn.commit(); conn.close()
    assert alice.get("/api/state").status_code == 401


def test_legacy_password_hash_still_works_and_is_upgraded(anon):
    import hashlib
    legacy = "abcd1234:" + hashlib.pbkdf2_hmac("sha256", b"x", b"abcd1234", 100000).hex()
    conn = sqlite3.connect(os.environ["DB_PATH"])
    conn.execute("INSERT INTO users (username,display_name,password,created) VALUES ('old','Old',?,'2025-01-01')", (legacy,))
    conn.commit(); conn.close()
    assert anon.post("/api/auth/login", json={"username": "old", "password": "x"}).status_code == 200
    conn = sqlite3.connect(os.environ["DB_PATH"])
    assert conn.execute("SELECT password FROM users WHERE username='old'").fetchone()[0].startswith(f"pbkdf2${auth.PBKDF2_ROUNDS}$")
    conn.close()


def test_users_cannot_reach_each_others_data(alice, bob, fake_google):
    place = alice.post("/api/places", json={"google_place_id": "gid_fuhehui_0001", "note": "private"}).json()
    pid, did = place["place"]["id"], place["destination"]["id"]
    item = alice.post("/api/inbox", data={"url": "https://instagram.com/p/x", "words": "secret"}).json()["item"]

    assert bob.get("/api/state").json() == {"destinations": [], "places": [], "inbox": [], "routes": []}
    for method, path, body in [
        ("PATCH", f"/api/places/{pid}", {"note": "hacked"}), ("DELETE", f"/api/places/{pid}", None),
        ("POST", f"/api/places/{pid}/refresh", None), ("GET", f"/api/places/{pid}/photo", None),
        ("PATCH", f"/api/destinations/{did}", {"name": "hacked"}), ("DELETE", f"/api/destinations/{did}", None),
        ("GET", f"/api/destinations/{did}/kml", None), ("POST", f"/api/destinations/{did}/merge", {"into": 999}),
        ("PATCH", f"/api/inbox/{item['id']}", {"done": True}), ("DELETE", f"/api/inbox/{item['id']}", None),
        ("GET", f"/api/inbox/{item['id']}/image", None),
    ]:
        assert bob.request(method, path, json=body).status_code == 404, f"{method} {path}"

    # Bob cannot file his own place under Alice's destination either.
    r = bob.post("/api/places", json={"name": "Mine", "destination_id": did})
    assert r.status_code == 404
    assert alice.get("/api/state").json()["places"][0]["note"] == "private"
    assert "private" not in bob.get("/api/export").text


def test_api_key_never_reaches_the_client(alice, fake_google):
    key = "SUPER-SECRET-KEY-123"
    pid = alice.post("/api/places", json={"google_place_id": "gid_fuhehui_0001"}).json()["place"]["id"]
    for path in ("/api/state", "/api/export", "/api/search?q=fu", "/api/auth/me", "/api/config"):
        r = alice.get(path)
        assert r.status_code == 200 and key not in r.text, path
    photo = alice.get(f"/api/places/{pid}/photo")
    assert photo.status_code == 200 and photo.headers["content-type"] == "image/jpeg"
    assert "location" not in photo.headers  # streamed, not redirected to a keyed URL
    raw = open(os.environ["DB_PATH"], "rb").read()
    assert key.encode() not in raw


def test_cross_site_writes_are_refused(alice):
    r = alice.post("/api/inbox", data={"text": "x"}, headers={"Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403
    assert alice.delete("/api/places/1", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert alice.post("/api/inbox", data={"text": "x"}, headers={"Sec-Fetch-Site": "same-site"}).status_code == 403  # sibling subdomain
    assert alice.post("/api/inbox", data={"text": "ok"}, headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200
    assert alice.get("/api/state", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200  # reads carry no risk


def test_request_bodies_are_capped(alice, anon):
    big = b"x" * (main.MAX_BODY_BYTES + 1024)
    assert alice.post("/api/import", files={"file": ("b.json", big, "application/json")}).status_code == 413

    def chunks():  # no Content-Length header: the cap must hold for streamed bodies too
        yield b'--BOUND\r\nContent-Disposition: form-data; name="file"; filename="b.json"\r\n\r\n'
        for _ in range(27):
            yield b"y" * (1024 * 1024)
        yield b"\r\n--BOUND--\r\n"
    stream = {"Content-Type": "multipart/form-data; boundary=BOUND"}
    assert alice.post("/api/import", content=chunks(), headers=stream).status_code == 413

    # A signed-out caller is turned away before any upload is read.
    assert anon.post("/api/inbox", files={"file": ("a.png", b"\x89PNG\r\n\x1a\n" + b"0" * 5000, "image/png")}).status_code == 401
    assert anon.post("/api/import", content=chunks(), headers=stream).status_code == 401


def test_imported_links_cannot_carry_scripts(alice):
    import json
    bad = {"places": [{"name": "Trap", "lat": 1.0, "lng": 1.0, "website": "javascript:alert(document.cookie)",
                       "google_maps_url": "data:text/html,<script>1</script>", "source_url": "JaVaScRiPt:alert(1)"}]}
    assert alice.post("/api/import", files={"file": ("b.json", json.dumps(bad).encode(), "application/json")}).json()["imported"] == 1
    p = alice.get("/api/state").json()["places"][0]
    assert p["website"] == "" and p["google_maps_url"] == "" and p["source_url"] == ""


def test_inbox_has_a_ceiling(alice, monkeypatch):
    import inbox
    monkeypatch.setattr(inbox, "MAX_OPEN_ITEMS", 2)
    assert alice.post("/api/inbox", data={"text": "one"}).status_code == 200
    assert alice.post("/api/inbox", data={"text": "two"}).status_code == 200
    assert alice.post("/api/inbox", data={"text": "three"}).status_code == 409


def test_unknown_and_known_usernames_fail_alike(alice):
    with make_client() as c:
        a = c.post("/api/auth/login", json={"username": "alice", "password": "nope"})
        b = c.post("/api/auth/login", json={"username": "nobody", "password": "nope"})
        assert a.status_code == b.status_code == 401 and a.json() == b.json()


def test_other_cookies_on_the_domain_do_not_break_writes(alice):
    # Real cookie jars hold cookies from other apps on the same host, in shapes strict parsers reject.
    for name, value in [("pref", "a b"), ("j", '{"a":1}'), ("na[me]", "1")]:
        alice.cookies.set(name, value)
    assert alice.get("/api/state").status_code == 200
    assert alice.post("/api/inbox", data={"text": "still works"}).status_code == 200


def test_small_requests_have_a_small_cap(anon, alice):
    big = "x" * (main.MAX_JSON_BYTES + 100)
    assert anon.post("/api/auth/login", json={"username": "a", "password": big}).status_code == 413
    assert anon.post("/api/auth/login", content=b"y" * 200000,
                     headers={"Content-Type": "multipart/form-data; boundary=B"}).status_code == 413
    assert alice.patch("/api/places/1", json={"note": big}).status_code == 413


def _req(peer, forwarded=None):
    headers = {"x-forwarded-for": forwarded} if forwarded else {}
    return type("R", (), {"client": type("C", (), {"host": peer}), "headers": headers})


def test_caller_address_behind_a_proxy(monkeypatch):
    # Nobody is believed by default, not even a caller on the local network.
    monkeypatch.delenv("TRUSTED_PROXY", raising=False)
    assert auth.client_ip(_req("8.8.8.8", "10.0.0.1")) == "8.8.8.8"
    assert auth.client_ip(_req("172.18.0.2", "198.51.100.7")) == "172.18.0.2"
    assert auth.client_ip(_req("127.0.0.1", "198.51.100.7")) == "127.0.0.1"
    # Only the named proxy is believed, and only for the address it appended last.
    monkeypatch.setenv("TRUSTED_PROXY", "172.18.0.2, 10.9.0.0/24, nonsense")
    assert auth.client_ip(_req("172.18.0.2", "198.51.100.7")) == "198.51.100.7"
    assert auth.client_ip(_req("172.18.0.2", "1.2.3.4, 198.51.100.7")) == "198.51.100.7"  # a spoofed first hop is ignored
    assert auth.client_ip(_req("10.9.0.77", "198.51.100.8")) == "198.51.100.8"
    assert auth.client_ip(_req("172.18.0.3", "198.51.100.7")) == "172.18.0.3"  # a neighbour of the proxy is not the proxy
    assert auth.client_ip(_req("172.18.0.2", "garbage")) == "172.18.0.2"
    assert auth.client_ip(_req("172.18.0.2")) == "172.18.0.2"


def test_wrong_passwords_from_elsewhere_do_not_lock_out_the_owner(alice, monkeypatch):
    monkeypatch.setattr(auth, "client_ip", lambda request: request.headers.get("x-test-caller", "?"))
    bad = {"username": "alice", "password": "wrong"}
    with make_client() as attacker:
        codes = [attacker.post("/api/auth/login", json=bad, headers={"X-Test-Caller": "203.0.113.9"}).status_code for _ in range(10)]
        assert codes[-1] == 429
    with make_client() as owner:
        ok = owner.post("/api/auth/login", json={"username": "alice", "password": "alice-pass-1"},
                        headers={"X-Test-Caller": "198.51.100.7"})
        assert ok.status_code == 200


def test_missing_asset_is_a_404_not_the_app_shell(anon):
    assert anon.get("/assets/gone-123.js").status_code == 404
    assert anon.get("/icons/nope.png").status_code == 404
    assert anon.get("/favicon.ico").status_code == 404
    assert anon.get("/%00").status_code == 200  # odd paths fall back to the shell without an error


def test_ownerless_rows_do_not_crash_or_get_filed_when_there_are_several_accounts(app_env):
    import os, sqlite3
    from db import init_db
    from test_app import OLD_SCHEMA
    path = os.environ["DB_PATH"]; os.makedirs(os.path.dirname(path))
    conn = sqlite3.connect(path); conn.executescript(OLD_SCHEMA)
    for u in ("a", "b"):
        conn.execute("INSERT INTO users (username,password,created) VALUES (?,?,?)", (u, "x:y", "2025-01-01"))
    conn.execute("INSERT INTO places (user_id,name,lat,lng,saved) VALUES (NULL,'No owner',1,1,'2025-01-01')")
    conn.execute("INSERT INTO places (user_id,name,lat,lng,saved) VALUES (0,'Orphan',2,2,'2025-01-01')")
    conn.execute("INSERT INTO places (user_id,name,lat,lng,city,saved) VALUES (1,'Mine',3,3,'Town','2025-01-01')")
    conn.commit(); conn.close()
    init_db()
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM destinations").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM places WHERE destination_id IS NULL").fetchone()[0] == 2
    conn.close()
