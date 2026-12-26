import base64
import contextlib
import datetime as dt
import http.client
import io
import json
import os
import sqlite3
import sys
import tempfile
import threading
import unittest
import zipfile
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
import anki  # noqa: E402
import backup  # noqa: E402
import server  # noqa: E402

DAY = "2026-01-10"
# The tables of the very first version, before folders.
FIRST_VERSION = """
CREATE TABLE journal(id INTEGER PRIMARY KEY, day TEXT, subject TEXT, minutes INTEGER, note TEXT);
CREATE TABLE cards(word TEXT PRIMARY KEY, box INTEGER, due TEXT, misses INTEGER);
CREATE TABLE done(key TEXT PRIMARY KEY, day TEXT);
CREATE TABLE tasks(id INTEGER PRIMARY KEY, text TEXT, day TEXT, done_day TEXT);
CREATE TABLE subjects(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE topics(id INTEGER PRIMARY KEY, subject_id INTEGER, name TEXT, done_day TEXT);
CREATE TABLE activity(day TEXT PRIMARY KEY);
INSERT INTO journal VALUES(1, '2025-12-01', 'Databases', 30, 'Joins');
INSERT INTO cards VALUES('hola', 3, '2026-01-20', 1);
INSERT INTO done VALUES('c:hello', '2025-12-01');
INSERT INTO tasks VALUES(1, 'Read', '2025-12-01', NULL);
INSERT INTO subjects VALUES(1, 'Databases');
INSERT INTO topics VALUES(1, 1, 'Joins', '2025-12-01');
INSERT INTO activity VALUES('2025-12-01');
"""


class DatabaseTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        patch = mock.patch.multiple(server, DB_PATH=self.folder / "study.db", BACKUPS=self.folder / "backups",
                                    CONTENT=self.folder)
        patch.start()
        self.addCleanup(patch.stop)

    def lessons(self, file, **lessons):
        (self.folder / f"{file}.json").write_text(json.dumps(lessons), encoding="utf-8")

    def open(self):
        db = server.connect()
        self.addCleanup(db.close)
        return db

    def act(self, action, on=DAY, **body):
        with self.db:
            server.act(self.db, action, {"today": on, **body})
        return server.state(self.db, on)


