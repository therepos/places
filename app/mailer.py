"""Outgoing email. Uses the same setting names as Vaultwarden, so one mail account serves both.

DOMAIN is the public address of this app, for example https://travel.example.com. Links in
emails are built from it and never from the incoming request, which a stranger could forge.
"""
import os
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid


def _env(name, default=""):
    return os.environ.get(name, default).strip()


def base_url():
    return _env("DOMAIN").rstrip("/")


def enabled():
    return bool(_env("SMTP_HOST") and _env("SMTP_FROM") and base_url().startswith(("http://", "https://")))


def send(to, subject, body):
    """Send one plain-text email. Raises on failure so the caller can decide what to tell the user."""
    host, sender = _env("SMTP_HOST"), _env("SMTP_FROM")
    # An empty value (a variable passed through but not filled in) must not switch encryption off.
    security = (_env("SMTP_SECURITY") or "starttls").lower()
    if security not in ("starttls", "force_tls", "off"):
        raise ValueError("SMTP_SECURITY must be starttls, force_tls or off")
    port = int(_env("SMTP_PORT") or (465 if security == "force_tls" else 587))
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = f"Travel <{sender}>", to, subject
    msg["Date"], msg["Message-ID"] = formatdate(localtime=False), make_msgid(domain=sender.split("@")[-1])
    msg.set_content(body)
    context = ssl.create_default_context()
    if security == "force_tls":
        client = smtplib.SMTP_SSL(host, port, timeout=15, context=context)
    else:
        client = smtplib.SMTP(host, port, timeout=15)
    with client:
        if security == "starttls":
            client.starttls(context=context)  # raises if the server cannot encrypt: never fall back to cleartext
        if _env("SMTP_USERNAME"):
            client.login(_env("SMTP_USERNAME"), os.environ.get("SMTP_PASSWORD", ""))
        client.send_message(msg)
