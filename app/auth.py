"""Accounts and sessions. Every data endpoint depends on current_user."""
import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

import mailer
import vault
from db import db, get_setting, today, upload_dir

router = APIRouter(prefix="/api/auth")

COOKIE = "session"
SESSION_DAYS = 90
PBKDF2_ROUNDS = 600_000
MIN_PASSWORD = 8
EMAIL = re.compile(r"^[A-Za-z0-9._%+\-]{1,64}@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$")
DEFAULT_PREFS = {"theme": "system", "maps_app": "", "units": "km", "radius_km": 40}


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


_DUMMY_HASH = hash_password(secrets.token_hex(8))


# ── sessions ───────────────────────────────────────────────
def _hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _now():
    return datetime.now(timezone.utc)


def _is_https(request):
    import os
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


def prefs_of(row):
    try:
        saved = json.loads(row["prefs"] or "{}")
    except ValueError:
        saved = {}
    return {**DEFAULT_PREFS, **{k: v for k, v in saved.items() if k in DEFAULT_PREFS}}


def lookup_user(request):
    return user_from_token(request.cookies.get(COOKIE))


def user_from_token(token):
    if not token:
        return None
    with db() as conn:
        row = conn.execute(
            "SELECT u.*, s.expires FROM users u JOIN auth_sessions s ON u.id=s.user_id WHERE s.token_hash=?",
            (_hash_token(token),),
        ).fetchone()
        if not row or row["disabled"]:
            return None
        if row["expires"] < _now().isoformat():
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (_hash_token(token),))
            return None
        if row["last_seen"] != today():  # one write a day, enough for "last seen" on the admin's list
            conn.execute("UPDATE users SET last_seen=? WHERE id=?", (today(), row["id"]))
        return {
            "id": row["id"], "username": row["username"], "display_name": row["display_name"] or row["username"],
            "role": row["role"] or "user", "email": row["email"] or "", "email_verified": bool(row["email_verified"]),
            "prefs": prefs_of(row), "_google_key": row["google_key"] or "",
            "admin_reset_at": row["admin_reset_at"] or "",
        }


def current_user(request: Request):
    user = lookup_user(request)
    if not user:
        raise HTTPException(401, "Not signed in")
    return user


def require_admin(user=Depends(current_user)):
    if user["role"] != "admin":
        raise HTTPException(403, "Only the admin can do this")
    return user


def google_key_for(user):
    """Each person uses their own key. The server-wide key, if one is set, serves the admin only."""
    import os
    own = vault.unseal(user.get("_google_key", ""))
    if own:
        return own
    return os.environ.get("GOOGLE_PLACES_API_KEY", "").strip() if user.get("role") == "admin" else ""


def public_user(user):
    key = vault.unseal(user.get("_google_key", ""))
    return {
        "id": user["id"], "username": user["username"], "display_name": user["display_name"], "role": user["role"],
        "email": user["email"], "email_verified": user["email_verified"], "prefs": user["prefs"],
        "google_key_tail": key[-4:] if key else "", "google": bool(google_key_for(user)),
        # Set when the admin made a reset link that was then used. The person is told at next sign-in.
        "admin_reset_at": user.get("admin_reset_at", ""),
    }


# ── one-time links ─────────────────────────────────────────
def issue_token(conn, kind, user_id=None, hours=24.0, email="", origin=""):
    """`email` ties a confirmation link to the address it was sent to. `origin` records who
    made a reset link: "email" (sent to the person), "admin" or "cli"."""
    raw = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO tokens (token_hash,kind,user_id,created,expires,email,origin) VALUES (?,?,?,?,?,?,?)",
        (_hash_token(raw), kind, user_id, _now().isoformat(), (_now() + timedelta(hours=hours)).isoformat(), email, origin),
    )
    return raw


def revoke_links(conn, user_id):
    """After a password or email change, no older reset or confirmation link may still work."""
    conn.execute("UPDATE tokens SET used=1 WHERE user_id=? AND kind IN ('reset','verify')", (user_id,))


def find_token(conn, raw, kind):
    if not raw or len(raw) > 200:
        return None
    row = conn.execute("SELECT * FROM tokens WHERE token_hash=? AND kind=?", (_hash_token(raw), kind)).fetchone()
    if not row or row["used"] or row["expires"] < _now().isoformat():
        return None
    return row


def spend_token(conn, row):
    conn.execute("UPDATE tokens SET used=1 WHERE token_hash=?", (row["token_hash"],))


