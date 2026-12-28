"""SQLite access, schema, and one-way migration from the pre-redesign schema."""
import json
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import date
from pathlib import Path

import geo


def db_path():
    return os.environ.get("DB_PATH", "/data/places.db")


def adopt_old_database():
    """The app used to be called Travel and kept its data in travel.db. Carry that file over, once."""
    new = Path(db_path())
    old = new.with_name("travel.db")
    if new.name != "places.db" or new.exists() or not old.exists():
        return False
    for suffix in ("", "-wal", "-shm"):  # the write-ahead files belong to the database and must move with it
        part = Path(str(old) + suffix)
        if part.exists():
            part.rename(str(new) + suffix)
    return True


def data_dir():
    return Path(os.environ.get("DATA_DIR") or Path(db_path()).parent)


def upload_dir():
    d = data_dir() / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d


@contextmanager
def db():
    conn = sqlite3.connect(db_path(), timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# Columns the redesign uses. Older databases have extra legacy columns
# (tags, intent, reviews, ...) which are left in place and ignored.
PLACE_COLUMNS = [
    ("user_id", "INTEGER DEFAULT 0"), ("destination_id", "INTEGER"), ("dest_manual", "INTEGER DEFAULT 0"),
    ("located", "INTEGER DEFAULT 1"),
    ("address", "TEXT DEFAULT ''"), ("country", "TEXT DEFAULT ''"), ("city", "TEXT DEFAULT ''"),
    ("district", "TEXT DEFAULT ''"), ("local_name", "TEXT DEFAULT ''"), ("local_address", "TEXT DEFAULT ''"),
    ("photo", "TEXT DEFAULT ''"), ("photos", "TEXT DEFAULT '[]'"),
    ("google_place_id", "TEXT DEFAULT ''"), ("google_maps_url", "TEXT DEFAULT ''"),
    ("phone", "TEXT DEFAULT ''"), ("website", "TEXT DEFAULT ''"),
    ("rating", "REAL DEFAULT 0"), ("rating_count", "INTEGER DEFAULT 0"), ("price_level", "TEXT DEFAULT ''"),
    ("hours", "TEXT DEFAULT ''"), ("periods", "TEXT DEFAULT '[]'"), ("utc_offset", "INTEGER"),
    ("place_type", "TEXT DEFAULT ''"), ("types", "TEXT DEFAULT '[]'"),
    # Grouping: the saved place this one is shown under, such as the mall around a shop. `containing` is what
    # Google says it sits in, as Google ids. `parent_manual` marks a choice made by hand, which Google never undoes.
    ("parent_id", "INTEGER"), ("parent_manual", "INTEGER DEFAULT 0"), ("containing", "TEXT DEFAULT '[]'"),
    ("note", "TEXT DEFAULT ''"), ("source_url", "TEXT DEFAULT ''"), ("source_title", "TEXT DEFAULT ''"),
    ("visited", "INTEGER DEFAULT 0"), ("visited_at", "TEXT DEFAULT ''"), ("favorite", "INTEGER DEFAULT 0"),
]


USER_COLUMNS = [
    ("role", "TEXT DEFAULT 'user'"), ("email", "TEXT DEFAULT ''"), ("email_verified", "INTEGER DEFAULT 0"),
    ("pending", "INTEGER DEFAULT 0"), ("disabled", "INTEGER DEFAULT 0"), ("last_seen", "TEXT DEFAULT ''"),
    ("prefs", "TEXT DEFAULT '{}'"), ("google_key", "TEXT DEFAULT ''"), ("admin_reset_at", "TEXT DEFAULT ''"),
]

# Server-wide choices the admin can change. Stored in the meta table.
SETTINGS = {"signup_mode": "invite", "invite_days": "7", "storage_cap_mb": "500"}


def get_setting(conn, key):
    row = conn.execute("SELECT value FROM meta WHERE key=?", (f"setting:{key}",)).fetchone()
    return row["value"] if row else SETTINGS[key]


def set_setting(conn, key, value):
    conn.execute("INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)", (f"setting:{key}", str(value)))


def _columns(conn, table):
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}