class ActionTest(DatabaseTest):
    def setUp(self):
        super().setUp()
        self.db = self.open()

    def refuses(self, action, **body):
        with self.assertRaises((ValueError, LookupError, TypeError, AttributeError)):
            self.act(action, **body)

    def word(self, table="cards"):
        return dict(self.db.execute(f"SELECT * FROM {table}").fetchone())

    def test_review_schedule(self):
        day = dt.date.fromisoformat(DAY)
        for box, days in enumerate(server.INTERVALS[1:], 1):
            self.act("cards/answer", day.isoformat(), word="hola", correct=True)
            day += dt.timedelta(days=days)
            self.assertEqual(self.word(), {"word": "hola", "box": box, "due": day.isoformat(), "misses": 0})
        self.act("cards/answer", day.isoformat(), word="hola", correct=False)
        self.assertEqual(self.word(), {"word": "hola", "box": 0, "due": day.isoformat(), "misses": 1})

    def test_extra_practice(self):
        for _ in range(60):
            self.act("cards/answer", word="hola", correct=True)
        self.assertEqual((self.word()["box"], self.word()["due"]), (1, "2026-01-11"))
        self.act("cards/answer", word="hola", correct=False)
        self.assertEqual((self.word()["box"], self.word()["misses"]), (0, 1))

    def test_typing_has_its_own_schedule(self):
        self.act("cards/answer", word="hola", correct=True)
        self.act("cards/answer", word="hola", correct=False, typed=True)
        self.assertEqual((self.word()["box"], self.word("typed")["box"]), (1, 0))

    def test_streak_days(self):
        self.assertEqual(self.act("tasks/add", text="Read")["days"], [])
        self.act("tasks/toggle", id=1)
        self.act("tasks/toggle", id=1)
        self.act("cards/answer", "2026-01-11", word="hola", correct=False)
        self.assertEqual(self.act("tasks/add", text="More")["days"], [DAY, "2026-01-11"])

    def test_folders(self):
        state = self.act("folders/add", name="Exams")
        folder = state["folders"][-1]["id"]
        state = self.act("subjects/add", name="Databases", folder_id=folder)
        self.assertIn({"item": "subject-1", "folder_id": folder}, state["places"])
        self.assertEqual(self.act("folders/rename", id=folder, name="January")["folders"][-1]["name"], "January")
        state = self.act("folders/delete", id=folder)
        self.assertEqual([s["name"] for s in state["subjects"]], ["Databases"])
        self.assertNotIn("subject-1", [p["item"] for p in state["places"]])
        self.refuses("items/move", item="subject-1", folder_id=99)
        self.refuses("items/move", item="subject-9", folder_id=1)

    def test_courses_come_only_from_your_own_files(self):
        state = self.act("subjects/add", name="Spanish")
        self.assertEqual((state["content"], state["folders"], state["places"]), ({}, [], []))
        self.refuses("own/add", item="python", cards=[{"front": "A", "back": "B"}])
        self.lessons("python", name="Python basics", chapters=[])
        self.lessons("notes", something="else")
        state = self.act("own/add", item="python", cards=[{"front": "A", "back": "B"}])
        self.assertEqual(state["content"], {"python": {"name": "Python basics", "chapters": []}})
        self.refuses("subjects/add", name="python basics")

    def test_rename_subject_keeps_its_journal(self):
        self.lessons("spanish", units=[])
        self.act("subjects/add", name="Databses")
        self.act("journal/add", subject="Databses", minutes=30, note="Joins")
        self.act("journal/add", subject="Spanish", minutes=10, note="Hola")
        state = self.act("subjects/rename", id=1, name="Databases")
        self.assertEqual(sorted(j["subject"] for j in state["journal"]), ["Databases", "Spanish"])
        self.act("subjects/rename", id=1, name="databases")  # only the capitals: still the same subject
        self.refuses("subjects/rename", id=1, name="spanish")
        self.refuses("subjects/add", name="Databases")

    def test_edit(self):
        self.act("subjects/add", name="Databases")
        self.act("topics/add", subject_id=1, name="Jons")
        self.act("tasks/add", text="Raed")
        self.act("journal/add", subject="Databases", minutes=30, note="Jons")
        self.act("topics/edit", id=1, name="Joins")
        self.act("tasks/edit", id=1, text="Read")
        state = self.act("journal/edit", id=1, day="2026-01-08", subject="Databases", minutes=45, note="Joins")
        self.assertEqual((state["topics"][0]["name"], state["tasks"][0]["text"]), ("Joins", "Read"))
        self.assertEqual(state["journal"][0],
                         {"id": 1, "day": "2026-01-08", "subject": "Databases", "minutes": 45, "note": "Joins"})
        self.refuses("journal/edit", id=1, day="yesterday", subject="Databases", minutes=45, note="Joins")
        self.refuses("topics/edit", id=9, name="Joins")

    def test_undo(self):
        self.act("subjects/add", name="Databases")
        for name in ("One", "Two", "Three"):
            self.act("topics/add", subject_id=1, name=name)
            self.act("tasks/add", text=name)
        before = self.act("topics/toggle", id=2)
        self.act("topics/delete", id=2)
        self.act("tasks/delete", id=2)
        self.act("topics/restore", **before["topics"][1])
        after = self.act("tasks/restore", **before["tasks"][1])
        self.assertEqual((after["topics"], after["tasks"]), (before["topics"], before["tasks"]))
        # The id was taken in the meantime: nothing is overwritten.
        self.assertEqual(len(self.act("tasks/restore", **before["tasks"][1])["tasks"]), 4)

    def test_exam(self):
        self.act("subjects/add", name="Databases")
        self.assertEqual(self.act("subjects/exam", id=1, exam="2026-01-18")["subjects"][0]["exam"], "2026-01-18")
        self.refuses("subjects/exam", id=1, exam="soon")
        self.assertIsNone(self.act("subjects/exam", id=1, exam="")["subjects"][0]["exam"])

    def test_own_cards(self):
        self.act("subjects/add", name="Databases")
        state = self.act("own/add", item="subject-1", cards=[{"front": "1NF?", "back": "Atomic"}, {"front": "A", "back": "B"}])
        self.assertEqual((state["decks"][0]["total"], state["decks"][0]["own"], len(state["own"])), (2, 1, 2))
        self.act("own/edit", id=1, front="1NF", back="Atomic values")
        self.assertEqual(server.next_card(self.db, "subject-1", DAY, 0)["back"], "Atomic values")
        self.act("decks/answer", id=1, correct=True)
        self.assertEqual(server.next_card(self.db, "subject-1", DAY, 0)["id"], 2)
        self.act("own/delete", id=1)
        self.assertEqual(self.act("own/delete", id=2)["decks"], [])
        self.refuses("own/add", item="subject-1", cards=[{"front": "", "back": "B"}])
        self.refuses("own/add", item="subject-1", cards=["text"])
        self.refuses("own/add", item="subject-9", cards=[{"front": "A", "back": "B"}])

    def test_delete_subject_deletes_everything_in_it(self):
        self.act("subjects/add", name="Databases")
        self.act("topics/add", subject_id=1, name="Joins")
        self.act("own/add", item="subject-1", cards=[{"front": "A", "back": "B"}])
        server.add_file(self.db, "subject-1", "notes.pdf", b"%PDF-1.4", DAY)
        state = self.act("subjects/delete", id=1)
        self.assertEqual([state[k] for k in ("subjects", "topics", "own", "decks", "files")], [[]] * 5)

    def test_wrong_input(self):
        self.refuses("tasks/add", text="")
        self.refuses("tasks/add", text="x" * 201)
        self.refuses("tasks/toggle", id=9)
        self.refuses("journal/add", subject="Spanish", minutes=-1, note="x")
        self.refuses("journal/add", subject="Spanish", minutes=1441, note="x")
        self.refuses("nothing/here")
        self.refuses("tasks/add", today="today", text="x")

    def test_files(self):
        self.lessons("spanish", units=[])
        for name, data in (("a.pdf", b"no"), ("a.docx", b"no"), ("a.exe", b"MZ"), ("a.apkg", b"no")):
            with self.subTest(name=name), self.assertRaises(ValueError):
                server.add_file(self.db, "spanish", name, data, DAY)