def link(path, raw):
    """A full link when the public address is known, else a path the browser completes.
    The token rides in the fragment, which browsers never send to a server, so it stays out of access logs."""
    return f"{mailer.base_url()}{path}#token={raw}"


# ── throttling ─────────────────────────────────────────────
_HITS = {}
_FAILS = _HITS  # kept under its old name for the tests that clear it


def _trusted_proxies():
    import os
    nets = []
    for part in os.environ.get("TRUSTED_PROXY", "").split(","):
        try:
            nets.append(ipaddress.ip_network(part.strip(), strict=False))
        except ValueError:
            continue
    return nets


def client_ip(request):
    """The caller's address, for throttling.

    X-Forwarded-For is believed only when the direct peer is a proxy named in TRUSTED_PROXY,
    and then only the address that proxy appended last. Anyone else could simply invent the header.
    """
    peer = request.client.host if request.client else ""
    try:
        peer_ip = ipaddress.ip_address(peer)
    except ValueError:
        return peer or "?"
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded and any(peer_ip in net for net in _trusted_proxies()):
        try:
            return str(ipaddress.ip_address(forwarded.split(",")[-1].strip()))
        except ValueError:
            pass
    return peer


def throttle(key, limit, window_s, count=True):
    """Raise once `limit` events for `key` fall inside the window. `count=False` only checks."""
    now = time.time()
    if len(_HITS) > 5000:  # do not let a flood of made-up names grow this without bound
        for k in [k for k, v in _HITS.items() if not v or now - v[-1] > 3600]:
            _HITS.pop(k, None)
        if len(_HITS) > 5000:
            _HITS.clear()
    recent = [t for t in _HITS.get(key, []) if now - t < window_s]
    if len(recent) >= limit:
        _HITS[key] = recent
        raise HTTPException(429, "Too many attempts. Try again in a few minutes.")
    if count:
        recent.append(now)
    _HITS[key] = recent


MAX_FAILS, WINDOW_S = 8, 600


def signup_state(conn):
    """Who may create an account right now."""
    first = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    open_mode = get_setting(conn, "signup_mode") == "open" and mailer.enabled()
    return {"first": first, "open": bool(first or open_mode)}


# ── messages ───────────────────────────────────────────────
async def _mail(to, subject, body):
    try:
        await run_in_threadpool(mailer.send, to, subject, body)
        return True
    except Exception:
        return False


def _mail_quietly(to, subject, body):
    """Sent after the response has gone, so how long an answer takes says nothing about who has an account."""
    try:
        mailer.send(to, subject, body)
    except Exception:
        pass


def verify_message(conn, user_id, email):
    """Prepare a confirmation email. It is sent after the database work is committed,
    so a slow mail server never holds the database."""
    raw = issue_token(conn, "verify", user_id, hours=48, email=email)
    return (email, "Confirm your email for Places",
            f"Open this link to confirm your email address:\n\n{link('/verify', raw)}\n\n"
            "The link works once and expires in 48 hours. If you did not ask for this, ignore this email.")


# ── endpoints ──────────────────────────────────────────────
class Register(BaseModel):
    username: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=1, max_length=200)
    display_name: str = Field(default="", max_length=60)
    email: str = Field(default="", max_length=254)
    invite: str = Field(default="", max_length=200)


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=200)


class PasswordChange(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=MIN_PASSWORD, max_length=200)


def _clean_username(raw):
    name = raw.strip().lower()
    if not (2 <= len(name) <= 40) or not all(c.isalnum() or c in "._-" for c in name):
        raise HTTPException(400, "Username must be 2 to 40 letters, digits, dots, dashes or underscores")
    return name


def clean_email(raw, required=False):
    email = (raw or "").strip().lower()
    if not email:
        if required:
            raise HTTPException(400, "An email address is needed")
        return ""
    if not EMAIL.match(email):
        raise HTTPException(400, "That email address does not look right")
    return email


@router.get("/me")
def me(request: Request):
    with db() as conn:
        state = signup_state(conn)
    user = lookup_user(request)
    return {
        "user": public_user(user) if user else None,
        "signup": state, "email_enabled": mailer.enabled(),
        "google": bool(user and google_key_for(user)),
    }


class TokenIn(BaseModel):
    token: str = Field(max_length=200)


@router.post("/invite")
def check_invite(body: TokenIn):
    """Lets the sign-up page say whether an invitation is still good before the form is filled in."""
    with db() as conn:
        return {"valid": bool(find_token(conn, body.token, "invite"))}


def _confirmed_owner(conn, email, besides=None):
    """The account that has proved it owns this address, if any."""
    return conn.execute(
        "SELECT id FROM users WHERE email=? AND email!='' AND email_verified=1 AND id IS NOT ?", (email, besides)
    ).fetchone()


