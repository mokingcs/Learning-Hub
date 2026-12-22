"""Study Desk: a small self-hosted learning tracker. Standard library only."""
import base64
import datetime as dt
import hmac
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import anki

ROOT = Path(__file__).parent
DB_PATH = Path(os.environ.get("STUDY_DB", ROOT / "data" / "study.db"))
PASSWORD = os.environ.get("STUDY_PASSWORD", "")
# Days until a flashcard comes back, by how often in a row you got it right.
INTERVALS = [0, 1, 3, 7, 14, 30]
MAX_UPLOAD = 100 * 1024 * 1024
# Only PDFs open in the browser. Word files are downloaded.
FILE_TYPES = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "doc": "application/msword",
}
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
-- Imported material, also linked to an item. Files are in the database, so a backup has everything.
CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, item TEXT, name TEXT, kind TEXT, size INTEGER, day TEXT, data BLOB);
CREATE TABLE IF NOT EXISTS decks(id INTEGER PRIMARY KEY, item TEXT, name TEXT);
CREATE TABLE IF NOT EXISTS deck_cards(id INTEGER PRIMARY KEY, deck_id INTEGER, item TEXT, source TEXT, front TEXT, back TEXT,
  box INTEGER DEFAULT 0, due TEXT, misses INTEGER DEFAULT 0, UNIQUE(item, source));
CREATE INDEX IF NOT EXISTS deck_cards_deck ON deck_cards(deck_id);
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


def check_item(db, item):
    known = {"spanish", "c"} | {f"subject-{r['id']}" for r in db.execute("SELECT id FROM subjects")}
    if item not in known:
        raise ValueError("that subject does not exist")
    return item


def grade(box, misses, correct, today):
    """The next (box, due, misses) after an answer."""
    box, misses = (min(box + 1, len(INTERVALS) - 1), misses) if correct else (0, misses + 1)
    return box, (today + dt.timedelta(days=INTERVALS[box])).isoformat(), misses