class AnkiTest(DatabaseTest):
    def deck(self, front):
        path = self.folder / "collection.anki2"
        path.unlink(missing_ok=True)
        db = sqlite3.connect(path)
        models = {"1": {"type": 0, "flds": [{"name": "Front", "ord": 0}, {"name": "Back", "ord": 1}],
                        "tmpls": [{"ord": 0, "qfmt": "{{Front}}", "afmt": "{{FrontSide}}<hr id=answer>{{Back}}"}]},
                  "2": {"type": 1, "flds": [{"name": "Text", "ord": 0}],
                        "tmpls": [{"ord": 0, "qfmt": "{{cloze:Text}}", "afmt": "{{cloze:Text}}"}]}}
        db.executescript("CREATE TABLE col(models TEXT); CREATE TABLE notes(id, guid, mid, flds); CREATE TABLE cards(id, nid, ord, due);")
        db.execute("INSERT INTO col VALUES(?)", (json.dumps(models),))
        db.executemany("INSERT INTO notes VALUES(?,?,?,?)", [
            (1, "a", 1, f"{front}\x1fAtomic<br>&lt;values&gt;"), (2, "b", 2, "{{c1::SELECT::word}} and {{c2::FROM}}"),
            (3, "c", 1, '<img src="x.png">\x1fpicture')])
        db.executemany("INSERT INTO cards VALUES(?,?,?,?)", [(1, 1, 0, 1), (2, 2, 0, 2), (3, 2, 1, 3), (4, 3, 0, 4)])
        db.commit()
        db.close()
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, "w") as archive:
            archive.write(path, "collection.anki2")
        return packed.getvalue()

    def test_read(self):
        cards, skipped = anki.read_deck(self.deck("<b>1NF</b>?"))
        self.assertEqual(cards, [("a:0", "1NF?", "Atomic\n<values>"), ("b:0", "[word] and FROM", "SELECT and FROM"),
                                 ("b:1", "SELECT and [...]", "SELECT and FROM")])
        self.assertEqual(skipped, 1)

    def test_import_again_keeps_progress(self):
        self.lessons("spanish", units=[])
        self.db = self.open()
        with self.db:
            server.add_file(self.db, "spanish", "Deck.apkg", self.deck("Old"), DAY)
        self.act("decks/answer", id=1, correct=True)
        with self.db:
            message = server.add_file(self.db, "spanish", "Deck.apkg", self.deck("New"), DAY)
        self.assertIn("0 new cards, 3 already there", message)
        row = self.db.execute("SELECT front, box FROM deck_cards WHERE id=1").fetchone()
        self.assertEqual(tuple(row), ("New", 1))
        with self.assertRaises(ValueError):  # an imported card cannot be edited
            self.act("own/edit", id=1, front="x", back="y")