@router.post("/register")
async def register(body: Register, request: Request, response: Response):
    throttle(f"register|{client_ip(request)}", 10, 3600)
    username = _clean_username(body.username)
    if len(body.password) < MIN_PASSWORD:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD} characters")
    with db() as conn:
        first = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
        invite = None if first else find_token(conn, body.invite, "invite") if body.invite else None
        by_open_signup = not first and not invite
        if body.invite and not first and not invite:
            raise HTTPException(403, "This invitation is no longer valid. Ask for a new one.")
        if by_open_signup and not signup_state(conn)["open"]:
            raise HTTPException(403, "Sign-up is by invitation")
        # An address is the only way back in after a forgotten password, so ask whenever mail works.
        email = clean_email(body.email, required=by_open_signup or (mailer.enabled() and not first))

        # Sign-ups that never confirmed their address must not hold a name or an address hostage.
        stale = (_now() - timedelta(hours=48)).date().isoformat()
        for row in conn.execute("SELECT id FROM users WHERE pending=1 AND (created<? OR (email=? AND email!=''))",
                                (stale, email)).fetchall():
            delete_images(erase_user(conn, row["id"]))

        if by_open_signup and _confirmed_owner(conn, email):
            # Same answer as a fresh sign-up, so this cannot be used to learn who has an account.
            return {"user": None, "verify": True}
        if conn.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
            raise HTTPException(409, "Username taken")
        cur = conn.execute(
            "INSERT INTO users (username,display_name,password,created,role,email,pending) VALUES (?,?,?,?,?,?,?)",
            (username, body.display_name.strip() or username, hash_password(body.password), today(),
             "admin" if first else "user", email, 1 if by_open_signup else 0),
        )
        uid = cur.lastrowid
        if first:  # adopt data left ownerless by the old import bug
            conn.execute("UPDATE places SET user_id=? WHERE user_id=0", (uid,))
            conn.execute("UPDATE destinations SET user_id=? WHERE user_id=0", (uid,))
        if invite:
            spend_token(conn, invite)
        message = verify_message(conn, uid, email) if email and mailer.enabled() else None
        if not by_open_signup:
            start_session(conn, uid, request, response)
    sent = bool(message) and await _mail(*message)
    if by_open_signup:  # strangers must prove the address works before they get in
        if not sent:  # without the email they could never get in: do not leave a dead account behind
            with db() as conn:
                erase_user(conn, uid)
            raise HTTPException(502, "We could not send the confirmation email. Try again in a moment.")
        return {"user": None, "verify": True}
    return {"user": public_user(user_from_token(_session_token(response))), "verify": False}


def _session_token(response):
    """The token just set on this response, so the reply can describe the signed-in user."""
    for header, value in response.raw_headers:
        if header == b"set-cookie" and value.startswith(f"{COOKIE}=".encode()):
            return value.decode().split(";", 1)[0].split("=", 1)[1]
    return None


@router.post("/login")
def login(body: Credentials, request: Request, response: Response):
    name = body.username.strip().lower()
    key = f"login|{client_ip(request)}|{name}"
    throttle(key, MAX_FAILS, WINDOW_S, count=False)
    with db() as conn:
        # An email signs you in only once you have confirmed it is yours.
        user = conn.execute(
            "SELECT * FROM users WHERE username=? OR (email=? AND email!='' AND email_verified=1)", (name, name)
        ).fetchone()
        # Check a password either way, so the response time does not reveal which usernames exist.
        if not check_password(body.password, user["password"] if user else _DUMMY_HASH) or not user:
            _HITS.setdefault(key, []).append(time.time())
            raise HTTPException(401, "Wrong username or password")
        _HITS.pop(key, None)
        if user["disabled"]:
            raise HTTPException(403, "This account has been disabled. Contact the admin.")
        if user["pending"]:
            raise HTTPException(403, "Confirm your email first. Check your inbox for the link.")
        if needs_rehash(user["password"]):
            conn.execute("UPDATE users SET password=? WHERE id=?", (hash_password(body.password), user["id"]))
        conn.execute("DELETE FROM auth_sessions WHERE expires<?", (_now().isoformat(),))
        conn.execute("DELETE FROM tokens WHERE expires<?", ((_now() - timedelta(days=7)).isoformat(),))
        start_session(conn, user["id"], request, response)
    return {"user": public_user(user_from_token(_session_token(response)))}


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
        revoke_links(conn, user["id"])
        start_session(conn, user["id"], request, response)
    return {"ok": True}


