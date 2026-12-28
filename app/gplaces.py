"""Google Places client. The API key never leaves this module:
it is sent in a request header only, and never placed in a URL or a response."""
import math
import re
from urllib.parse import parse_qs, unquote_plus, urlparse

import httpx

BASE = "https://places.googleapis.com/v1"
TIMEOUT = 10

# Search list: cheap fields only. Full details are fetched once, when a place is saved.
SEARCH_MASK = ",".join(
    f"places.{f}" for f in
    ["id", "displayName", "formattedAddress", "location", "primaryTypeDisplayName", "addressComponents", "primaryType", "types"]
)
DETAIL_MASK = ",".join([
    "id", "displayName", "formattedAddress", "location", "addressComponents", "primaryTypeDisplayName",
    "primaryType", "types", "containingPlaces",  # billed in the tier the fields above are already in
    "googleMapsUri", "internationalPhoneNumber", "websiteUri", "rating", "userRatingCount", "priceLevel",
    "regularOpeningHours", "utcOffsetMinutes", "photos",
])
REFRESH_MASK = ",".join([
    "primaryType", "types", "containingPlaces",
    "googleMapsUri", "internationalPhoneNumber", "websiteUri", "rating", "userRatingCount", "priceLevel",
    "regularOpeningHours", "utcOffsetMinutes", "photos",
])

# Language to ask for when fetching the name and address a local would recognise.
LOCAL_LANG = {
    "CN": "zh-CN", "TW": "zh-TW", "HK": "zh-HK", "MO": "zh-HK", "JP": "ja", "KR": "ko", "TH": "th",
    "VN": "vi", "ID": "id", "FR": "fr", "IT": "it", "ES": "es", "PT": "pt", "DE": "de", "GR": "el",
    "TR": "tr", "RU": "ru", "EG": "ar", "AE": "ar", "IL": "he", "KH": "km", "LA": "lo", "MM": "my",
    "NP": "ne", "LK": "si", "BR": "pt-BR", "MX": "es", "NL": "nl", "CZ": "cs", "PL": "pl", "HU": "hu",
}
CITY_STATES = {"SG", "HK", "MO", "MC", "VA", "GI"}
PRICE = {
    "PRICE_LEVEL_FREE": "Free", "PRICE_LEVEL_INEXPENSIVE": "$", "PRICE_LEVEL_MODERATE": "$$",
    "PRICE_LEVEL_EXPENSIVE": "$$$", "PRICE_LEVEL_VERY_EXPENSIVE": "$$$$",
}
PHOTO_NAME = re.compile(r"^places/[A-Za-z0-9_-]+/photos/[A-Za-z0-9_-]+$")
PLACE_ID = re.compile(r"^[A-Za-z0-9_-]{10,300}$")


class GoogleError(Exception):
    pass


def _headers(key, mask=None, lang=None):
    h = {"X-Goog-Api-Key": key, "Content-Type": "application/json"}
    if mask:
        h["X-Goog-FieldMask"] = mask
    if lang:
        h["Accept-Language"] = lang
    return h


async def _request(method, url, key, mask=None, lang=None, **kw):
    if not key:
        raise GoogleError("Google lookup is not set up for your account")
    try:
        # No redirects: this request carries the key, and it must only ever reach places.googleapis.com.
        async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False) as client:
            resp = await client.request(method, url, headers=_headers(key, mask, lang), **kw)
    except (httpx.RequestError, httpx.InvalidURL):
        raise GoogleError("Could not reach Google")
    if resp.status_code != 200:
        raise GoogleError(f"Google returned {resp.status_code}")
    return resp


