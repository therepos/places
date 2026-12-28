import os
import sys
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "app"))

# main.py reads STATIC_DIR at import time, so build a tiny fake frontend first.
_TMP = Path(tempfile.mkdtemp(prefix="places-test-"))
STATIC = _TMP / "site" / "dist"
(STATIC / "assets").mkdir(parents=True)
(STATIC / "index.html").write_text("<!doctype html><title>Places</title>INDEX")
(STATIC / "assets" / "app.js").write_text("console.log('app')")
(_TMP / "site" / "secret.txt").write_text("TOP-SECRET")
(_TMP / "secret.txt").write_text("TOP-SECRET")
os.environ["STATIC_DIR"] = str(STATIC)
for _name in ("GOOGLE_PLACES_API_KEY", "SMTP_HOST", "SMTP_FROM", "DOMAIN", "SECRET_KEY"):
    os.environ.pop(_name, None)

from fastapi.testclient import TestClient  # noqa: E402

import auth  # noqa: E402
import gplaces  # noqa: E402
import mailer  # noqa: E402
import main  # noqa: E402

FAKE_PLACES = {
    "gid_fuhehui_0001": dict(name="Fu He Hui", lat=31.2205, lng=121.4291, hint="Shanghai", country="China",
                             country_code="CN", district="Changning", place_type="Vegetarian restaurant"),
    "gid_rockbund_0002": dict(name="Rockbund Art Museum", lat=31.2416, lng=121.4878, hint="Shanghai", country="China",
                              country_code="CN", district="Huangpu", place_type="Museum"),
    "gid_suzhou_00003": dict(name="Humble Administrator's Garden", lat=31.3260, lng=120.6260, hint="Suzhou",
                             country="China", country_code="CN", district="Gusu", place_type="Garden"),
    "gid_afuri_000004": dict(name="Afuri Ebisu", lat=35.6480, lng=139.7100, hint="Tokyo", country="Japan",
                             country_code="JP", district="Shibuya", place_type="Ramen restaurant"),
    # A mall, and a restaurant that Google says is in it.
    "gid_midvalley_05": dict(name="Mid Valley Southkey", lat=1.5003, lng=103.7768, hint="Johor Bahru", country="Malaysia",
                             country_code="MY", district="Southkey", place_type="Shopping mall"),
    "gid_sumido_00006": dict(name="Sumido", lat=1.5005, lng=103.7770, hint="Johor Bahru", country="Malaysia",
                             country_code="MY", district="Southkey", place_type="Japanese restaurant",
                             containing=["gid_midvalley_05"]),
    # Across the border from Johor Bahru, about 25 km from the mall above.
    "gid_maxwell_0007": dict(name="Maxwell Food Centre", lat=1.2803, lng=103.8447, hint="Singapore", country="Singapore",
                             country_code="SG", district="Tanjong Pagar", place_type="Hawker centre"),
}


def _full(gid):
    p = FAKE_PLACES[gid]
    return {
        "google_place_id": gid, "address": f"{p['district']}, {p['hint']}", **p,
        "google_maps_url": f"https://maps.google.com/?cid={gid}", "phone": "+86 21 0000 0000",
        "website": "https://example.com", "rating": 4.6, "rating_count": 1240, "price_level": "$$$",
        "hours": ["Monday: 11:30 AM – 10:00 PM"], "periods": [], "utc_offset": 480,
        "photos": ["places/abc123/photos/def456"], "local_name": "福和慧", "local_address": "愚园路1037号",
        "types": ["vegetarian_restaurant", "restaurant", "food", "point_of_interest", "establishment"],
        "containing": p.get("containing", []),
    }


KEYS_USED = []  # every key a lookup was made with, so tests can check whose it was


@pytest.fixture
def fake_google(monkeypatch):
    """Stands in for Google. The server-wide key belongs to the admin, as in production."""
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "SUPER-SECRET-KEY-123")
    KEYS_USED.clear()

    def need(key):
        KEYS_USED.append(key)
        if not key:
            raise gplaces.GoogleError("Google lookup is not set up for your account")

    async def check_key(key):
        return None if key.startswith("AIza") else "Google did not accept this key."

    async def search_text(q, near=None, *, key):
        need(key)
        return [{k: v for k, v in _full(g).items() if k in
                 ("google_place_id", "name", "address", "lat", "lng", "place_type", "district", "country",
                  "country_code", "hint")}
                for g, p in FAKE_PLACES.items() if q.lower() in p["name"].lower()]

    async def details(gid, *, key):
        need(key)
        if gid not in FAKE_PLACES:
            raise gplaces.GoogleError("Google returned 404")
        return _full(gid)

    async def refresh(gid, *, key):
        need(key)
        f = _full(gid)
        return {k: f[k] for k in ("google_maps_url", "phone", "website", "rating", "rating_count", "price_level",
                                  "hours", "periods", "utc_offset", "photos", "types", "containing")}

    async def photo(name, w, *, key):
        need(key)
        return b"\xff\xd8\xff fake jpeg", "image/jpeg"

    for fn in (search_text, details, refresh, photo, check_key):
        monkeypatch.setattr(gplaces, fn.__name__, fn)


@pytest.fixture
def app_env(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "data" / "places.db"))
    monkeypatch.delenv("DATA_DIR", raising=False)
    auth._HITS.clear()
    return tmp_path


@pytest.fixture
def outbox(monkeypatch):
    """Turns email on and collects what would have been sent."""
    sent = []
    monkeypatch.setenv("SMTP_HOST", "smtp.example.test")
    monkeypatch.setenv("SMTP_FROM", "places@example.test")
    monkeypatch.setenv("DOMAIN", "https://places.example.test")
    monkeypatch.setattr(mailer, "send", lambda to, subject, body: sent.append({"to": to, "subject": subject, "body": body}))
    return sent


def token_in(message):
    """The one-time token inside an emailed link."""
    return message["body"].split("token=")[1].split()[0]


def invite(admin_client):
    return admin_client.post("/api/admin/invites").json()["path"].split("token=")[1]


def confirm_email(client, outbox, email, password):
    """Give a signed-in person an address they have proved is theirs."""
    r = client.patch("/api/auth/profile", json={"email": email, "password": password})
    assert r.status_code == 200 and r.json()["verification_sent"] is True, r.text
    assert client.post("/api/auth/verify", json={"token": token_in(outbox[-1])}).status_code == 200
    outbox.clear()


def make_client():
    return TestClient(main.app, follow_redirects=False)


@pytest.fixture
def anon(app_env):
    with make_client() as c:
        yield c


@pytest.fixture
def alice(app_env):
    with make_client() as c:
        r = c.post("/api/auth/register", json={"username": "alice", "password": "alice-pass-1"})
        assert r.status_code == 200, r.text
        yield c


@pytest.fixture
def bob(alice):
    """A second person, let in by the admin's invitation."""
    with make_client() as c:
        r = c.post("/api/auth/register", json={"username": "bob", "password": "bob-pass-12", "invite": invite(alice)})
        assert r.status_code == 200, r.text
        yield c