# ── forgotten passwords and email confirmation ─────────────
class Forgot(BaseModel):
    email: str = Field(max_length=254)


class Reset(BaseModel):
    token: str = Field(max_length=200)
    new_password: str = Field(min_length=MIN_PASSWORD, max_length=200)


def reset_message(conn, user_id, email):
    raw = issue_token(conn, "reset", user_id, hours=0.5, origin="email")
    return (email, "Reset your Places password",
            f"Open this link to choose a new password:\n\n{link('/reset', raw)}\n\n"
            "The link works once and expires in 30 minutes. If you did not ask for this, ignore this email.")


@router.post("/forgot")
def forgot(body: Forgot, request: Request, background: BackgroundTasks):
    """Always answers the same way and in the same time, so it cannot be used to find out who has an account.
    A link is only ever sent to an address its owner has confirmed."""
    if not mailer.enabled():
        raise HTTPException(400, "Email is not set up on this server. Ask the admin for a reset link.")
    throttle(f"forgot|{client_ip(request)}", 5, 3600)
    email = (body.email or "").strip().lower()
    with db() as conn:
        user = conn.execute(
            "SELECT id, email FROM users WHERE email=? AND email!='' AND email_verified=1 AND disabled=0", (email,)
        ).fetchone()
        if user:
            try:
                throttle(f"forgot-user|{user['id']}", 3, 3600)
            except HTTPException:
                return {"ok": True}
            background.add_task(_mail_quietly, *reset_message(conn, user["id"], user["email"]))
    return {"ok": True}


@router.post("/reset")
def reset(body: Reset):
    with db() as conn:
        row = find_token(conn, body.token, "reset")
        if not row:
            raise HTTPException(400, "This reset link is no longer valid. Ask for a new one.")
        uid = row["user_id"]
        conn.execute("UPDATE users SET password=? WHERE id=?", (hash_password(body.new_password), uid))
        conn.execute("DELETE FROM auth_sessions WHERE user_id=?", (uid,))
        revoke_links(conn, uid)  # including this one
        if row["origin"] == "admin":
            # The admin could have used this link themselves. The person must be able to tell.
            conn.execute("UPDATE users SET admin_reset_at=? WHERE id=?", (today(), uid))
    return {"ok": True}


@router.post("/verify")
def verify(body: TokenIn):
    with db() as conn:
        row = find_token(conn, body.token, "verify")
        user = conn.execute("SELECT id, email FROM users WHERE id=?", (row["user_id"],)).fetchone() if row else None
        # The link confirms one address. If the account has since moved to another, it confirms nothing.
        if not user or not row["email"] or row["email"] != user["email"] or _confirmed_owner(conn, user["email"], user["id"]):
            raise HTTPException(400, "This confirmation link is no longer valid. Sign in and tap Resend in Settings to get a new one.")
        conn.execute("UPDATE users SET email_verified=1, pending=0 WHERE id=?", (user["id"],))
        # Nobody else may keep holding this address unconfirmed.
        conn.execute("UPDATE users SET email='' WHERE email=? AND id!=? AND email_verified=0", (user["email"], user["id"]))
        spend_token(conn, row)
    return {"ok": True}


class Resend(BaseModel):
    who: str = Field(max_length=254)


@router.post("/resend")
def resend(body: Resend, request: Request, background: BackgroundTasks):
    """Send the confirmation email again, by username or address. Same answer whether or not it is known."""
    if not mailer.enabled():
        raise HTTPException(400, "Email is not set up on this server.")
    throttle(f"resend|{client_ip(request)}", 5, 3600)
    who = (body.who or "").strip().lower()
    with db() as conn:
        user = conn.execute(
            "SELECT id, email FROM users WHERE (username=? OR email=?) AND email!='' AND email_verified=0", (who, who)
        ).fetchone()
        if user:
            try:
                throttle(f"verify-user|{user['id']}", 5, 3600)
            except HTTPException:
                return {"ok": True}
            background.add_task(_mail_quietly, *verify_message(conn, user["id"], user["email"]))
    return {"ok": True}


@router.post("/resend-mine")
async def resend_mine(user=Depends(current_user)):
    """Send your own confirmation email again. You are signed in, so this can say how it went."""
    if not mailer.enabled():
        raise HTTPException(400, "Email is not set up on this server.")
    if not user["email"]:
        raise HTTPException(400, "Add your email address first.")
    if user["email_verified"]:
        raise HTTPException(400, "Your email is already confirmed.")
    throttle(f"verify-user|{user['id']}", 5, 3600)
    with db() as conn:
        message = verify_message(conn, user["id"], user["email"])
    if not await _mail(*message):
        raise HTTPException(502, "We could not send the email. Try again in a moment.")
    return {"ok": True, "sent_to": user["email"]}


