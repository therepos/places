"""Accounts and sessions. Every data endpoint depends on current_user."""
import hashlib
import hmac
import ipaddress
import os
import secrets
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from db import db, today

router = APIRouter(prefix="/api/auth")

COOKIE = "session"
SESSION_DAYS = 90
PBKDF2_ROUNDS = 600_000
MIN_PASSWORD = 8


# ── passwords ──────────────────────────────────────────────
def hash_password(password, rounds=PBKDF2_ROUNDS):
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), rounds).hex()
    return f"pbkdf2${rounds}${salt}${digest}"


def check_password(password, stored):
    """Accepts the current format and the legacy 'salt:hash' (100k rounds) format."""
    try:
        if stored.startswith("pbkdf2$"):
            _, rounds, salt, digest = stored.split("$")
            rounds = int(rounds)
        else:
            salt, digest = stored.split(":")
            rounds = 100_000
    except ValueError:
        return False
    candidate = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), rounds).hex()
    return hmac.compare_digest(candidate, digest)


def needs_rehash(stored):
    return not stored.startswith(f"pbkdf2${PBKDF2_ROUNDS}$")


# ── sessions ───────────────────────────────────────────────
def _hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _now():
    return datetime.now(timezone.utc)


def _is_https(request):
    if os.environ.get("COOKIE_SECURE", "").lower() in ("1", "true", "yes"):
        return True
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    return proto.split(",")[0].strip() == "https"


def start_session(conn, user_id, request, response):
    token = secrets.token_urlsafe(32)
    expires = _now() + timedelta(days=SESSION_DAYS)
    conn.execute(
        "INSERT INTO auth_sessions (token_hash,user_id,created,expires) VALUES (?,?,?,?)",
        (_hash_token(token), user_id, _now().isoformat(), expires.isoformat()),
    )
    response.set_cookie(
        COOKIE, token, httponly=True, samesite="lax", secure=_is_https(request),
        max_age=SESSION_DAYS * 86400, path="/",
    )


def lookup_user(request):
    return user_from_token(request.cookies.get(COOKIE))


def user_from_token(token):
    if not token:
        return None
    with db() as conn:
        row = conn.execute(
            "SELECT u.id, u.username, u.display_name, s.expires FROM users u "
            "JOIN auth_sessions s ON u.id=s.user_id WHERE s.token_hash=?",
            (_hash_token(token),),
        ).fetchone()
        if not row:
            return None
        if row["expires"] < _now().isoformat():
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (_hash_token(token),))
            return None
        return {"id": row["id"], "username": row["username"], "display_name": row["display_name"] or row["username"]}


def current_user(request: Request):
    user = lookup_user(request)
    if not user:
        raise HTTPException(401, "Not signed in")
    return user


# ── sign-in throttling ─────────────────────────────────────
_FAILS = {}
MAX_FAILS, WINDOW_S = 8, 600


def client_ip(request):
    """The caller's address. Behind a reverse proxy the direct peer is the proxy itself,
    so when the peer is on a private network use the address the proxy appended last."""
    peer = request.client.host if request.client else ""
    try:
        private = ipaddress.ip_address(peer).is_private
    except ValueError:
        private = False
    forwarded = request.headers.get("x-forwarded-for", "")
    if private and forwarded:
        last = forwarded.split(",")[-1].strip()
        try:
            return str(ipaddress.ip_address(last))
        except ValueError:
            pass
    return peer or "?"


def _throttle_key(request, username):
    return f"{client_ip(request)}|{username}"


def _check_throttle(key):
    now = time.time()
    if len(_FAILS) > 5000:  # do not let a flood of made-up usernames grow this without bound
        for k in [k for k, v in _FAILS.items() if not v or now - v[-1] > WINDOW_S]:
            _FAILS.pop(k, None)
        if len(_FAILS) > 5000:
            _FAILS.clear()
    recent = [t for t in _FAILS.get(key, []) if now - t < WINDOW_S]
    _FAILS[key] = recent
    if len(recent) >= MAX_FAILS:
        raise HTTPException(429, "Too many attempts. Try again in a few minutes.")


def signup_open(conn):
    if os.environ.get("ALLOW_SIGNUP", "").lower() in ("1", "true", "yes"):
        return True
    return conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0


_DUMMY_HASH = hash_password(secrets.token_hex(8))


# ── endpoints ──────────────────────────────────────────────
class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=1, max_length=200)
    display_name: str = Field(default="", max_length=60)


class PasswordChange(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=MIN_PASSWORD, max_length=200)


def _clean_username(raw):
    name = raw.strip().lower()
    if not (2 <= len(name) <= 40) or not all(c.isalnum() or c in "._-" for c in name):
        raise HTTPException(400, "Username must be 2 to 40 letters, digits, dots, dashes or underscores")
    return name


@router.get("/me")
def me(request: Request):
    import gplaces

    with db() as conn:
        is_open = signup_open(conn)
    return {"user": lookup_user(request), "signup_open": is_open, "google": gplaces.configured()}


@router.post("/register")
def register(body: Credentials, request: Request, response: Response):
    username = _clean_username(body.username)
    if len(body.password) < MIN_PASSWORD:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD} characters")
    with db() as conn:
        if not signup_open(conn):
            raise HTTPException(403, "Sign-up is closed")
        if conn.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
            raise HTTPException(409, "Username taken")
        first = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
        cur = conn.execute(
            "INSERT INTO users (username,display_name,password,created) VALUES (?,?,?,?)",
            (username, body.display_name.strip() or username, hash_password(body.password), today()),
        )
        if first:  # adopt data left ownerless by the old import bug
            conn.execute("UPDATE places SET user_id=? WHERE user_id=0", (cur.lastrowid,))
            conn.execute("UPDATE destinations SET user_id=? WHERE user_id=0", (cur.lastrowid,))
        start_session(conn, cur.lastrowid, request, response)
        return {"user": {"id": cur.lastrowid, "username": username, "display_name": body.display_name.strip() or username}}


@router.post("/login")
def login(body: Credentials, request: Request, response: Response):
    username = body.username.strip().lower()
    key = _throttle_key(request, username)
    _check_throttle(key)
    with db() as conn:
        user = conn.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        # Check a password either way, so the response time does not reveal which usernames exist.
        if not check_password(body.password, user["password"] if user else _DUMMY_HASH) or not user:
            _FAILS.setdefault(key, []).append(time.time())
            raise HTTPException(401, "Wrong username or password")
        _FAILS.pop(key, None)
        if needs_rehash(user["password"]):
            conn.execute("UPDATE users SET password=? WHERE id=?", (hash_password(body.password), user["id"]))
        conn.execute("DELETE FROM auth_sessions WHERE expires<?", (_now().isoformat(),))
        start_session(conn, user["id"], request, response)
        return {"user": {"id": user["id"], "username": user["username"], "display_name": user["display_name"] or user["username"]}}


@router.post("/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE)
    if token:
        with db() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (_hash_token(token),))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.post("/password")
def change_password(body: PasswordChange, request: Request, response: Response, user=Depends(current_user)):
    with db() as conn:
        row = conn.execute("SELECT password FROM users WHERE id=?", (user["id"],)).fetchone()
        if not check_password(body.current_password, row["password"]):
            raise HTTPException(400, "Current password is incorrect")
        conn.execute("UPDATE users SET password=? WHERE id=?", (hash_password(body.new_password), user["id"]))
        conn.execute("DELETE FROM auth_sessions WHERE user_id=?", (user["id"],))  # sign out everywhere
        start_session(conn, user["id"], request, response)
    return {"ok": True}
