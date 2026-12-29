"""Several people on one server: an admin who lets them in and helps them back in,
and who can see who they are but nothing they saved."""
import os
import sqlite3
import subprocess
import sys

import auth
import mailer
from conftest import KEYS_USED, confirm_email, invite, make_client, token_in

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
NEW = {"username": "carol", "password": "carol-pass-1"}


def test_first_account_is_the_admin_and_later_ones_are_not(alice, bob):
    assert alice.get("/api/auth/me").json()["user"]["role"] == "admin"
    assert bob.get("/api/auth/me").json()["user"]["role"] == "user"
    for method, path in [("GET", "/api/admin/overview"), ("POST", "/api/admin/invites"),
                         ("PATCH", "/api/admin/settings"), ("DELETE", "/api/admin/people/1"),
                         ("POST", "/api/admin/people/1/reset"), ("POST", "/api/admin/test-email")]:
        assert bob.request(method, path, json={}).status_code == 403, path


def test_admin_sees_who_is_here_but_nothing_they_saved(alice, bob, fake_google):
    bob.post("/api/places", json={"name": "Bob's secret bar", "lat": 1.3, "lng": 103.8, "note": "do not tell"})
    bob.post("/api/inbox", data={"url": "https://instagram.com/p/private", "words": "hidden"})
    page = alice.get("/api/admin/overview")
    assert page.status_code == 200
    people = {p["username"]: p for p in page.json()["people"]}
    assert set(people) == {"alice", "bob"}
    assert set(people["bob"]) == {"id", "username", "display_name", "email", "role", "disabled", "pending", "created",
                                  "last_seen", "can_email"}
    for secret in ("secret bar", "do not tell", "instagram.com/p/private", "hidden"):
        assert secret not in page.text
    # Nothing else the admin can call returns another person's data either.
    for path in ("/api/state", "/api/export"):
        assert "secret bar" not in alice.get(path).text


def test_invitation_works_once_and_can_be_withdrawn(alice):
    token = invite(alice)
    with make_client() as c:
        assert c.post("/api/auth/invite", json={"token": token}).json()["valid"] is True
        assert c.post("/api/auth/register", json={**NEW, "invite": token}).status_code == 200
    with make_client() as c:
        assert c.post("/api/auth/invite", json={"token": token}).json()["valid"] is False
        assert c.post("/api/auth/register", json={"username": "dave", "password": "dave-pass-12", "invite": token}).status_code == 403

    second = invite(alice)
    pending = alice.get("/api/admin/overview").json()["invites"]
    assert len(pending) == 1 and second not in str(pending)  # only a hash is kept
    assert alice.delete(f"/api/admin/invites/{pending[0]['id']}").status_code == 200
    with make_client() as c:
        assert c.post("/api/auth/register", json={"username": "dave", "password": "dave-pass-12", "invite": second}).status_code == 403


def test_invitation_expires(alice):
    token = invite(alice)
    conn = sqlite3.connect(os.environ["DB_PATH"])
    conn.execute("UPDATE tokens SET expires='2000-01-01T00:00:00+00:00'")
    conn.commit(); conn.close()
    with make_client() as c:
        assert c.post("/api/auth/register", json={**NEW, "invite": token}).status_code == 403


def test_open_signup_needs_email_and_confirmation(alice, outbox):
    assert alice.patch("/api/admin/settings", json={"signup_mode": "open"}).status_code == 200
    with make_client() as c:
        assert c.get("/api/auth/me").json()["signup"] == {"first": False, "open": True}
        assert c.post("/api/auth/register", json=NEW).status_code == 400  # no email given
        r = c.post("/api/auth/register", json={**NEW, "email": "Carol@Example.test"})
        assert r.json() == {"user": None, "verify": True} and "session" not in c.cookies
        assert outbox[-1]["to"] == "carol@example.test" and "https://places.example.test/verify#token=" in outbox[-1]["body"]

        blocked = c.post("/api/auth/login", json=NEW)
        assert blocked.status_code == 403 and "Confirm your email" in blocked.json()["detail"]
        assert c.post("/api/auth/verify", json={"token": token_in(outbox[-1])}).status_code == 200
        assert c.post("/api/auth/verify", json={"token": token_in(outbox[-1])}).status_code == 400  # works once
        assert c.post("/api/auth/login", json=NEW).status_code == 200
        assert c.get("/api/auth/me").json()["user"]["email_verified"] is True
    # The same address cannot be used twice, and the answer does not say why.
    sent = len(outbox)
    with make_client() as c:
        again = c.post("/api/auth/register", json={"username": "carol2", "password": "carol-pass-1", "email": "carol@example.test"})
        assert again.status_code == 200 and again.json() == {"user": None, "verify": True}
    assert len(outbox) == sent
    assert [p["username"] for p in alice.get("/api/admin/overview").json()["people"]] == ["alice", "carol"]