async def check_key(key):
    """Try a key once with the cheapest possible call. Returns a message when it does not work."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False) as client:
            resp = await client.post(f"{BASE}/places:searchText", headers=_headers(key, "places.id"),
                                     json={"textQuery": "Singapore", "maxResultCount": 1})
    except (httpx.RequestError, httpx.InvalidURL):
        return "Could not reach Google to test the key. Try again in a moment."
    if resp.status_code == 200:
        return None
    return "Google did not accept this key. Check that Places API (New) is enabled for it and billing is set up."


# ── address parsing ────────────────────────────────────────
def parse_components(components):
    out = {"country": "", "country_code": "", "locality": "", "postal_town": "", "admin1": "", "admin2": "", "district": ""}
    for c in components or []:
        types = c.get("types", [])
        text = c.get("longText", "")
        if "country" in types:
            out["country"], out["country_code"] = text, c.get("shortText", "")
        elif "locality" in types:
            out["locality"] = text
        elif "postal_town" in types:
            out["postal_town"] = text
        elif "administrative_area_level_1" in types:
            out["admin1"] = text
        elif "administrative_area_level_2" in types:
            out["admin2"] = text
        elif "sublocality_level_1" in types:
            out["district"] = text
        elif ("sublocality" in types or "neighborhood" in types) and not out["district"]:
            out["district"] = text
    if out["country_code"] == "CN":
        for key in ("locality", "postal_town", "admin1", "admin2", "district"):
            out[key] = tidy_cn_name(out[key])
    return out


CN_SUFFIXES = {"Shi", "Qu", "Xian", "Sheng"}  # city, district, county, province


def tidy_cn_name(text):
    """Google sometimes spells Chinese areas syllable by syllable: "Shang Hai Shi", "Chang Ning Qu".
    Turn those into the usual English form, "Shanghai" and "Changning". Anything else is left alone."""
    words = (text or "").split()
    if len(words) < 3 or words[-1] not in CN_SUFFIXES:
        return text
    if not all(w.isascii() and w.isalpha() and w[0].isupper() and len(w) <= 6 for w in words):
        return text
    stem = words[:-2] if words[-2:] == ["Xin", "Qu"] else words[:-1]  # "Pu Dong Xin Qu" is Pudong New Area
    return "".join(stem).capitalize() if len(stem) >= 2 else text


def destination_hint(parts):
    """Best guess at what a traveller would call this area. Only a suggestion: the user can rename."""
    if parts["country_code"] in CITY_STATES:
        return parts["country"]
    if parts["country_code"] == "JP" and parts["admin1"] == "Tokyo":
        return "Tokyo"  # Google reports the ward ("Shibuya City") as the locality
    return parts["postal_town"] or parts["locality"] or parts["admin1"] or parts["admin2"] or parts["country"]


def _slim(p):
    loc = p.get("location", {})
    parts = parse_components(p.get("addressComponents"))
    address = p.get("formattedAddress", "")
    if parts["country_code"] == "CN":  # "..., Chang Ning Qu, Shang Hai Shi, China" reads better tidied
        address = ", ".join(tidy_cn_name(part) for part in address.split(", "))
    return {
        "google_place_id": p.get("id", ""),
        "name": (p.get("displayName") or {}).get("text", ""),
        "address": address,
        "lat": loc.get("latitude"), "lng": loc.get("longitude"),
        "place_type": (p.get("primaryTypeDisplayName") or {}).get("text", ""),
        "types": type_codes(p),
        "district": parts["district"] or parts["locality"],
        "country": parts["country"], "country_code": parts["country_code"],
        "hint": destination_hint(parts),
    }


TYPE_CODE = re.compile(r"^[a-z0-9_]{1,60}$")


def type_codes(p):
    """Google's codes for what a place is, such as "cafe" or "lodging". The main one comes first."""
    seen = []
    for code in [p.get("primaryType"), *(p.get("types") or [])]:
        if isinstance(code, str) and TYPE_CODE.match(code) and code not in seen:
            seen.append(code)
    return seen[:30]


def containing_ids(p):
    """The Google ids of the places this one sits in, such as the mall around a shop."""
    seen = []
    for entry in p.get("containingPlaces") or []:
        gid = entry.get("id") if isinstance(entry, dict) else None
        if isinstance(gid, str) and PLACE_ID.match(gid) and gid not in seen:
            seen.append(gid)
    return seen[:10]


def _extras(p):
    hours = p.get("regularOpeningHours") or {}
    return {
        "types": type_codes(p),
        "containing": containing_ids(p),
        "google_maps_url": p.get("googleMapsUri", ""),
        "phone": p.get("internationalPhoneNumber", ""),
        "website": p.get("websiteUri", ""),
        "rating": p.get("rating", 0) or 0,
        "rating_count": p.get("userRatingCount", 0) or 0,
        "price_level": PRICE.get(p.get("priceLevel", ""), ""),
        "hours": hours.get("weekdayDescriptions", []),
        "periods": hours.get("periods", []),
        "utc_offset": p.get("utcOffsetMinutes"),
        "photos": [ph["name"] for ph in (p.get("photos") or [])[:8] if PHOTO_NAME.match(ph.get("name", ""))],
    }