class UpgradeTest(DatabaseTest):
    def test_first_version(self):
        old = sqlite3.connect(server.DB_PATH)
        old.executescript(FIRST_VERSION)
        tables = ("journal", "cards", "done", "tasks", "topics", "activity")
        before = {t: old.execute(f"SELECT * FROM {t}").fetchall() for t in tables}
        old.close()
        for _ in range(2):  # opening it again must not upgrade again
            db = self.open()
            for table in tables:
                self.assertEqual([tuple(r) for r in db.execute(f"SELECT * FROM {table}")], before[table], table)
            state = server.state(db, DAY)
            self.assertEqual(state["subjects"], [{"id": 1, "name": "Databases", "exam": None}])
            self.assertEqual([f["name"] for f in state["folders"]], [])

    def test_version_with_imports(self):
        old = sqlite3.connect(server.DB_PATH)
        old.executescript(FIRST_VERSION + """
            CREATE TABLE folders(id INTEGER PRIMARY KEY, name TEXT);
            CREATE TABLE places(item TEXT PRIMARY KEY, folder_id INTEGER);
            CREATE TABLE decks(id INTEGER PRIMARY KEY, item TEXT, name TEXT);
            CREATE TABLE deck_cards(id INTEGER PRIMARY KEY, deck_id INTEGER, item TEXT, source TEXT, front TEXT, back TEXT,
              box INTEGER DEFAULT 0, due TEXT, misses INTEGER DEFAULT 0, UNIQUE(item, source));
            INSERT INTO decks VALUES(1, 'subject-1', 'My cards');
            INSERT INTO deck_cards VALUES(1, 1, 'subject-1', 'x:0', 'Q', 'A', 2, '2026-01-12', 1);
            PRAGMA user_version = 1;""")
        old.close()
        self.db = self.open()
        state = self.act("own/add", item="subject-1", cards=[{"front": "A", "back": "B"}])
        self.assertEqual([(d["name"], d["own"], d["total"]) for d in state["decks"]], [("My cards", 0, 1), ("My cards", 1, 1)])
        self.assertEqual(state["folders"], [])  # deleted starter folders stay deleted