def _tables(conn):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def init_db():
    Path(db_path()).parent.mkdir(parents=True, exist_ok=True)
    adopt_old_database()
    with db() as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
        conn.execute(
            """CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
            display_name TEXT DEFAULT '', password TEXT NOT NULL, created TEXT NOT NULL)"""
        )
        have_user = _columns(conn, "users")
        for col, typedef in USER_COLUMNS:
            if col not in have_user:
                conn.execute(f"ALTER TABLE users ADD COLUMN {col} {typedef}")
        # One-time links: invitations, password resets and email confirmations. Stored hashed.
        conn.execute(
            """CREATE TABLE IF NOT EXISTS tokens (
            token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER, created TEXT NOT NULL,
            expires TEXT NOT NULL, used INTEGER DEFAULT 0, email TEXT DEFAULT '', origin TEXT DEFAULT '')"""
        )
        token_cols = _columns(conn, "tokens")
        for col in ("email", "origin"):
            if col not in token_cols:
                conn.execute(f"ALTER TABLE tokens ADD COLUMN {col} TEXT DEFAULT ''")
        conn.execute(
            """CREATE TABLE IF NOT EXISTS auth_sessions (
            token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT NOT NULL, expires TEXT NOT NULL)"""
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS destinations (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL,
            lat REAL, lng REAL, radius_km REAL DEFAULT 40, maps_app TEXT DEFAULT '', created TEXT NOT NULL)"""
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS inbox (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL,
            url TEXT DEFAULT '', title TEXT DEFAULT '', words TEXT DEFAULT '',
            image TEXT DEFAULT '', image_type TEXT DEFAULT '', done INTEGER DEFAULT 0, created TEXT NOT NULL)"""
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS places (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
            lat REAL NOT NULL DEFAULT 0, lng REAL NOT NULL DEFAULT 0, saved TEXT NOT NULL DEFAULT '')"""
        )
        have = _columns(conn, "places")
        for col, typedef in PLACE_COLUMNS:
            if col not in have:
                conn.execute(f"ALTER TABLE places ADD COLUMN {col} {typedef}")
        inbox_cols = _columns(conn, "inbox")
        if "client_key" not in inbox_cols:
            conn.execute("ALTER TABLE inbox ADD COLUMN client_key TEXT DEFAULT ''")
        if "country" not in _columns(conn, "destinations"):  # set by hand; otherwise taken from its places
            conn.execute("ALTER TABLE destinations ADD COLUMN country TEXT DEFAULT ''")
        if "route" not in _columns(conn, "destinations"):  # the saved route through some of its places, as JSON
            conn.execute("ALTER TABLE destinations ADD COLUMN route TEXT DEFAULT ''")
        if "image_size" not in inbox_cols:
            conn.execute("ALTER TABLE inbox ADD COLUMN image_size INTEGER DEFAULT 0")
            for row in conn.execute("SELECT id, image FROM inbox WHERE image!=''").fetchall():
                path = upload_dir() / row["image"]
                conn.execute("UPDATE inbox SET image_size=? WHERE id=?", (path.stat().st_size if path.is_file() else 0, row["id"]))
        # Saved routes: an order through some of a person's places, in one destination or several, with a name.
        # destination_id is only where the route is kept, and moves on when that destination goes
        # (places._drop_dest). (Databases from long ago may still carry an unused table called "routes".)
        conn.execute(
            """CREATE TABLE IF NOT EXISTS saved_routes (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
            destination_id INTEGER NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
            name TEXT NOT NULL, plan TEXT NOT NULL, created TEXT NOT NULL)"""
        )
        conn.execute("CREATE INDEX IF NOT EXISTS saved_routes_user ON saved_routes(user_id)")
        if "done" not in _columns(conn, "saved_routes"):  # the day the route was finished, or empty
            conn.execute("ALTER TABLE saved_routes ADD COLUMN done TEXT DEFAULT ''")
        # A destination used to hold one route, in a column of its own. Carry each over, once.
        for row in conn.execute("SELECT id, user_id, route FROM destinations WHERE route IS NOT NULL AND route!=''").fetchall():
            conn.execute("INSERT INTO saved_routes (user_id,destination_id,name,plan,created) VALUES (?,?,?,?,?)",
                         (row["user_id"], row["id"], "Route 1", row["route"], date.today().isoformat()))
            conn.execute("UPDATE destinations SET route='' WHERE id=?", (row["id"],))
        conn.execute("CREATE INDEX IF NOT EXISTS places_user ON places(user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS inbox_user ON inbox(user_id)")
        migrated = _migrate_legacy(conn, have)
        # There is always exactly one way in for administration: the earliest account.
        if not conn.execute("SELECT 1 FROM users WHERE role='admin' LIMIT 1").fetchone():
            conn.execute("UPDATE users SET role='admin' WHERE id=(SELECT MIN(id) FROM users)")
    if migrated:
        # Rewrite the file so removed secrets (old tokens, keyed photo URLs) do not linger in free pages.
        conn = sqlite3.connect(db_path(), isolation_level=None)
        try:
            conn.execute("VACUUM")
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()


def _migrate_legacy(conn, old_place_columns):
    done = conn.execute("SELECT value FROM meta WHERE key='schema'").fetchone()
    if done and int(done["value"]) >= 2:
        return False

    # Old session tokens were stored in the clear and never expired. Drop them all.
    if "sessions" in _tables(conn):
        conn.execute("DROP TABLE sessions")

    # Imports used to land on user 0, invisible to their owner. With a single
    # account there is no doubt whose they are.
    conn.execute("UPDATE places SET user_id=0 WHERE user_id IS NULL")
    users = conn.execute("SELECT id FROM users").fetchall()
    if len(users) == 1:
        conn.execute("UPDATE places SET user_id=? WHERE user_id=0", (users[0]["id"],))

    if "notes" in old_place_columns:
        conn.execute("UPDATE places SET note=notes WHERE (note IS NULL OR note='') AND notes IS NOT NULL AND notes!=''")

    # Stored photo URLs embedded the Google API key. Keep only the photo name.
    for row in conn.execute("SELECT id, photo, photos FROM places WHERE photo LIKE '%key=%'").fetchall():
        try:
            names = json.loads(row["photos"] or "[]")
        except ValueError:
            names = []
        if not names:
            m = re.search(r"/v1/(places/[^/]+/photos/[^/]+)/media", row["photo"] or "")
            if m:
                names = [m.group(1)]
        conn.execute("UPDATE places SET photo='', photos=? WHERE id=?", (json.dumps(names), row["id"]))

    # File every existing place under a destination, oldest first, by distance.
    touched = set()
    # Rows still ownerless (several accounts, so no way to tell whose they are) are left
    # untouched rather than filed under a destination nobody can open.
    rows = conn.execute(
        "SELECT id, user_id, lat, lng, city, country FROM places WHERE destination_id IS NULL AND user_id>0 ORDER BY id"
    ).fetchall()
    for p in rows:
        hint = p["city"] or p["country"] or "Unsorted"
        if p["lat"] or p["lng"]:
            dest = geo.assign(conn, p["user_id"], p["lat"], p["lng"], hint, country=p["country"] or "")
            conn.execute("UPDATE places SET destination_id=?, located=1 WHERE id=?", (dest, p["id"]))
        else:
            dest = geo.find_or_create_by_name(conn, p["user_id"], hint)
            conn.execute("UPDATE places SET destination_id=?, located=0 WHERE id=?", (dest, p["id"]))
        touched.add(dest)
    for dest in touched:
        geo.recentre(conn, dest)

    conn.execute("INSERT OR REPLACE INTO meta (key,value) VALUES ('schema','2')")
    return True


def today():
    return date.today().isoformat()