def test_open_signup_cannot_be_switched_on_without_email(alice, anon):
    r = alice.patch("/api/admin/settings", json={"signup_mode": "open"})
    assert r.status_code == 400 and "email" in r.json()["detail"].lower()
    assert anon.post("/api/auth/register", json={**NEW, "email": "c@example.test"}).status_code == 403


def test_open_signup_closes_again_if_email_stops_working(alice, outbox, monkeypatch):
    alice.patch("/api/admin/settings", json={"signup_mode": "open"})
    monkeypatch.delenv("SMTP_HOST")
    with make_client() as c:
        assert c.get("/api/auth/me").json()["signup"]["open"] is False
        assert c.post("/api/auth/register", json={**NEW, "email": "c@example.test"}).status_code == 403


def test_forgotten_password_by_email(alice, bob, outbox):
    confirm_email(bob, outbox, "bob@example.test", "bob-pass-12")
    with make_client() as c:
        # Same answer for a known and an unknown address.
        known = c.post("/api/auth/forgot", json={"email": "BOB@example.test"})
        unknown = c.post("/api/auth/forgot", json={"email": "nobody@example.test"})
        assert known.json() == unknown.json() == {"ok": True} and len(outbox) == 1
        token = token_in(outbox[0])
        assert "https://places.example.test/reset#token=" in outbox[0]["body"]

        assert c.post("/api/auth/reset", json={"token": token, "new_password": "short"}).status_code == 422
        assert c.post("/api/auth/reset", json={"token": token, "new_password": "bob-new-pass-1"}).status_code == 200
        assert c.post("/api/auth/reset", json={"token": token, "new_password": "again-again-1"}).status_code == 400
        assert c.post("/api/auth/login", json={"username": "bob", "password": "bob-pass-12"}).status_code == 401
        assert c.post("/api/auth/login", json={"username": "bob@example.test", "password": "bob-new-pass-1"}).status_code == 200
    assert bob.get("/api/state").status_code == 401  # the reset signed out every device


def test_reset_links_are_built_from_the_configured_address_not_the_request(bob, outbox):
    confirm_email(bob, outbox, "bob@example.test", "bob-pass-12")
    with make_client() as c:
        c.post("/api/auth/forgot", json={"email": "bob@example.test"}, headers={"Host": "evil.example", "X-Forwarded-Host": "evil.example"})
    assert "evil.example" not in outbox[0]["body"] and "https://places.example.test/reset" in outbox[0]["body"]


def test_forgot_without_email_configured_says_so(anon):
    r = anon.post("/api/auth/forgot", json={"email": "x@example.test"})
    assert r.status_code == 400 and "admin" in r.json()["detail"]


def test_forgot_is_throttled(bob, outbox):
    confirm_email(bob, outbox, "bob@example.test", "bob-pass-12")
    with make_client() as c:
        codes = [c.post("/api/auth/forgot", json={"email": "bob@example.test"}).status_code for _ in range(7)]
    assert codes[:5] == [200] * 5 and codes[5:] == [429, 429]
    assert len(outbox) == 3  # and no more than three mails an hour to one person


