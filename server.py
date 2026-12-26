"""Study Desk: a small self-hosted learning tracker. Standard library only."""
import base64
import datetime as dt
import hmac
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import anki
import backup

ROOT = Path(__file__).parent
CONTENT = ROOT / "content"
DB_PATH = Path(os.environ.get("STUDY_DB", ROOT / "data" / "study.db"))
BACKUPS = Path(os.environ.get("STUDY_BACKUPS", DB_PATH.parent / "backups"))
PASSWORD = os.environ.get("STUDY_PASSWORD", "")
# Days until a flashcard comes back, by how often in a row you got it right.
INTERVALS = [0, 1, 3, 7, 14, 30]
# Set when a proxy such as Caddy is in front, so its X-Forwarded-For can be trusted.
BEHIND_PROXY = bool(os.environ.get("STUDY_PROXY"))
MAX_JSON = 200_000
MAX_UPLOAD = 100 * 1024 * 1024
# Only PDFs open in the browser. Word files are downloaded.
FILE_TYPES = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "doc": "application/msword",
}
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/ui.js": ("ui.js", "text/javascript; charset=utf-8"),
    "/words.js": ("words.js", "text/javascript; charset=utf-8"),
    "/timer.js": ("timer.js", "text/javascript; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/sw.js": ("sw.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/ui-kit": ("ui-kit.html", "text/html; charset=utf-8"),
    "/ui-kit.js": ("ui-kit.js", "text/javascript; charset=utf-8"),
}
# Phones fetch these without the password when you install the site. They hold nothing private.
PUBLIC = {
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/icon-180.png": ("icon-180.png", "image/png"),
    "/icon-192.png": ("icon-192.png", "image/png"),
    "/icon-512.png": ("icon-512.png", "image/png"),
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY, day TEXT, subject TEXT, minutes INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS cards(word TEXT PRIMARY KEY, box INTEGER, due TEXT, misses INTEGER);
-- Typing the Spanish has its own schedule: recognising a word is not the same as writing it.
CREATE TABLE IF NOT EXISTS typed(word TEXT PRIMARY KEY, box INTEGER, due TEXT, misses INTEGER);
CREATE TABLE IF NOT EXISTS done(key TEXT PRIMARY KEY, day TEXT);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, text TEXT, day TEXT, done_day TEXT);
CREATE TABLE IF NOT EXISTS subjects(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE IF NOT EXISTS topics(id INTEGER PRIMARY KEY, subject_id INTEGER, name TEXT, done_day TEXT);
CREATE TABLE IF NOT EXISTS activity(day TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS folders(id INTEGER PRIMARY KEY, name TEXT);
-- Which folder an item is in. Items are "subject-<id>" or the name of a lesson file.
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
    if db.execute("PRAGMA user_version").fetchone()[0] < len(UPGRADES):
        upgrade(db)
    return db


def no_starter_folders(db):
    """This step used to add folders for built-in courses. It stays, because databases count their steps."""


def add_exams_and_own_cards(db):
    db.execute("ALTER TABLE subjects ADD COLUMN exam TEXT")
    db.execute("ALTER TABLE decks ADD COLUMN own INTEGER DEFAULT 0")


# Each step runs once per database, in this order. Only ever add to the end.
UPGRADES = [no_starter_folders, add_exams_and_own_cards]


def upgrade(db):
    with db:
        db.execute("BEGIN IMMEDIATE")
        for step in UPGRADES[db.execute("PRAGMA user_version").fetchone()[0]:]:
            step(db)
        db.execute(f"PRAGMA user_version = {len(UPGRADES)}")


def place(db, item, folder_id):
    """Put an item in a folder, or at the top level when folder_id is empty."""
    db.execute("DELETE FROM places WHERE item=?", (item,))
    if folder_id in (None, ""):
        return
    if not db.execute("SELECT 1 FROM folders WHERE id=?", (int(folder_id),)).fetchone():
        raise ValueError("that folder does not exist")
    db.execute("INSERT INTO places VALUES(?,?)", (item, int(folder_id)))


def check_item(db, item):
    known = set(content()) | {f"subject-{r['id']}" for r in db.execute("SELECT id FROM subjects")}
    if item not in known:
        raise ValueError("that subject does not exist")
    return item


def grade(old, correct, today):
    """The next (box, due, misses) after an answer. `old` is None for a new card."""
    box, due, misses = (old["box"], old["due"], old["misses"]) if old else (0, None, 0)
    # Extra practice does not push a card weeks away: only a new or due card moves up.
    if correct and due and due > today.isoformat():
        return box, due, misses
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
    row = db.execute("SELECT id FROM decks WHERE item=? AND name=? AND own=0", (item, name)).fetchone()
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


def add_own_cards(db, item, cards):
    """Cards you typed yourself, all in one deck per subject."""
    check_item(db, item)
    if not isinstance(cards, list) or not 1 <= len(cards) <= 500:
        raise ValueError("add 1 to 500 cards at a time")
    row = db.execute("SELECT id FROM decks WHERE item=? AND own=1", (item,)).fetchone()
    deck = row["id"] if row else db.execute("INSERT INTO decks(item, name, own) VALUES(?,?,1)", (item, "My cards")).lastrowid
    for card in cards:
        db.execute("INSERT INTO deck_cards(deck_id, item, source, front, back) VALUES(?,?,?,?,?)",
                   (deck, item, f"own:{uuid.uuid4()}", text(card, "front", 2000), text(card, "back", 2000)))


def own_card(db, body):
    """Only cards you typed can change, because importing a deck again would undo it."""
    row = db.execute("SELECT c.id FROM deck_cards c JOIN decks d ON d.id = c.deck_id WHERE d.own=1 AND c.id=?",
                     (int(body["id"]),)).fetchone()
    if not row:
        raise ValueError("that card does not exist anymore")
    return row["id"]


def next_card(db, item, day, last):
    """Due cards first, then new ones in the deck's order. The last card only returns when it is the only one."""
    row = db.execute("""SELECT id, front, back, due IS NULL AS new FROM deck_cards
                        WHERE item=? AND (due IS NULL OR due<=?)
                        ORDER BY id=?, due IS NULL, due, CASE WHEN due IS NULL THEN id ELSE RANDOM() END LIMIT 1""",
                     (item, day, last)).fetchone()
    return dict(row) if row else None


def content():
    """Your own lesson files, by file name. Re-read on every request, so editing the JSON needs no restart."""
    result = {}
    for path in sorted(CONTENT.glob("*.json")):
        lessons = json.loads(path.read_text(encoding="utf-8"))
        # Word practice only knows Spanish: its accents, its voice and one shared schedule.
        if "chapters" in lessons or (path.stem == "spanish" and "units" in lessons):
            result[path.stem] = {"name": path.stem.capitalize(), **lessons}
    return result


def state(db, day):
    def rows(sql):
        return [dict(r) for r in db.execute(sql)]

    decks = db.execute("""SELECT d.id, d.item, d.name, d.own, COUNT(c.id) AS total, COALESCE(SUM(c.box > 0), 0) AS learned,
                          COALESCE(SUM(c.due <= ?), 0) AS due, COALESCE(SUM(c.due IS NULL), 0) AS new
                          FROM decks d JOIN deck_cards c ON c.deck_id = d.id GROUP BY d.id ORDER BY d.id""", (day,))
    return {
        "content": content(),
        "journal": rows("SELECT * FROM journal ORDER BY day DESC, id DESC"),
        "cards": rows("SELECT * FROM cards"),
        "typed": rows("SELECT * FROM typed"),
        "done": rows("SELECT * FROM done"),
        "tasks": rows("SELECT * FROM tasks ORDER BY id"),
        "subjects": rows("SELECT * FROM subjects ORDER BY id"),
        "topics": rows("SELECT * FROM topics ORDER BY id"),
        "folders": rows("SELECT * FROM folders ORDER BY id"),
        "places": rows("SELECT * FROM places"),
        "files": rows("SELECT id, item, name, kind, size, day FROM files ORDER BY id"),
        "own": rows("""SELECT c.id, c.item, c.front, c.back FROM deck_cards c JOIN decks d ON d.id = c.deck_id
                       WHERE d.own=1 ORDER BY c.id"""),
        "decks": [dict(r) for r in decks],
        "days": [r["day"] for r in db.execute("SELECT day FROM activity ORDER BY day")],
    }


def text(body, key, limit):
    value = str(body.get(key, "")).strip()
    if not value or len(value) > limit:
        raise ValueError(f"{key} must be 1 to {limit} characters")
    return value


def journal_entry(body):
    minutes = int(body.get("minutes", 0))
    if not 0 <= minutes <= 1440:
        raise ValueError("minutes must be between 0 and 1440")
    return text(body, "subject", 60), minutes, text(body, "note", 4000)


def subject_name(db, body, own_id=None):
    """The journal finds a subject by its name, so two subjects cannot share one."""
    name = text(body, "name", 60)
    taken = {c["name"].lower() for c in content().values()} | {
        r["name"].lower() for r in db.execute("SELECT id, name FROM subjects") if r["id"] != own_id}
    if name.lower() in taken:
        raise ValueError("there is already a subject with that name")
    return name


def existing(db, table, body):
    row = db.execute(f"SELECT * FROM {table} WHERE id=?", (int(body["id"]),)).fetchone()
    if not row:
        raise ValueError("that does not exist anymore")
    return row


def restore_row(db, table, column, body, extra):
    """Undo of a delete. The old id keeps the old place in the list, unless something else has it now."""
    number, done_day = int(body["id"]), body.get("done_day") or None
    if done_day:
        done_day = dt.date.fromisoformat(done_day).isoformat()
    if db.execute(f"SELECT 1 FROM {table} WHERE id=?", (number,)).fetchone():
        number = None
    names = ["id", column, "done_day", *extra]
    db.execute(f"INSERT INTO {table}({','.join(names)}) VALUES({','.join('?' * len(names))})",
               (number, text(body, column, 200), done_day, *extra.values()))


def act(db, action, body):
    """Apply one change. `today` is the browser's date, so time zones behave."""
    today = dt.date.fromisoformat(body["today"])
    day = today.isoformat()
    studied = False

    if action == "journal/add":
        db.execute("INSERT INTO journal(day, subject, minutes, note) VALUES(?,?,?,?)", (day, *journal_entry(body)))
        studied = True
    elif action == "journal/edit":
        entry = existing(db, "journal", body)["id"]
        db.execute("UPDATE journal SET day=?, subject=?, minutes=?, note=? WHERE id=?",
                   (dt.date.fromisoformat(body["day"]).isoformat(), *journal_entry(body), entry))
    elif action == "journal/delete":
        db.execute("DELETE FROM journal WHERE id=?", (int(body["id"]),))
    elif action == "cards/answer":
        table = "typed" if body.get("typed") else "cards"
        word = text(body, "word", 100)
        old = db.execute(f"SELECT box, due, misses FROM {table} WHERE word=?", (word,)).fetchone()
        db.execute(f"INSERT OR REPLACE INTO {table} VALUES(?,?,?,?)", (word, *grade(old, body.get("correct"), today)))
        studied = True
    elif action == "decks/answer":
        old = existing(db, "deck_cards", body)
        db.execute("UPDATE deck_cards SET box=?, due=?, misses=? WHERE id=?",
                   (*grade(old, body.get("correct"), today), old["id"]))
        studied = True
    elif action == "own/add":
        add_own_cards(db, text(body, "item", 40), body.get("cards"))
    elif action == "own/edit":
        db.execute("UPDATE deck_cards SET front=?, back=? WHERE id=?",
                   (text(body, "front", 2000), text(body, "back", 2000), own_card(db, body)))
    elif action == "own/delete":
        db.execute("DELETE FROM deck_cards WHERE id=?", (own_card(db, body),))
        db.execute("DELETE FROM decks WHERE own=1 AND NOT EXISTS (SELECT 1 FROM deck_cards WHERE deck_id=decks.id)")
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
        studied = existing(db, table, body)["done_day"] is None
        db.execute(f"UPDATE {table} SET done_day=? WHERE id=?",
                   (day if studied else None, int(body["id"])))
    elif action == "tasks/delete":
        db.execute("DELETE FROM tasks WHERE id=?", (int(body["id"]),))
    elif action == "tasks/restore":
        restore_row(db, "tasks", "text", body, {"day": dt.date.fromisoformat(body["day"]).isoformat()})
    elif action == "tasks/edit":
        db.execute("UPDATE tasks SET text=? WHERE id=?", (text(body, "text", 200), existing(db, "tasks", body)["id"]))
    elif action == "subjects/rename":
        old = existing(db, "subjects", body)
        name = subject_name(db, body, old["id"])
        # Older databases can have two subjects with the same name. Then nobody knows whose entries these are.
        if db.execute("SELECT COUNT(*) FROM subjects WHERE name=?", (old["name"],)).fetchone()[0] == 1:
            db.execute("UPDATE journal SET subject=? WHERE subject=?", (name, old["name"]))
        db.execute("UPDATE subjects SET name=? WHERE id=?", (name, old["id"]))
    elif action == "subjects/exam":
        exam = body.get("exam") or None
        db.execute("UPDATE subjects SET exam=? WHERE id=?",
                   (exam and dt.date.fromisoformat(exam).isoformat(), existing(db, "subjects", body)["id"]))
    elif action == "subjects/add":
        new = db.execute("INSERT INTO subjects(name) VALUES(?)", (subject_name(db, body),)).lastrowid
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
    elif action == "folders/rename":
        db.execute("UPDATE folders SET name=? WHERE id=?", (text(body, "name", 60), existing(db, "folders", body)["id"]))
    elif action == "folders/delete":
        # The subjects inside are kept and move to the top level.
        db.execute("DELETE FROM places WHERE folder_id=?", (int(body["id"]),))
        db.execute("DELETE FROM folders WHERE id=?", (int(body["id"]),))
    elif action == "items/move":
        place(db, check_item(db, text(body, "item", 40)), body.get("folder_id"))
    elif action == "topics/add":
        db.execute("INSERT INTO topics(subject_id, name) VALUES(?,?)",
                   (int(body["subject_id"]), text(body, "name", 200)))
    elif action == "topics/edit":
        db.execute("UPDATE topics SET name=? WHERE id=?", (text(body, "name", 200), existing(db, "topics", body)["id"]))
    elif action == "topics/restore":
        subject = existing(db, "subjects", {"id": body["subject_id"]})["id"]
        restore_row(db, "topics", "name", body, {"subject_id": subject})
    elif action == "topics/delete":
        db.execute("DELETE FROM topics WHERE id=?", (int(body["id"]),))
    else:
        raise LookupError(action)

    if studied:
        db.execute("INSERT OR IGNORE INTO activity VALUES(?)", (day,))


def day_of(values):
    return dt.date.fromisoformat(values["today"]).isoformat()


class LoginLimit:
    """After 5 wrong passwords from one address, each next try has to wait longer, up to 5 minutes."""

    def __init__(self, clock=time.monotonic):
        self.clock, self.lock, self.tries = clock, threading.Lock(), {}

    def wait(self, address):
        with self.lock:
            return max(0, self.tries.get(address, (0, 0))[1] - self.clock())

    def wrong(self, address):
        with self.lock:
            now = self.clock()
            # Forget addresses that have been quiet for an hour.
            self.tries = {a: t for a, t in self.tries.items() if t[1] > now - 3600}
            count = self.tries.get(address, (0, 0))[0] + 1
            self.tries[address] = (count, now + (min(300, 2 ** min(count - 4, 9)) if count >= 5 else 0))

    def right(self, address):
        with self.lock:
            self.tries.pop(address, None)


LOGIN = LoginLimit()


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
        address = self.client_address[0]
        if BEHIND_PROXY:
            address = self.headers.get("X-Forwarded-For", address).split(",")[-1].strip()
        wait = LOGIN.wait(address)
        if wait:
            self.send(429, b"Too many wrong passwords. Try again in a few minutes.", "text/plain; charset=utf-8",
                      [("Retry-After", str(int(wait) + 1))])
            return False
        header = self.headers.get("Authorization", "")
        try:
            kind, token = header.split(" ", 1)
            given = base64.b64decode(token).decode().split(":", 1)[1]
            if kind == "Basic" and hmac.compare_digest(given.encode(), PASSWORD.encode()):
                LOGIN.right(address)
                return True
        except (ValueError, IndexError):
            pass
        if header:  # a first visit has no password yet, and that is not a wrong one
            LOGIN.wrong(address)
        self.send(401, b"Password required", "text/plain; charset=utf-8",
                  [("WWW-Authenticate", 'Basic realm="Study Desk", charset="UTF-8"')])
        return False

    def do_GET(self):
        path, query = self.address()
        if path not in PUBLIC and not self.allowed():
            return
        if path in STATIC or path in PUBLIC:
            name, kind = STATIC.get(path) or PUBLIC[path]
            return self.send(200, (ROOT / "static" / name).read_bytes(), kind)
        db = connect()
        try:
            if path == "/api/state":
                self.send_json(state(db, day_of(query)))
            elif path == "/api/next-card":
                self.send_json({"card": next_card(db, query.get("item"), day_of(query), int(query.get("last") or 0))})
            elif path == "/api/backup":
                self.send_backup()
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

    def send_backup(self):
        with tempfile.TemporaryDirectory() as folder:
            copy = Path(folder) / "study.db"
            backup.save(DB_PATH, copy)
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.sqlite3")
            self.send_header("Content-Length", str(copy.stat().st_size))
            self.send_header("Content-Disposition", f'attachment; filename="study-backup-{dt.date.today()}.db"')
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with open(copy, "rb") as file:
                shutil.copyfileobj(file, self.wfile)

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
            if not 0 <= length <= (MAX_UPLOAD if upload else MAX_JSON):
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


def restore_command(source):
    """python3 server.py restore FILE. FILE can also be the name of a daily backup, or - to read it from the input."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(source)
        if source == "-":
            path = Path(folder) / "upload.db"
            with open(path, "wb") as file:
                shutil.copyfileobj(sys.stdin.buffer, file)
        elif not path.exists():
            path = BACKUPS / source
        if not path.is_file():
            raise ValueError(f"there is no backup called {source}")
        saved = backup.restore(DB_PATH, BACKUPS, path)
    if saved:
        print(f"Your data from before this restore is in {saved}")
    print("Restored. Reload the page.")


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "restore":
        try:
            return restore_command(sys.argv[2])
        except (ValueError, OSError, sqlite3.Error) as error:
            sys.exit(f"Error: {error}. Nothing was restored.")
    if len(sys.argv) > 1:
        sys.exit("Usage: python3 server.py            start the site\n"
                 "       python3 server.py restore FILE")
    host = os.environ.get("STUDY_HOST", "127.0.0.1")
    port = int(os.environ.get("STUDY_PORT", "8000"))
    if host != "127.0.0.1" and not PASSWORD:
        print("Warning: no STUDY_PASSWORD set. Anyone who can reach this server can edit your data.")
    print(f"Study Desk on http://{host}:{port}", flush=True)
    backup.start_daily(DB_PATH, BACKUPS)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
