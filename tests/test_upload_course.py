import base64
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
import server
import upload_course

COURSE = {"name": "Networking", "folder": "coding", "topics": ["IP", "DNS"],
          "cards": [{"front": "What is DNS?", "back": "Names"}]}
PDF = {"notes.pdf": base64.b64encode(b"%PDF-1.4").decode()}


class UploadCourseTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name)
        for name, value in (("DB_PATH", path / "study.db"), ("BACKUPS", path / "backups"), ("CONTENT", path)):
            patch = mock.patch.object(server, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def state(self):
        db = server.connect()
        try:
            return server.state(db, "2026-01-01")
        finally:
            db.close()

    def test_uploading_again_updates_and_keeps_progress(self):
        upload_course.save_course(COURSE, PDF)
        db = server.connect()
        with db:
            db.execute("UPDATE deck_cards SET box=3")
            db.execute("UPDATE topics SET done_day='2026-01-01' WHERE name='IP'")
        db.close()
        upload_course.save_course({**COURSE, "topics": ["IP", "DNS", "TCP"],
                                   "cards": [{"front": "What is DNS?", "back": "Names to addresses"}]}, PDF)
        state = self.state()
        self.assertEqual([(t["name"], t["done_day"]) for t in state["topics"]],
                         [("IP", "2026-01-01"), ("DNS", None), ("TCP", None)])
        self.assertEqual([(d["total"], d["learned"]) for d in state["decks"]], [(1, 1)])
        self.assertEqual((len(state["subjects"]), len(state["files"]), len(state["folders"])), (1, 1, 1))

    def test_a_mistake_saves_nothing(self):
        with self.assertRaises(ValueError):
            upload_course.save_course({**COURSE, "cards": [{"front": "No answer"}]}, {})
        self.assertEqual(self.state()["subjects"], [])


if __name__ == "__main__":
    unittest.main()