def test_admin_reset_link_when_there_is_no_email(alice, bob):
    bob_id = next(p["id"] for p in alice.get("/api/admin/overview").json()["people"] if p["username"] == "bob")
    r = alice.post(f"/api/admin/people/{bob_id}/reset").json()
    assert r["emailed"] is False and r["path"].startswith("/reset#token=") and r["link"] == ""  # the browser adds the address
    token = r["path"].split("token=")[1]
    with make_client() as c:
        assert c.post("/api/auth/reset", json={"token": token, "new_password": "bob-new-pass-1"}).status_code == 200
        signed_in = c.post("/api/auth/login", json={"username": "bob", "password": "bob-new-pass-1"})
        # The admin could have used that link themselves, so bob is told it happened.
        assert signed_in.json()["user"]["admin_reset_at"]
        assert c.post("/api/auth/seen-reset-notice").json()["user"]["admin_reset_at"] == ""
    # An invitation cannot be used as a reset link, or the other way round.
    with make_client() as c:
        assert c.post("/api/auth/reset", json={"token": invite(alice), "new_password": "whatever-123"}).status_code == 400


def test_disable_and_remove_a_person(alice, bob):
    item = bob.post("/api/inbox", data={"words": "bar"}, files={"file": ("s.png", PNG, "image/png")}).json()["item"]
    bob.post("/api/places", json={"name": "Bob's place", "destination_name": "Bali"})
    uploads = os.path.join(os.path.dirname(os.environ["DB_PATH"]), "uploads")
    assert len(os.listdir(uploads)) == 1 and item["has_image"]
    bob_id = next(p["id"] for p in alice.get("/api/admin/overview").json()["people"] if p["username"] == "bob")

    assert alice.patch(f"/api/admin/people/{bob_id}", json={"disabled": True}).status_code == 200
    assert bob.get("/api/state").status_code == 401
    with make_client() as c:
        r = c.post("/api/auth/login", json={"username": "bob", "password": "bob-pass-12"})
        assert r.status_code == 403 and "disabled" in r.json()["detail"]
    alice.patch(f"/api/admin/people/{bob_id}", json={"disabled": False})
    with make_client() as c:
        assert c.post("/api/auth/login", json={"username": "bob", "password": "bob-pass-12"}).status_code == 200

    assert alice.delete(f"/api/admin/people/{bob_id}").status_code == 200
    conn = sqlite3.connect(os.environ["DB_PATH"])
    for table in ("places", "destinations", "inbox", "auth_sessions"):
        assert conn.execute(f"SELECT COUNT(*) FROM {table} WHERE user_id=?", (bob_id,)).fetchone()[0] == 0, table
    conn.close()
    assert os.listdir(uploads) == []
    # The admin cannot disable or remove themselves from this screen.
    me = alice.get("/api/auth/me").json()["user"]["id"]
    assert alice.delete(f"/api/admin/people/{me}").status_code == 400
    assert alice.patch(f"/api/admin/people/{me}", json={"disabled": True}).status_code == 400


def test_each_person_uses_their_own_google_key(alice, bob, fake_google):
    # Bob has no key: the admin's server-wide key is not lent to him.
    assert bob.get("/api/auth/me").json()["google"] is False
    assert bob.get("/api/search?q=fu").status_code == 503

    assert bob.put("/api/auth/google-key", json={"key": "not-a-real-key-000000000"}).status_code == 400
    saved = bob.put("/api/auth/google-key", json={"key": "AIzaBOBS-OWN-KEY-0123456789abcd"})
    assert saved.status_code == 200 and saved.json()["user"]["google_key_tail"] == "abcd"
    assert "AIzaBOBS" not in saved.text and "AIzaBOBS" not in bob.get("/api/auth/me").text

    KEYS_USED.clear()
    assert bob.get("/api/search?q=fu").status_code == 200
    assert alice.get("/api/search?q=fu").status_code == 200
    assert KEYS_USED == ["AIzaBOBS-OWN-KEY-0123456789abcd", "SUPER-SECRET-KEY-123"]

    # Stored sealed, and never visible to the admin.
    raw = open(os.environ["DB_PATH"], "rb").read()
    assert b"AIzaBOBS" not in raw
    assert "AIzaBOBS" not in alice.get("/api/admin/overview").text and "abcd" not in alice.get("/api/admin/overview").text

    assert bob.delete("/api/auth/google-key").json()["user"]["google"] is False
    assert bob.get("/api/search?q=fu").status_code == 503


