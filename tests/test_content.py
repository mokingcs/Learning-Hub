import json
import unittest
from pathlib import Path

CONTENT = Path(__file__).parent.parent / "content"


def load(name):
    return json.loads((CONTENT / name).read_text(encoding="utf-8"))


class ContentTest(unittest.TestCase):
    def assert_unique(self, values):
        self.assertEqual(sorted({v for v in values if values.count(v) > 1}), [], "these are in there twice")

    @unittest.skipUnless((CONTENT / "spanish.json").exists(), "no Spanish here")
    def test_spanish(self):
        units = load("spanish.json")["units"]
        self.assert_unique([u["id"] for u in units])
        self.assert_unique([w["es"].lower() for u in units for w in u["words"]])
        self.assert_unique([w["en"].lower() for u in units for w in u["words"]])
        for unit in units:
            with self.subTest(unit=unit["id"]):
                self.assertTrue(unit["title"])
                self.assertGreaterEqual(len(unit["words"]), 4, "a question needs 4 options")
                for word in unit["words"]:
                    self.assertTrue(word["es"].strip() and word["en"].strip())

    def test_chapters(self):
        for path in CONTENT.glob("*.json"):
            chapters = load(path.name).get("chapters", [])
            self.assert_unique([c["id"] for c in chapters])
            for chapter in chapters:
                with self.subTest(course=path.stem, chapter=chapter["id"]):
                    for key in ("title", "explain", "task", "code", "hint"):
                        self.assertTrue(chapter[key].strip(), key)


if __name__ == "__main__":
    unittest.main()