# ── calls ──────────────────────────────────────────────────
async def search_text(query, near=None, *, key):
    body = {"textQuery": query[:200], "maxResultCount": 6}
    if near:
        body["locationBias"] = {"circle": {"center": {"latitude": near[0], "longitude": near[1]}, "radius": 2000.0}}
    resp = await _request("POST", f"{BASE}/places:searchText", key, SEARCH_MASK, json=body)
    return [_slim(p) for p in resp.json().get("places", []) if p.get("location")]


async def details(place_id, *, key):
    if not PLACE_ID.match(place_id or ""):
        raise GoogleError("Invalid place id")
    resp = await _request("GET", f"{BASE}/places/{place_id}", key, DETAIL_MASK)
    p = resp.json()
    out = {**_slim(p), **_extras(p), "local_name": "", "local_address": ""}
    lang = LOCAL_LANG.get(out["country_code"])
    if lang:
        try:
            r = await _request("GET", f"{BASE}/places/{place_id}", key, "displayName,formattedAddress",
                               params={"languageCode": lang})
            local = r.json()
            name = (local.get("displayName") or {}).get("text", "")
            out["local_name"] = name if name != out["name"] else ""
            addr = local.get("formattedAddress", "")
            out["local_address"] = addr if addr != out["address"] else ""
        except GoogleError:
            pass
    return out


async def refresh(place_id, *, key):
    if not PLACE_ID.match(place_id or ""):
        raise GoogleError("Invalid place id")
    resp = await _request("GET", f"{BASE}/places/{place_id}", key, REFRESH_MASK)
    return _extras(resp.json())


async def photo(photo_name, width, *, key):
    if not PHOTO_NAME.match(photo_name or ""):
        raise GoogleError("Invalid photo")
    width = max(100, min(int(width), 1600))
    # Step 1, with the key: ask where the image lives instead of being redirected to it.
    meta = await _request("GET", f"{BASE}/{photo_name}/media", key,
                          params={"maxWidthPx": width, "skipHttpRedirect": "true"})
    try:
        uri = meta.json().get("photoUri", "")
    except ValueError:
        uri = ""
    host = (urlparse(uri).hostname or "").lower()
    if not uri.startswith("https://") or not host.endswith((".googleusercontent.com", ".google.com", ".ggpht.com")):
        raise GoogleError("Unexpected photo response")
    # Step 2, without the key: fetch the image itself.
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=True) as client:
            resp = await client.get(uri)
    except (httpx.RequestError, httpx.InvalidURL):
        raise GoogleError("Could not reach Google")
    ctype = resp.headers.get("content-type", "").split(";")[0]
    if resp.status_code != 200 or not ctype.startswith("image/"):
        raise GoogleError("Unexpected photo response")
    return resp.content, ctype


# ── Google Maps links (work without an API key) ────────────
def _maps_host(url):
    try:
        u = urlparse(url)
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or not u.hostname:
        return None
    host = u.hostname.lower()
    if host == "maps.app.goo.gl":
        return "short"
    if host == "goo.gl" and u.path.startswith("/maps"):
        return "short"
    if re.fullmatch(r"(www\.|maps\.)?google\.[a-z]{2,3}(\.[a-z]{2})?", host) and (
        host.startswith("maps.") or u.path.startswith("/maps")
    ):
        return "full"
    return None


def is_maps_url(url):
    return _maps_host(url) is not None


FEATURE_ID = re.compile(r"!1s0x([0-9a-f]{8,16}):0x[0-9a-f]+", re.I)