class BackupTest(DatabaseTest):
    def test_daily(self):
        self.open()
        start = dt.date(2026, 1, 1)
        for n in range(20):
            os.utime(server.DB_PATH, (2e9 + n, 2e9 + n))  # changed since the last backup
            self.assertTrue(backup.daily(server.DB_PATH, server.BACKUPS, (start + dt.timedelta(days=n)).isoformat()))
            os.utime(server.BACKUPS / f"study-{start + dt.timedelta(days=n)}.db", (2e9 + n, 2e9 + n))
        names = [f.name for f in backup.daily_backups(server.BACKUPS)]
        self.assertEqual((len(names), names[-1]), (backup.KEEP, "study-2026-01-20.db"))
        self.assertFalse(backup.daily(server.DB_PATH, server.BACKUPS, "2026-02-01"), "nothing changed")

    def test_restore(self):
        self.db = self.open()
        self.act("tasks/add", text="Before")
        backup.save(server.DB_PATH, server.BACKUPS / "study-2026-01-10.db")
        self.act("tasks/add", text="After")
        with contextlib.redirect_stdout(io.StringIO()):
            server.restore_command("study-2026-01-10.db")
        self.assertEqual([r["text"] for r in self.db.execute("SELECT text FROM tasks")], ["Before"])
        saved = sqlite3.connect(next(server.BACKUPS.glob("before-restore-*.db")))
        self.assertEqual(saved.execute("SELECT COUNT(*) FROM tasks").fetchone()[0], 2)
        saved.close()

    def test_restore_refuses_other_files(self):
        self.db = self.open()
        self.act("tasks/add", text="Keep")
        (self.folder / "text.db").write_text("not a database, but long enough to look at" * 50)
        sqlite3.connect(self.folder / "empty.db").close()
        for name in ("text.db", "empty.db", "missing.db"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                server.restore_command(str(self.folder / name))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM tasks").fetchone()[0], 1)


class LoginLimitTest(unittest.TestCase):
    def test_wait_grows(self):
        now = [1000.0]
        limit = server.LoginLimit(lambda: now[0])
        for _ in range(4):
            limit.wrong("a")
        self.assertEqual(limit.wait("a"), 0)
        waits = []
        for _ in range(12):
            limit.wrong("a")
            waits.append(limit.wait("a"))
        self.assertEqual((waits[:3], waits[-1]), ([2, 4, 8], 300))
        self.assertEqual(limit.wait("b"), 0)
        now[0] += 301
        self.assertEqual(limit.wait("a"), 0)
        limit.right("a")
        limit.wrong("a")
        self.assertEqual(limit.wait("a"), 0)


class WebTest(DatabaseTest):
    def setUp(self):
        super().setUp()
        for patch in (mock.patch.multiple(server, PASSWORD="secret", LOGIN=server.LoginLimit()),
                      mock.patch.object(server.Handler, "log_message")):
            patch.start()
            self.addCleanup(patch.stop)
        web = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        self.addCleanup(web.server_close)
        self.addCleanup(web.shutdown)
        self.port = web.server_port

    def ask(self, method, path, body=None, password="secret", kind="application/json"):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Content-Type": kind}
        if password:
            headers["Authorization"] = "Basic " + base64.b64encode(f"me:{password}".encode()).decode()
        connection.request(method, path, body, headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response, data

    def test_password(self):
        for path in ("/", "/app.js", "/api/state?today=" + DAY, "/api/backup", "/files/1"):
            with self.subTest(path=path):
                self.assertEqual(self.ask("GET", path, password=None)[0].status, 401)
        self.assertEqual(self.ask("POST", "/api/tasks/add", "{}", password=None)[0].status, 401)
        self.assertEqual(self.ask("GET", "/")[0].status, 200)

    def test_too_many_wrong_passwords(self):
        statuses = [self.ask("GET", "/", password="wrong")[0].status for _ in range(6)]
        self.assertEqual(statuses, [401] * 5 + [429])
        self.assertEqual(self.ask("GET", "/")[0].status, 429)

    def test_every_static_file_exists(self):
        for path in server.STATIC:
            self.assertEqual(self.ask("GET", path)[0].status, 200, path)
        for path in server.PUBLIC:
            self.assertEqual(self.ask("GET", path, password=None)[0].status, 200, path)
        self.assertEqual(self.ask("GET", "/server.py")[0].status, 404)

    def test_change_and_errors(self):
        response, data = self.ask("POST", "/api/tasks/add", json.dumps({"today": DAY, "text": "Read"}))
        self.assertEqual((response.status, json.loads(data)["tasks"][0]["text"]), (200, "Read"))
        for body in ("nope", "[]", "{}", json.dumps({"today": DAY})):
            with self.subTest(body=body):
                self.assertEqual(self.ask("POST", "/api/tasks/add", body)[0].status, 400)
        self.assertEqual(self.ask("POST", "/api/tasks/add", "{}", kind="text/plain")[0].status, 415)
        self.assertEqual(self.ask("GET", "/api/state")[0].status, 400)

    def test_files_and_backup(self):
        self.lessons("spanish", units=[])
        pdf = b"%PDF-1.4 test"
        path = f"/api/files/add?item=spanish&name=R%C3%A9sum%C3%A9%0D%0AX.pdf&today={DAY}"
        self.assertEqual(self.ask("POST", path, pdf, kind="application/octet-stream")[0].status, 200)
        response, data = self.ask("GET", "/files/1")
        self.assertEqual((data, response.getheader("Content-Type")), (pdf, "application/pdf"))
        self.assertEqual(response.getheader("Content-Disposition"), "inline; filename*=UTF-8''R%C3%A9sum%C3%A9X.pdf")
        copy = self.folder / "download.db"
        copy.write_bytes(self.ask("GET", "/api/backup")[1])
        db = sqlite3.connect(copy)
        self.assertEqual(db.execute("SELECT data FROM files").fetchone()[0], pdf)
        db.close()


if __name__ == "__main__":
    unittest.main()
