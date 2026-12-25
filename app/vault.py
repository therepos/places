"""Encrypts secrets people store here, such as their own Google key.

This protects a leaked database or backup. It does not hide the secret from whoever
runs the server, who also holds the key file. The app says so where the key is entered.
"""
import base64
import hashlib
import os

from cryptography.fernet import Fernet, InvalidToken

from db import data_dir


def _fernet():
    secret = os.environ.get("SECRET_KEY", "").strip()
    if secret:
        return Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))
    path = data_dir() / "secret.key"
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(Fernet.generate_key())
    return Fernet(path.read_bytes().strip())


def seal(text):
    return _fernet().encrypt(text.encode()).decode()


def unseal(token):
    """Returns '' when the value cannot be read, for example after the key file was replaced."""
    if not token:
        return ""
    try:
        return _fernet().decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        return ""
