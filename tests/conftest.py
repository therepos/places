import os
import sys
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "app"))

# main.py reads STATIC_DIR at import time, so build a tiny fake frontend first.
_TMP = Path(tempfile.mkdtemp(prefix="travel-test-"))
STATIC = _TMP / "site" / "dist"
(STATIC / "assets").mkdir(parents=True)
(STATIC / "index.html").write_text("<!doctype html><title>Travel</title>INDEX")
(STATIC / "assets" / "app.js").write_text("console.log('app')")
(_TMP / "site" / "secret.txt").write_text("TOP-SECRET")
(_TMP / "secret.txt").write_text("TOP-SECRET")
os.environ["STATIC_DIR"] = str(STATIC)
os.environ.pop("GOOGLE_PLACES_API_KEY", None)
os.environ.pop("ALLOW_SIGNUP", None)

from fastapi.testclient import TestClient  # noqa: E402

import auth  # noqa: E402
import gplaces  # noqa: E402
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
}


def _full(gid):
    p = FAKE_PLACES[gid]
    return {
        "google_place_id": gid, "address": f"{p['district']}, {p['hint']}", **p,
        "google_maps_url": f"https://maps.google.com/?cid={gid}", "phone": "+86 21 0000 0000",
        "website": "https://example.com", "rating": 4.6, "rating_count": 1240, "price_level": "$$$",
        "hours": ["Monday: 11:30 AM – 10:00 PM"], "periods": [], "utc_offset": 480,
        "photos": ["places/abc123/photos/def456"], "local_name": "福和慧", "local_address": "愚园路1037号",
    }


@pytest.fixture
def fake_google(monkeypatch):
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "SUPER-SECRET-KEY-123")

    async def search_text(q, near=None):
        return [{k: v for k, v in _full(g).items() if k in
                 ("google_place_id", "name", "address", "lat", "lng", "place_type", "district", "country",
                  "country_code", "hint")}
                for g, p in FAKE_PLACES.items() if q.lower() in p["name"].lower()]

    async def details(gid):
        if gid not in FAKE_PLACES:
            raise gplaces.GoogleError("Google returned 404")
        return _full(gid)

    async def refresh(gid):
        f = _full(gid)
        return {k: f[k] for k in ("google_maps_url", "phone", "website", "rating", "rating_count", "price_level",
                                  "hours", "periods", "utc_offset", "photos")}

    async def photo(name, w):
        return b"\xff\xd8\xff fake jpeg", "image/jpeg"

    for fn in (search_text, details, refresh, photo):
        monkeypatch.setattr(gplaces, fn.__name__, fn)


@pytest.fixture
def app_env(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "data" / "travel.db"))
    monkeypatch.delenv("DATA_DIR", raising=False)
    auth._FAILS.clear()
    return tmp_path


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
def bob(alice, monkeypatch):
    monkeypatch.setenv("ALLOW_SIGNUP", "1")
    with make_client() as c:
        r = c.post("/api/auth/register", json={"username": "bob", "password": "bob-pass-12"})
        assert r.status_code == 200, r.text
        monkeypatch.delenv("ALLOW_SIGNUP")
        yield c