def test_profile_and_preferences(alice, fake_google):
    r = alice.patch("/api/auth/profile", json={"display_name": "Alice A", "theme": "dark", "units": "mi", "maps_app": "amap", "radius_km": 15})
    user = r.json()["user"]
    assert user["display_name"] == "Alice A" and user["prefs"] == {"theme": "dark", "maps_app": "amap", "units": "mi", "radius_km": 15}
    assert alice.patch("/api/auth/profile", json={"theme": "neon"}).status_code == 422
    assert alice.patch("/api/auth/profile", json={"email": "not-an-email"}).status_code == 400
    # A partial update leaves the rest alone.
    assert alice.patch("/api/auth/profile", json={"units": "km"}).json()["user"]["prefs"]["theme"] == "dark"
    # New destinations use this person's reach.
    dest = alice.post("/api/places", json={"google_place_id": "gid_fuhehui_0001"}).json()["destination"]
    assert dest["radius_km"] == 15


def test_storage_ceiling_per_person(alice, bob):
    alice.patch("/api/admin/settings", json={"storage_cap_mb": 10})
    big = b"\x89PNG\r\n\x1a\n" + b"0" * (6 * 1024 * 1024)
    assert bob.post("/api/inbox", files={"file": ("a.png", big, "image/png")}).status_code == 200
    full = bob.post("/api/inbox", files={"file": ("b.png", big, "image/png")})
    assert full.status_code == 413 and "full" in full.json()["detail"]
    assert bob.post("/api/inbox", data={"text": "notes still save"}).status_code == 200
    assert alice.post("/api/inbox", files={"file": ("a.png", big, "image/png")}).status_code == 200  # her own allowance
    item = bob.get("/api/state").json()["inbox"][-1]
    bob.delete(f"/api/inbox/{item['id']}")
    assert bob.post("/api/inbox", files={"file": ("b.png", big, "image/png")}).status_code == 200  # space freed


def test_delete_my_own_account(alice, bob):
    bob.post("/api/places", json={"name": "Mine", "destination_name": "Bali"})
    assert bob.post("/api/auth/delete-account", json={"password": "wrong"}).status_code == 400
    # The admin cannot walk away while others still depend on the server.
    assert alice.post("/api/auth/delete-account", json={"password": "alice-pass-1"}).status_code == 409
    assert bob.post("/api/auth/delete-account", json={"password": "bob-pass-12"}).status_code == 200
    assert bob.get("/api/state").status_code == 401
    assert [p["username"] for p in alice.get("/api/admin/overview").json()["people"]] == ["alice"]
    assert alice.post("/api/auth/delete-account", json={"password": "alice-pass-1"}).status_code == 200
    with make_client() as c:
        assert c.get("/api/auth/me").json()["signup"]["first"] is True  # the server is unclaimed again


def test_invited_person_is_asked_for_email_when_mail_works(alice, outbox):
    token = invite(alice)
    with make_client() as c:
        assert c.post("/api/auth/register", json={**NEW, "invite": token}).status_code == 400
        r = c.post("/api/auth/register", json={**NEW, "invite": token, "email": "carol@example.test"})
        assert r.status_code == 200 and r.json()["user"]["username"] == "carol"  # signed in at once: the admin vouched
        assert outbox[-1]["to"] == "carol@example.test"
        assert c.get("/api/state").status_code == 200


def test_admin_email_test(alice, outbox, monkeypatch):
    assert alice.post("/api/admin/test-email").status_code == 400  # no address of her own yet
    alice.patch("/api/auth/profile", json={"email": "alice@example.test", "password": "alice-pass-1"})
    outbox.clear()
    assert alice.post("/api/admin/test-email").json() == {"ok": True, "sent_to": "alice@example.test"}
    # When it fails the admin is told what to check, and nothing the mail server said.
    import smtplib, mailer
    for problem, hint in ((smtplib.SMTPAuthenticationError(535, b"no such user bob"), "SMTP_PASSWORD"), (TimeoutError(), "SMTP_HOST"),
                          (smtplib.SMTPSenderRefused(553, b"relaying", "x"), "SMTP_FROM"), (smtplib.SMTPServerDisconnected("x"), "SMTPServerDisconnected")):
        def fail(*_, problem=problem):
            raise problem
        monkeypatch.setattr(mailer, "send", fail)
        r = alice.post("/api/admin/test-email")
        assert r.status_code == 502 and hint in r.json()["detail"] and "bob" not in r.json()["detail"]
    assert outbox[0]["subject"] == "Places email test"


