"""Study Desk: a small self-hosted learning tracker. Standard library only."""
import base64
import datetime as dt
import hmac
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
DB_PATH = Path(os.environ.get("STUDY_DB", ROOT / "data" / "study.db"))
PASSWORD = os.environ.get("STUDY_PASSWORD", "")
# Days until a flashcard comes back, by how often in a row you got it right.
INTERVALS = [0, 1, 3, 7, 14, 30]
STATIC = {
    "/": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/style.css": ("style.css", "text/css"),
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY, day TEXT, subject TEXT, minutes INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS cards(word TEXT PRIMARY KEY, box INTEGER, due TEXT, misses INTEGER);
CREATE TABLE IF NOT EXISTS done(key TEXT PRIMARY KEY, day TEXT);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, text TEXT, day TEXT, done_day TEXT);
CREATE TABLE IF NOT EXISTS subjects(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE IF NOT EXISTS topics(id INTEGER PRIMARY KEY, subject_id INTEGER, name TEXT, done_day TEXT);
CREATE TABLE IF NOT EXISTS activity(day TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS folders(id INTEGER PRIMARY KEY, name TEXT);
-- Which folder an item is in. Items are "spanish", "c" or "subject-<id>".
CREATE TABLE IF NOT EXISTS places(item TEXT PRIMARY KEY, folder_id INTEGER);
"""


def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.executescript(SCHEMA)
    if db.execute("PRAGMA user_version").fetchone()[0] < 1:
        add_starter_folders(db)
    return db


def add_starter_folders(db):
    """Runs once per database, so deleted or renamed folders stay that way."""
    with db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("PRAGMA user_version").fetchone()[0] >= 1:
            return
        for name, item in (("Languages", "spanish"), ("Coding", "c")):
            folder = db.execute("INSERT INTO folders(name) VALUES(?)", (name,)).lastrowid
            db.execute("INSERT INTO places VALUES(?,?)", (item, folder))
        db.execute("PRAGMA user_version = 1")


def place(db, item, folder_id):
    """Put an item in a folder, or at the top level when folder_id is empty."""
    db.execute("DELETE FROM places WHERE item=?", (item,))
    if folder_id in (None, ""):
        return
    if not db.execute("SELECT 1 FROM folders WHERE id=?", (int(folder_id),)).fetchone():
        raise ValueError("that folder does not exist")
    db.execute("INSERT INTO places VALUES(?,?)", (item, int(folder_id)))


def content():
    """Lessons are re-read on every request, so editing the JSON needs no restart."""
    return {
        name: json.loads((ROOT / "content" / f"{name}.json").read_text(encoding="utf-8"))
        for name in ("spanish", "c")
    }


def state(db):
    def rows(sql):
        return [dict(r) for r in db.execute(sql)]

    return {
        "content": content(),
        "journal": rows("SELECT * FROM journal ORDER BY day DESC, id DESC"),
        "cards": rows("SELECT * FROM cards"),
        "done": rows("SELECT * FROM done"),
        "tasks": rows("SELECT * FROM tasks ORDER BY id"),
        "subjects": rows("SELECT * FROM subjects ORDER BY id"),
        "topics": rows("SELECT * FROM topics ORDER BY id"),
        "folders": rows("SELECT * FROM folders ORDER BY id"),
        "places": rows("SELECT * FROM places"),
        "days": [r["day"] for r in db.execute("SELECT day FROM activity ORDER BY day")],
    }


def text(body, key, limit):
    value = str(body.get(key, "")).strip()
    if not value or len(value) > limit:
        raise ValueError(f"{key} must be 1 to {limit} characters")
    return value


def act(db, action, body):
    """Apply one change. `today` is the browser's date, so time zones behave."""
    today = dt.date.fromisoformat(body["today"])
    day = today.isoformat()
    studied = False

    if action == "journal/add":
        minutes = int(body.get("minutes", 0))
        if not 0 <= minutes <= 1440:
            raise ValueError("minutes must be between 0 and 1440")
        db.execute("INSERT INTO journal(day, subject, minutes, note) VALUES(?,?,?,?)",
                   (day, text(body, "subject", 60), minutes, text(body, "note", 4000)))
        studied = True
    elif action == "journal/delete":
        db.execute("DELETE FROM journal WHERE id=?", (int(body["id"]),))
    elif action == "cards/answer":
        word = text(body, "word", 100)
        old = db.execute("SELECT box, misses FROM cards WHERE word=?", (word,)).fetchone()
        box, misses = (old["box"], old["misses"]) if old else (0, 0)
        if body.get("correct"):
            box = min(box + 1, len(INTERVALS) - 1)
        else:
            box, misses = 0, misses + 1
        due = (today + dt.timedelta(days=INTERVALS[box])).isoformat()
        db.execute("INSERT OR REPLACE INTO cards VALUES(?,?,?,?)", (word, box, due, misses))
        studied = True
    elif action == "done/toggle":
        key = text(body, "key", 100)
        if not db.execute("DELETE FROM done WHERE key=?", (key,)).rowcount:
            db.execute("INSERT INTO done VALUES(?,?)", (key, day))
            studied = True
    elif action == "tasks/add":
        db.execute("INSERT INTO tasks(text, day) VALUES(?,?)", (text(body, "text", 200), day))
    elif action in ("tasks/toggle", "topics/toggle"):
        table = action.split("/")[0]  # one of two fixed names
        row = db.execute(f"SELECT done_day FROM {table} WHERE id=?", (int(body["id"]),)).fetchone()
        if not row:
            raise ValueError("not found")
        studied = row["done_day"] is None
        db.execute(f"UPDATE {table} SET done_day=? WHERE id=?",
                   (day if studied else None, int(body["id"])))
    elif action == "tasks/delete":
        db.execute("DELETE FROM tasks WHERE id=?", (int(body["id"]),))
    elif action == "subjects/add":
        new = db.execute("INSERT INTO subjects(name) VALUES(?)", (text(body, "name", 60),)).lastrowid
        place(db, f"subject-{new}", body.get("folder_id"))
    elif action == "subjects/delete":
        db.execute("DELETE FROM topics WHERE subject_id=?", (int(body["id"]),))
        db.execute("DELETE FROM subjects WHERE id=?", (int(body["id"]),))
        place(db, f"subject-{int(body['id'])}", None)
    elif action == "folders/add":
        db.execute("INSERT INTO folders(name) VALUES(?)", (text(body, "name", 60),))
    elif action == "folders/delete":
        # The subjects inside are kept and move to the top level.
        db.execute("DELETE FROM places WHERE folder_id=?", (int(body["id"]),))
        db.execute("DELETE FROM folders WHERE id=?", (int(body["id"]),))
    elif action == "items/move":
        item = text(body, "item", 40)
        known = {"spanish", "c"} | {f"subject-{r['id']}" for r in db.execute("SELECT id FROM subjects")}
        if item not in known:
            raise ValueError("that subject does not exist")
        place(db, item, body.get("folder_id"))
    elif action == "topics/add":
        db.execute("INSERT INTO topics(subject_id, name) VALUES(?,?)",
                   (int(body["subject_id"]), text(body, "name", 200)))
    elif action == "topics/delete":
        db.execute("DELETE FROM topics WHERE id=?", (int(body["id"]),))
    else:
        raise LookupError(action)

    if studied:
        db.execute("INSERT OR IGNORE INTO activity VALUES(?)", (day,))


class Handler(BaseHTTPRequestHandler):
    def send(self, status, data, kind="application/json", extra=()):
        self.send_response(status)
        self.send_header("Content-Type", f"{kind}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in extra:
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, value, status=200):
        self.send(status, json.dumps(value).encode())

    def allowed(self):
        if not PASSWORD:
            return True
        try:
            kind, token = self.headers.get("Authorization", "").split(" ", 1)
            given = base64.b64decode(token).decode().split(":", 1)[1]
            if kind == "Basic" and hmac.compare_digest(given.encode(), PASSWORD.encode()):
                return True
        except (ValueError, IndexError):
            pass
        self.send(401, b"Password required", "text/plain",
                  [("WWW-Authenticate", 'Basic realm="Study Desk", charset="UTF-8"')])
        return False

    def do_GET(self):
        if not self.allowed():
            return
        path = self.path.split("?")[0]
        if path == "/api/state":
            db = connect()
            try:
                self.send_json(state(db))
            finally:
                db.close()
        elif path in STATIC:
            name, kind = STATIC[path]
            self.send(200, (ROOT / "static" / name).read_bytes(), kind)
        else:
            self.send(404, b"Not found", "text/plain")

    def do_POST(self):
        if not self.allowed():
            return
        # Requiring JSON stops other websites from posting forms at your server.
        if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            return self.send_json({"error": "expected JSON"}, 415)
        db = None
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 <= length <= 20000:
                return self.send_json({"error": "too large"}, 413)
            body = json.loads(self.rfile.read(length))
            db = connect()
            with db:
                act(db, self.path.removeprefix("/api/"), body)
            self.send_json(state(db))
        except LookupError as error:
            self.send_json({"error": f"unknown or missing: {error}"}, 400)
        except (ValueError, TypeError, AttributeError) as error:
            self.send_json({"error": str(error)}, 400)
        finally:
            if db:
                db.close()


def main():
    host = os.environ.get("STUDY_HOST", "127.0.0.1")
    port = int(os.environ.get("STUDY_PORT", "8000"))
    if host != "127.0.0.1" and not PASSWORD:
        print("Warning: no STUDY_PASSWORD set. Anyone who can reach this server can edit your data.")
    print(f"Study Desk on http://{host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
