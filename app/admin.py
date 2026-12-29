"""What the admin can do: see who has an account, let people in, and help them back in.
Nothing here reads anyone's places, destinations or inbox."""
import smtplib
import ssl
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

import auth
import mailer
from db import db, get_setting, set_setting

router = APIRouter(prefix="/api/admin", dependencies=[Depends(auth.require_admin)])


def _settings(conn):
    return {
        "signup_mode": get_setting(conn, "signup_mode"),
        "invite_days": int(get_setting(conn, "invite_days")),
        "storage_cap_mb": int(get_setting(conn, "storage_cap_mb")),
        "email_enabled": mailer.enabled(),
        "public_address": mailer.base_url(),
    }


@router.get("/overview")
def overview():
    with db() as conn:
        people = [
            {"id": r["id"], "username": r["username"], "display_name": r["display_name"] or r["username"],
             "email": r["email"] or "", "role": r["role"] or "user", "disabled": bool(r["disabled"]),
             "pending": bool(r["pending"]), "created": r["created"], "last_seen": r["last_seen"] or "",
             "can_email": bool(mailer.enabled() and r["email"] and r["email_verified"])}
            for r in conn.execute("SELECT * FROM users ORDER BY id")
        ]
        invites = [
            {"id": r["token_hash"][:12], "created": r["created"][:10], "expires": r["expires"][:10]}
            for r in conn.execute(
                "SELECT * FROM tokens WHERE kind='invite' AND used=0 AND expires>? ORDER BY created DESC",
                (auth._now().isoformat(),))
        ]
        return {"people": people, "invites": invites, "settings": _settings(conn)}


class SettingsIn(BaseModel):
    signup_mode: Optional[str] = Field(default=None, pattern="^(invite|open)$")
    invite_days: Optional[int] = Field(default=None, ge=1, le=60)
    storage_cap_mb: Optional[int] = Field(default=None, ge=10, le=100000)


@router.patch("/settings")
def update_settings(body: SettingsIn):
    if body.signup_mode == "open" and not mailer.enabled():
        raise HTTPException(400, "Set up email first. Open sign-up needs it to confirm each address.")
    with db() as conn:
        for key in ("signup_mode", "invite_days", "storage_cap_mb"):
            if getattr(body, key) is not None:
                set_setting(conn, key, getattr(body, key))
        return {"settings": _settings(conn)}


@router.post("/invites")
def create_invite():
    with db() as conn:
        days = int(get_setting(conn, "invite_days"))
        raw = auth.issue_token(conn, "invite", None, hours=24 * days)
    # The link is shown once. Only its hash is stored.
    return {"path": f"/join#token={raw}", "link": auth.link("/join", raw) if mailer.base_url() else "", "days": days}


@router.delete("/invites/{invite_id}")
def revoke_invite(invite_id: str):
    with db() as conn:
        done = conn.execute("UPDATE tokens SET used=1 WHERE kind='invite' AND substr(token_hash,1,12)=?", (invite_id,))
        if not done.rowcount:
            raise HTTPException(404, "Invitation not found")
    return {"ok": True}


def _person(conn, user_id, admin):
    row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Account not found")
    if row["id"] == admin["id"]:
        raise HTTPException(400, "Use Settings to manage your own account")
    return row


@router.post("/people/{user_id}/reset")
async def reset_for(user_id: int, admin=Depends(auth.require_admin)):
    """Help someone back in.

    When they can be emailed, the link goes to them and the admin never sees it. Otherwise the
    admin gets a link to pass on by hand. That link could also be used by the admin, so using
    it marks the account, and the person is told the next time they sign in.
    """
    with db() as conn:
        row = _person(conn, user_id, admin)
        if mailer.enabled() and row["email"] and row["email_verified"]:
            message = auth.reset_message(conn, user_id, row["email"])
            link = None
        else:
            raw = auth.issue_token(conn, "reset", user_id, hours=24, origin="admin")
            message = None
            link = {"path": f"/reset#token={raw}", "link": auth.link("/reset", raw) if mailer.base_url() else "", "hours": 24}
    if message:
        if not await auth._mail(*message):
            raise HTTPException(502, "The reset email could not be sent. Check the mail settings.")
        return {"emailed": True}
    return {"emailed": False, **link}


class PersonPatch(BaseModel):
    disabled: bool


@router.patch("/people/{user_id}")
def update_person(user_id: int, body: PersonPatch, admin=Depends(auth.require_admin)):
    with db() as conn:
        _person(conn, user_id, admin)
        conn.execute("UPDATE users SET disabled=? WHERE id=?", (1 if body.disabled else 0, user_id))
        if body.disabled:
            conn.execute("DELETE FROM auth_sessions WHERE user_id=?", (user_id,))
    return {"ok": True}


@router.delete("/people/{user_id}")
def remove_person(user_id: int, admin=Depends(auth.require_admin)):
    with db() as conn:
        _person(conn, user_id, admin)
        images = auth.erase_user(conn, user_id)
    auth.delete_images(images)
    return {"ok": True}


def _mail_problem(e):
    """What went wrong with an email, in words the admin can act on. Never what the server said, which may hold account details."""
    if isinstance(e, smtplib.SMTPAuthenticationError):
        return "The mail server did not accept the username or password. Check SMTP_USERNAME and SMTP_PASSWORD."
    if isinstance(e, smtplib.SMTPSenderRefused):
        return "The mail server does not let this account send from SMTP_FROM."
    if isinstance(e, smtplib.SMTPRecipientsRefused):
        return "The mail server refused your address. Check your email in Settings."
    if isinstance(e, ssl.SSLError):
        return "No secure connection to the mail server. Check SMTP_PORT and SMTP_SECURITY."
    if isinstance(e, OSError) and not isinstance(e, smtplib.SMTPException):
        return "Could not reach the mail server. Check SMTP_HOST and SMTP_PORT."
    return f"The mail server refused it: {type(e).__name__}"


@router.post("/test-email")
async def test_email(admin=Depends(auth.require_admin)):
    if not mailer.enabled():
        raise HTTPException(400, "Email is not set up. Add the SMTP settings and DOMAIN to the stack.")
    if not admin["email"]:
        raise HTTPException(400, "Add your own email address in Settings first.")
    try:
        await run_in_threadpool(mailer.send, admin["email"], "Places email test",
                                "Email from Places is working.\n\nPassword reset and confirmation links will arrive like this.")
    except Exception as e:
        raise HTTPException(502, _mail_problem(e))
    return {"ok": True, "sent_to": admin["email"]}