# ── your own account ───────────────────────────────────────
class Profile(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=60)
    email: str | None = Field(default=None, max_length=254)
    password: str = Field(default="", max_length=200)  # needed to change the email
    theme: str | None = Field(default=None, pattern="^(system|light|dark)$")
    maps_app: str | None = Field(default=None, pattern="^(google|amap|apple|)$")
    units: str | None = Field(default=None, pattern="^(km|mi)$")
    radius_km: int | None = Field(default=None, ge=5, le=300)


@router.patch("/profile")
async def update_profile(body: Profile, request: Request, user=Depends(current_user)):
    message = None
    with db() as conn:
        if body.email is not None:
            email = clean_email(body.email)
            if email != user["email"]:
                # The email is the way back into the account, so changing it needs more than a borrowed session.
                row = conn.execute("SELECT password FROM users WHERE id=?", (user["id"],)).fetchone()
                if not check_password(body.password, row["password"]):
                    raise HTTPException(400, "Enter your current password to change your email")
                conn.execute("UPDATE users SET email=?, email_verified=0 WHERE id=?", (email, user["id"]))
                revoke_links(conn, user["id"])
                if email and mailer.enabled():
                    throttle(f"verify-user|{user['id']}", 5, 3600)
                    message = verify_message(conn, user["id"], email)
        if body.display_name is not None:
            conn.execute("UPDATE users SET display_name=? WHERE id=?", (body.display_name.strip(), user["id"]))
        prefs = dict(user["prefs"])
        for key in DEFAULT_PREFS:
            if getattr(body, key) is not None:
                prefs[key] = getattr(body, key)
        conn.execute("UPDATE users SET prefs=? WHERE id=?", (json.dumps(prefs), user["id"]))
    sent = bool(message) and await _mail(*message)
    return {"user": public_user(lookup_user(request)), "verification_sent": sent}


@router.post("/seen-reset-notice")
def seen_reset_notice(request: Request, user=Depends(current_user)):
    with db() as conn:
        conn.execute("UPDATE users SET admin_reset_at='' WHERE id=?", (user["id"],))
    return {"user": public_user(lookup_user(request))}


class KeyIn(BaseModel):
    key: str = Field(min_length=20, max_length=200, pattern=r"^[A-Za-z0-9_\-]+$")


@router.put("/google-key")
async def set_google_key(body: KeyIn, request: Request, user=Depends(current_user)):
    """Stores a person's own Google key. It is tested once, sealed, and never sent back."""
    import gplaces
    throttle(f"key|{user['id']}", 10, 3600)
    problem = await gplaces.check_key(body.key)
    if problem:
        raise HTTPException(400, problem)
    with db() as conn:
        conn.execute("UPDATE users SET google_key=? WHERE id=?", (vault.seal(body.key), user["id"]))
    return {"user": public_user(lookup_user(request))}


@router.delete("/google-key")
def remove_google_key(request: Request, user=Depends(current_user)):
    with db() as conn:
        conn.execute("UPDATE users SET google_key='' WHERE id=?", (user["id"],))
    return {"user": public_user(lookup_user(request))}


def erase_user(conn, user_id):
    """Remove a person and everything they saved. Returns image files to delete from disk."""
    images = [r["image"] for r in conn.execute("SELECT image FROM inbox WHERE user_id=? AND image!=''", (user_id,))]
    for table in ("places", "destinations", "inbox", "auth_sessions", "tokens"):
        conn.execute(f"DELETE FROM {table} WHERE user_id=?", (user_id,))
    conn.execute("DELETE FROM users WHERE id=?", (user_id,))
    return images


def delete_images(names):
    for name in names:
        (upload_dir() / name).unlink(missing_ok=True)


class DeleteAccount(BaseModel):
    password: str = Field(max_length=200)


@router.post("/delete-account")
def delete_account(body: DeleteAccount, response: Response, user=Depends(current_user)):
    with db() as conn:
        row = conn.execute("SELECT password FROM users WHERE id=?", (user["id"],)).fetchone()
        if not check_password(body.password, row["password"]):
            raise HTTPException(400, "Password is incorrect")
        if user["role"] == "admin" and conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] > 1:
            raise HTTPException(409, "Remove the other accounts first. The server needs its admin.")
        images = erase_user(conn, user["id"])
    delete_images(images)
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}