def add_file(db, item, name, data, day):
    """Save a PDF or Word file, or the cards from an Anki deck. Returns what to tell the user."""
    check_item(db, item)
    name = "".join(c for c in name if c.isprintable()).strip()[-200:]
    kind = name.rpartition(".")[2].lower()
    if kind == "apkg":
        return add_deck(db, item, name[:-5], data)
    looks_right = {"pdf": b"%PDF-" in data[:1024], "docx": data[:4] == b"PK\x03\x04",
                   "doc": data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"}
    if kind not in looks_right:
        raise ValueError("only .apkg, .pdf, .docx and .doc files can be imported")
    if not looks_right[kind]:
        raise ValueError(f"this is not a real .{kind} file")
    db.execute("INSERT INTO files(item, name, kind, size, day, data) VALUES(?,?,?,?,?,?)",
               (item, name, kind, len(data), day, data))
    return f"Added {name}."


def add_deck(db, item, name, data):
    cards, skipped = anki.read_deck(data)
    if not cards:
        raise ValueError("this deck has no cards with text")
    row = db.execute("SELECT id FROM decks WHERE item=? AND name=?", (item, name)).fetchone()
    deck = row["id"] if row else db.execute("INSERT INTO decks(item, name) VALUES(?,?)", (item, name)).lastrowid
    count = "SELECT COUNT(*) FROM deck_cards WHERE item=?"
    before = db.execute(count, (item,)).fetchone()[0]
    # Importing a deck again updates its text and keeps your progress.
    db.executemany("""INSERT INTO deck_cards(deck_id, item, source, front, back) VALUES(?,?,?,?,?)
                      ON CONFLICT(item, source) DO UPDATE SET front=excluded.front, back=excluded.back""",
                   [(deck, item, *card) for card in cards])
    added = db.execute(count, (item,)).fetchone()[0] - before
    db.execute("DELETE FROM decks WHERE id=? AND NOT EXISTS (SELECT 1 FROM deck_cards WHERE deck_id=decks.id)", (deck,))
    parts = [f"{added} new cards"]
    if len(cards) > added:
        parts.append(f"{len(cards) - added} already there")
    if skipped:
        parts.append(f"{skipped} skipped because they have no text")
    return f"{name}: {', '.join(parts)}."


def next_card(db, item, day, last):
    """Due cards first, then new ones in the deck's order. The last card only returns when it is the only one."""
    row = db.execute("""SELECT id, front, back, due IS NULL AS new FROM deck_cards
                        WHERE item=? AND (due IS NULL OR due<=?)
                        ORDER BY id=?, due IS NULL, due, CASE WHEN due IS NULL THEN id ELSE RANDOM() END LIMIT 1""",
                     (item, day, last)).fetchone()
    return dict(row) if row else None


def content():
    """Lessons are re-read on every request, so editing the JSON needs no restart."""
    return {
        name: json.loads((ROOT / "content" / f"{name}.json").read_text(encoding="utf-8"))
        for name in ("spanish", "c")
    }


def state(db, day):
    def rows(sql):
        return [dict(r) for r in db.execute(sql)]

    decks = db.execute("""SELECT d.id, d.item, d.name, COUNT(c.id) AS total, COALESCE(SUM(c.box > 0), 0) AS learned,
                          COALESCE(SUM(c.due <= ?), 0) AS due, COALESCE(SUM(c.due IS NULL), 0) AS new
                          FROM decks d JOIN deck_cards c ON c.deck_id = d.id GROUP BY d.id ORDER BY d.id""", (day,))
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
        "files": rows("SELECT id, item, name, kind, size, day FROM files ORDER BY id"),
        "decks": [dict(r) for r in decks],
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
        box, due, misses = grade(box, misses, body.get("correct"), today)
        db.execute("INSERT OR REPLACE INTO cards VALUES(?,?,?,?)", (word, box, due, misses))
        studied = True
    elif action == "decks/answer":
        old = db.execute("SELECT box, misses FROM deck_cards WHERE id=?", (int(body["id"]),)).fetchone()
        if not old:
            raise ValueError("that card does not exist anymore")
        db.execute("UPDATE deck_cards SET box=?, due=?, misses=? WHERE id=?",
                   (*grade(old["box"], old["misses"], body.get("correct"), today), int(body["id"])))
        studied = True
    elif action == "decks/delete":
        db.execute("DELETE FROM deck_cards WHERE deck_id=?", (int(body["id"]),))
        db.execute("DELETE FROM decks WHERE id=?", (int(body["id"]),))
    elif action == "files/delete":
        db.execute("DELETE FROM files WHERE id=?", (int(body["id"]),))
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
        item = f"subject-{int(body['id'])}"
        place(db, item, None)
        for table in ("files", "decks", "deck_cards"):
            db.execute(f"DELETE FROM {table} WHERE item=?", (item,))
    elif action == "folders/add":
        db.execute("INSERT INTO folders(name) VALUES(?)", (text(body, "name", 60),))
    elif action == "folders/delete":
        # The subjects inside are kept and move to the top level.
        db.execute("DELETE FROM places WHERE folder_id=?", (int(body["id"]),))
        db.execute("DELETE FROM folders WHERE id=?", (int(body["id"]),))
    elif action == "items/move":
        place(db, check_item(db, text(body, "item", 40)), body.get("folder_id"))
    elif action == "topics/add":
        db.execute("INSERT INTO topics(subject_id, name) VALUES(?,?)",
                   (int(body["subject_id"]), text(body, "name", 200)))
    elif action == "topics/delete":
        db.execute("DELETE FROM topics WHERE id=?", (int(body["id"]),))
    else:
        raise LookupError(action)

    if studied:
        db.execute("INSERT OR IGNORE INTO activity VALUES(?)", (day,))


def day_of(values):
    return dt.date.fromisoformat(values["today"]).isoformat()


class Handler(BaseHTTPRequestHandler):
    def send(self, status, data, kind="application/json; charset=utf-8", extra=()):
        self.send_response(status)
        self.send_header("Content-Type", kind)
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
        self.send(401, b"Password required", "text/plain; charset=utf-8",
                  [("WWW-Authenticate", 'Basic realm="Study Desk", charset="UTF-8"')])
        return False

    def do_GET(self):
        if not self.allowed():
            return
        path, query = self.address()
        if path in STATIC:
            name, kind = STATIC[path]
            return self.send(200, (ROOT / "static" / name).read_bytes(), f"{kind}; charset=utf-8")
        db = connect()
        try:
            if path == "/api/state":
                self.send_json(state(db, day_of(query)))
            elif path == "/api/next-card":
                self.send_json({"card": next_card(db, query.get("item"), day_of(query), int(query.get("last") or 0))})
            elif path.startswith("/files/"):
                self.send_file(db, path)
            else:
                self.not_found()
        except (ValueError, KeyError) as error:
            self.send_json({"error": str(error)}, 400)
        finally:
            db.close()

    def address(self):
        parts = urlsplit(self.path)
        return parts.path, {key: values[0] for key, values in parse_qs(parts.query).items()}

    def not_found(self):
        self.send(404, b"Not found", "text/plain; charset=utf-8")

    def send_file(self, db, path):
        number = path.removeprefix("/files/")
        row = number.isdecimal() and db.execute("SELECT name, kind, data FROM files WHERE id=?", (int(number),)).fetchone()
        if not row:
            return self.not_found()
        how = "inline" if row["kind"] == "pdf" else "attachment"
        self.send(200, row["data"], FILE_TYPES[row["kind"]],
                  [("Content-Disposition", f"{how}; filename*=UTF-8''{quote(row['name'], safe='')}")])

    def do_POST(self):
        if not self.allowed():
            return
        path, query = self.address()
        upload = path == "/api/files/add"
        # Requiring these types stops other websites from posting forms at your server.
        expected = "application/octet-stream" if upload else "application/json"
        if self.headers.get("Content-Type", "").split(";")[0] != expected:
            return self.send_json({"error": f"expected {expected}"}, 415)
        db = None
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 <= length <= (MAX_UPLOAD if upload else 20000):
                return self.send_json({"error": "too large"}, 413)
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError("the upload was cut off")
            db = connect()
            if upload:
                day = day_of(query)
                with db:
                    message = add_file(db, query.get("item"), query.get("name", ""), data, day)
                return self.send_json({**state(db, day), "message": message})
            body = json.loads(data)
            with db:
                act(db, path.removeprefix("/api/"), body)
            self.send_json(state(db, day_of(body)))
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