def test_signup_is_throttled(alice, outbox):
    alice.patch("/api/admin/settings", json={"signup_mode": "open"})
    with make_client() as c:
        codes = [c.post("/api/auth/register", json={"username": f"user{i}", "password": "long-enough-1", "email": f"u{i}@example.test"}).status_code for i in range(12)]
    # Ten sign-ups an hour from one address, and the admin's own was the first.
    assert codes[:9] == [200] * 9 and codes[9:] == [429, 429, 429]


def test_existing_database_gets_an_admin(app_env):
    from db import init_db
    from test_app import OLD_SCHEMA
    path = os.environ["DB_PATH"]; os.makedirs(os.path.dirname(path))
    conn = sqlite3.connect(path); conn.executescript(OLD_SCHEMA)
    for name in ("first", "second"):
        conn.execute("INSERT INTO users (username,password,created,email) VALUES (?,?,?,?)", (name, "x:y", "2025-01-01", ""))
    conn.commit(); conn.close()
    init_db()
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT username, role FROM users ORDER BY id").fetchall() == [("first", "admin"), ("second", "user")]
    conn.close()


def test_rescue_commands(alice, bob, app_env):
    env = {**os.environ, "PYTHONPATH": os.path.join(os.path.dirname(__file__), "..", "app")}
    run = lambda *args: subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "..", "app", "manage.py"), *args],
                                       capture_output=True, text=True, env=env)
    listing = run("people").stdout
    assert "alice" in listing and "admin" in listing and "bob" in listing
    out = run("reset-link", "alice").stdout
    token = out.split("token=")[1].strip()
    with make_client() as c:
        assert c.post("/api/auth/reset", json={"token": token, "new_password": "rescued-pass-1"}).status_code == 200
        assert c.post("/api/auth/login", json={"username": "alice", "password": "rescued-pass-1"}).status_code == 200
    assert run("reset-link", "nobody").returncode == 1
    assert "bob is now the admin" in run("make-admin", "bob").stdout
    assert bob.get("/api/admin/overview").status_code == 200 and alice.get("/api/admin/overview").status_code in (401, 403)


def test_secret_key_file_is_private(alice, bob, fake_google):
    bob.put("/api/auth/google-key", json={"key": "AIzaBOBS-OWN-KEY-0123456789abcd"})
    path = os.path.join(os.path.dirname(os.environ["DB_PATH"]), "secret.key")
    assert os.path.isfile(path) and oct(os.stat(path).st_mode & 0o777) == "0o600"
    # The static file handler must never serve it.
    with make_client() as c:
        for url in ("/secret.key", "/..%2fdata%2fsecret.key", f"/{path}"):
            assert open(path, "rb").read() not in c.get(url).content


# ── findings from the independent security review ─────────────────────────
def test_admin_never_holds_a_reset_link_when_the_person_can_be_emailed(alice, bob, outbox):
    confirm_email(bob, outbox, "bob@example.test", "bob-pass-12")
    bob_id = next(p["id"] for p in alice.get("/api/admin/overview").json()["people"] if p["username"] == "bob")
    r = alice.post(f"/api/admin/people/{bob_id}/reset")
    assert r.json() == {"emailed": True} and "token" not in r.text
    assert outbox[-1]["to"] == "bob@example.test" and "/reset#token=" in outbox[-1]["body"]
    with make_client() as c:
        c.post("/api/auth/reset", json={"token": token_in(outbox[-1]), "new_password": "bob-new-pass-1"})
        # Bob did it himself from his own inbox, so there is nothing to warn him about.
        assert c.post("/api/auth/login", json={"username": "bob", "password": "bob-new-pass-1"}).json()["user"]["admin_reset_at"] == ""