def area_of_feature(cell_id):
    """Rough location of a Google feature id.

    Links shared from the Google Maps phone app carry no coordinates, only an id
    whose first half is an S2 cell. Its centre is typically within a few kilometres
    of the place: good enough to pick a destination, never good enough for a pin.
    """
    face = cell_id >> 61
    if face > 5:
        return None
    pos_to_ij = ((0, 1, 3, 2), (0, 2, 3, 1), (3, 2, 0, 1), (3, 1, 0, 2))
    pos_to_orientation = (1, 0, 0, 3)
    i = j = 0
    orientation = face & 1
    for k in range(29, -1, -1):
        pos = (cell_id >> (2 * k + 1)) & 3
        ij = pos_to_ij[orientation][pos]
        i, j = (i << 1) | (ij >> 1), (j << 1) | (ij & 1)
        orientation ^= pos_to_orientation[pos]

    def st_to_uv(s):
        return (4 * s * s - 1) / 3 if s >= 0.5 else (1 - 4 * (1 - s) * (1 - s)) / 3

    u, v = st_to_uv((i + 0.5) / (1 << 30)), st_to_uv((j + 0.5) / (1 << 30))
    x, y, z = ((1, u, v), (-u, 1, v), (-u, -v, 1), (-1, -v, -u), (v, -1, -u), (v, u, -1))[face]
    return math.degrees(math.atan2(z, math.hypot(x, y))), math.degrees(math.atan2(y, x))


def guess_area_name(text):
    """A starting suggestion for a destination name, from the tail of an address. The user can change it."""
    for part in reversed([p.strip() for p in (text or "").split(",")]):
        words = [w for w in part.split() if not any(ch.isdigit() for ch in w)]
        if words:
            return " ".join(words)[:80]
    return ""


COUNTRY_ALIASES = {"uk": "United Kingdom", "usa": "United States", "us": "United States", "uae": "United Arab Emirates"}


def country_from_address(address):
    """The country at the end of a full street address, or "" when the text is not clearly one.

    Used for places filed without a Google lookup, where the address in a Maps link is all there is.
    """
    parts = [p.strip() for p in (address or "").split(",") if p.strip()]
    if len(parts) < 3:  # "LaPasta, Orchard Towers" is a name, not an address
        return ""
    tail = " ".join(w for w in parts[-1].split() if not any(ch.isdigit() for ch in w)).strip()
    if not 2 <= len(tail) <= 40 or not all(ch.isalpha() or ch in " .'-" for ch in tail):
        return ""
    return COUNTRY_ALIASES.get(tail.lower(), tail)


def parse_maps_url(url):
    """Pull a name and coordinates out of a full Google Maps URL.

    `lat`/`lng` are exact when the link has them. `near_lat`/`near_lng` are a rough
    area for links that only carry a feature id.
    """
    u = urlparse(url)
    qs = parse_qs(u.query)
    name, lat, lng = "", None, None
    m = re.search(r"/maps/place/([^/@]+)", u.path)
    if m:
        name = unquote_plus(m.group(1)).strip()
    m = re.search(r"!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)", url) or re.search(r"/@(-?\d+\.\d+),(-?\d+\.\d+)", url)
    if m:
        lat, lng = float(m.group(1)), float(m.group(2))
    for key in ("q", "query", "destination"):
        if key in qs and qs[key]:
            val = qs[key][0].strip()
            mm = re.fullmatch(r"(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)", val)
            if mm and lat is None:
                lat, lng = float(mm.group(1)), float(mm.group(2))
            elif not mm and not name:
                name = val
    if lat is not None and not (-90 <= lat <= 90 and -180 <= lng <= 180):
        lat = lng = None
    if re.fullmatch(r"-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?", name or ""):
        name = ""
    near = None
    if lat is None:
        m = FEATURE_ID.search(url)
        if m:
            near = area_of_feature(int(m.group(1), 16))
    return {"name": name[:200], "lat": lat, "lng": lng, "url": url,
            "near_lat": near[0] if near else None, "near_lng": near[1] if near else None}


async def expand_maps_url(url):
    """Follow a maps.app.goo.gl short link, refusing to leave Google's hosts."""
    for _ in range(5):
        kind = _maps_host(url)
        if kind == "full":
            return url
        if kind != "short":
            return None
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False) as client:
                resp = await client.get(url, headers={"User-Agent": "Mozilla/5.0"})
        except (httpx.RequestError, httpx.InvalidURL, ValueError):
            return None
        nxt = resp.headers.get("location")
        if resp.status_code not in (301, 302, 303, 307, 308) or not nxt:
            return None
        url = nxt
    return None
