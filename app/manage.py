"""Server-side rescue commands. Run inside the container:

    docker exec travel python manage.py reset-link <username>
    docker exec travel python manage.py make-admin <username>
    docker exec travel python manage.py people

For when the admin is locked out and nobody else can help.
"""
import os
import pwd
import sys


def _drop_privileges():
    """`docker exec` enters as root. Files it created in the data folder would lock the app out."""
    if os.geteuid() == 0:
        try:
            who = pwd.getpwnam("travel")
            os.setgid(who.pw_gid)
            os.setuid(who.pw_uid)
        except KeyError:
            pass


def main(argv):
    _drop_privileges()
    import auth
    from db import db, init_db
    init_db()
    command = argv[1] if len(argv) > 1 else ""
    name = argv[2].strip().lower() if len(argv) > 2 else ""
    with db() as conn:
        if command == "people":
            for r in conn.execute("SELECT username, role, disabled, created FROM users ORDER BY id"):
                print(f"{r['username']:24} {r['role']:6} {'disabled' if r['disabled'] else '':9} joined {r['created']}")
            return 0
        user = conn.execute("SELECT * FROM users WHERE username=?", (name,)).fetchone() if name else None
        if command in ("reset-link", "make-admin") and not user:
            print(f"No account named '{name}'. Run: python manage.py people")
            return 1
        if command == "reset-link":
            raw = auth.issue_token(conn, "reset", user["id"], hours=1, origin="cli")
            conn.execute("UPDATE users SET disabled=0, pending=0 WHERE id=?", (user["id"],))
            print("Open this within one hour to choose a new password:")
            print(f"  {auth.link('/reset', raw) if auth.mailer.base_url() else '<your Travel address>/reset#token=' + raw}")
            return 0
        if command == "make-admin":
            conn.execute("UPDATE users SET role='user' WHERE role='admin'")
            conn.execute("UPDATE users SET role='admin', disabled=0 WHERE id=?", (user["id"],))
            print(f"{user['username']} is now the admin.")
            return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