def test_changing_email_needs_the_password(bob, outbox):
    assert bob.patch("/api/auth/profile", json={"email": "new@example.test"}).status_code == 400
    assert bob.patch("/api/auth/profile", json={"email": "new@example.test", "password": "wrong"}).status_code == 400
    assert bob.get("/api/auth/me").json()["user"]["email"] == ""
    assert bob.patch("/api/auth/profile", json={"email": "new@example.test", "password": "bob-pass-12"}).status_code == 200
    assert bob.patch("/api/auth/profile", json={"units": "mi"}).status_code == 200  # other settings need no password


def test_reset_emails_only_go_to_a_confirmed_address(bob, outbox):
    bob.patch("/api/auth/profile", json={"email": "typo@example.test", "password": "bob-pass-12"})
    outbox.clear()
    with make_client() as c:
        assert c.post("/api/auth/forgot", json={"email": "typo@example.test"}).json() == {"ok": True}
        assert outbox == []  # a mistyped address must not receive the way into the account
        assert c.post("/api/auth/login", json={"username": "typo@example.test", "password": "bob-pass-12"}).status_code == 401
        assert c.post("/api/auth/login", json={"username": "bob", "password": "bob-pass-12"}).status_code == 200


def test_confirmation_link_only_confirms_the_address_it_was_sent_to(bob, outbox):
    bob.patch("/api/auth/profile", json={"email": "mine@example.test", "password": "bob-pass-12"})
    old = token_in(outbox[-1])
    bob.patch("/api/auth/profile", json={"email": "victim@corp.test", "password": "bob-pass-12"})
    assert bob.post("/api/auth/verify", json={"token": old}).status_code == 400
    assert bob.get("/api/auth/me").json()["user"]["email_verified"] is False


def test_nobody_can_hold_someone_elses_address_hostage(alice, bob, outbox):
    alice.patch("/api/admin/settings", json={"signup_mode": "open"})
    # Bob claims an address that is not his, and a stranger starts a sign-up with it. Neither confirms.
    bob.patch("/api/auth/profile", json={"email": "victim@corp.test", "password": "bob-pass-12"})
    with make_client() as c:
        c.post("/api/auth/register", json={"username": "squatter", "password": "long-enough-1", "email": "victim@corp.test"})
    # The real owner can still sign up, with the name the squatter took as well.
    with make_client() as c:
        r = c.post("/api/auth/register", json={"username": "squatter", "password": "victim-pass-1", "email": "victim@corp.test"})
        assert r.json() == {"user": None, "verify": True}
        assert c.post("/api/auth/verify", json={"token": token_in(outbox[-1])}).status_code == 200
        assert c.post("/api/auth/login", json={"username": "victim@corp.test", "password": "victim-pass-1"}).status_code == 200
    assert bob.get("/api/auth/me").json()["user"]["email"] == ""  # his unconfirmed claim is gone


def test_old_links_die_when_the_password_or_email_changes(alice, bob):
    bob_id = next(p["id"] for p in alice.get("/api/admin/overview").json()["people"] if p["username"] == "bob")
    link = lambda: alice.post(f"/api/admin/people/{bob_id}/reset").json()["path"].split("token=")[1]
    first, second = link(), link()
    bob.post("/api/auth/password", json={"current_password": "bob-pass-12", "new_password": "bob-pass-13"})
    with make_client() as c:
        assert c.post("/api/auth/reset", json={"token": first, "new_password": "attacker-pass-1"}).status_code == 400
    third = link()
    bob.patch("/api/auth/profile", json={"email": "b@example.test", "password": "bob-pass-13"})
    with make_client() as c:
        assert c.post("/api/auth/reset", json={"token": third, "new_password": "attacker-pass-1"}).status_code == 400
    fourth, fifth = link(), link()
    with make_client() as c:
        assert c.post("/api/auth/reset", json={"token": fourth, "new_password": "bob-pass-14"}).status_code == 200
        assert c.post("/api/auth/reset", json={"token": fifth, "new_password": "attacker-pass-1"}).status_code == 400  # one use ends them all
    assert second  # issued before the password change, covered by `first`


def test_open_signup_that_cannot_send_mail_leaves_nothing_behind(alice, outbox, monkeypatch):
    alice.patch("/api/admin/settings", json={"signup_mode": "open"})
    def broken(*a):
        raise OSError("mail server down")
    monkeypatch.setattr(mailer, "send", broken)
    with make_client() as c:
        assert c.post("/api/auth/register", json={**NEW, "email": "carol@example.test"}).status_code == 502
    assert [p["username"] for p in alice.get("/api/admin/overview").json()["people"]] == ["alice"]
    monkeypatch.setattr(mailer, "send", lambda to, subject, body: outbox.append({"to": to, "subject": subject, "body": body}))
    with make_client() as c:
        assert c.post("/api/auth/register", json={**NEW, "email": "carol@example.test"}).json()["verify"] is True


def test_confirmation_can_be_sent_again(alice, outbox):
    alice.patch("/api/admin/settings", json={"signup_mode": "open"})
    with make_client() as c:
        c.post("/api/auth/register", json={**NEW, "email": "carol@example.test"})
        outbox.clear()
        assert c.post("/api/auth/resend", json={"who": "carol"}).json() == {"ok": True}
        assert c.post("/api/auth/resend", json={"who": "nobody"}).json() == {"ok": True}
        assert len(outbox) == 1
        assert c.post("/api/auth/verify", json={"token": token_in(outbox[0])}).status_code == 200


def test_email_addresses_are_checked_strictly(bob):
    for bad in ("victim@x.test,foo.bar", "a b@x.test", "a@b", "<a@b.test>", "a@b.test\nBcc: x@y.test", "a;b@x.test"):
        assert bob.patch("/api/auth/profile", json={"email": bad, "password": "bob-pass-12"}).status_code == 400, bad
    assert bob.patch("/api/auth/profile", json={"email": "First.Last+tag@Sub.Example.co", "password": "bob-pass-12"}).status_code == 200


def test_mail_is_encrypted_unless_switched_off_on_purpose(monkeypatch):
    calls = []

    class FakeSMTP:
        def __init__(self, host, port, timeout=None, context=None): calls.append(("connect", port))
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def starttls(self, context=None): calls.append("starttls")
        def login(self, u, p): calls.append("login")
        def send_message(self, m): calls.append("send")

    monkeypatch.setattr(mailer.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setenv("SMTP_HOST", "smtp.example.test"); monkeypatch.setenv("SMTP_FROM", "t@example.test")
    monkeypatch.setenv("SMTP_USERNAME", "u"); monkeypatch.setenv("SMTP_PASSWORD", "p")
    for value in ("", "starttls", None):  # an empty setting must not turn encryption off
        calls.clear()
        monkeypatch.delenv("SMTP_SECURITY", raising=False) if value is None else monkeypatch.setenv("SMTP_SECURITY", value)
        mailer.send("a@b.test", "s", "b")
        assert calls == [("connect", 587), "starttls", "login", "send"], value
    calls.clear(); monkeypatch.setenv("SMTP_SECURITY", "off")
    mailer.send("a@b.test", "s", "b")
    assert "starttls" not in calls
    monkeypatch.setenv("SMTP_SECURITY", "nonsense")
    try:
        mailer.send("a@b.test", "s", "b"); assert False
    except ValueError:
        pass


def test_resend_my_own_confirmation(alice, outbox, monkeypatch):
    import mailer
    assert alice.post("/api/auth/resend-mine").status_code == 400  # no address yet
    alice.patch("/api/auth/profile", json={"email": "alice@example.test", "password": "alice-pass-1"})
    sent = len(outbox)
    assert alice.post("/api/auth/resend-mine").json() == {"ok": True, "sent_to": "alice@example.test"}
    assert len(outbox) == sent + 1 and outbox[-1]["to"] == "alice@example.test"
    with monkeypatch.context() as m:
        def fail(*_):
            raise OSError("mail.internal refused")
        m.setattr(mailer, "send", fail)
        r = alice.post("/api/auth/resend-mine")
        assert r.status_code == 502 and "internal" not in r.json()["detail"]
    assert alice.post("/api/auth/verify", json={"token": token_in(outbox[-1])}).status_code == 200
    assert alice.post("/api/auth/resend-mine").status_code == 400  # confirmed: nothing to send
    with make_client() as c:
        assert c.post("/api/auth/resend-mine").status_code == 401
