"""Put a course on your Study Desk server over SSH: python3 upload_course.py content/courses/NAME.json USER@SERVER

A course becomes a subject with topics, flashcards and files:

    {"name": "Networking", "folder": "Coding",
     "topics": ["What an IP address is", "How DNS works"],
     "cards": [{"front": "What does DNS do?", "back": "Turns names into IP addresses"}],
     "files": ["networking.pdf"]}

Only the name is required. Files are PDF or Word, with paths relative to the JSON file.
Uploading again updates the course and keeps your progress. It never deletes: a topic or a card
front that you reworded is added as a new one, so remove the old one on the site.
"""
import base64
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

CONTAINER = "learning-hub-study-desk-1"


def save_course(course, files):
    """Runs inside the container, next to server.py. All or nothing."""
    import backup
    import server

    day = dt.date.today().isoformat()
    server.connect().close()
    saved = server.BACKUPS / f"before-course-{dt.datetime.now():%Y%m%d-%H%M%S}.db"
    backup.save(server.DB_PATH, saved)
    db = server.connect()
    try:
        with db:
            name = server.text(course, "name", 60)
            old = [r["id"] for r in db.execute("SELECT id, name FROM subjects") if r["name"].lower() == name.lower()]
            subject = old[0] if old else db.execute(
                "INSERT INTO subjects(name) VALUES(?)", (server.subject_name(db, course),)).lastrowid
            item = f"subject-{subject}"

            if course.get("folder"):
                folder = server.text(course, "folder", 60)
                row = db.execute("SELECT id FROM folders WHERE lower(name)=lower(?)", (folder,)).fetchone()
                server.place(db, item, row["id"] if row else db.execute(
                    "INSERT INTO folders(name) VALUES(?)", (folder,)).lastrowid)

            for topic in course.get("topics", []):
                topic = server.text({"topic": topic}, "topic", 200)
                if not db.execute("SELECT 1 FROM topics WHERE subject_id=? AND name=?", (subject, topic)).fetchone():
                    db.execute("INSERT INTO topics(subject_id, name) VALUES(?,?)", (subject, topic))

            if course.get("cards"):
                row = db.execute("SELECT id FROM decks WHERE item=? AND name=? AND own=0", (item, name)).fetchone()
                deck = row["id"] if row else db.execute(
                    "INSERT INTO decks(item, name) VALUES(?,?)", (item, name)).lastrowid
                for card in course["cards"]:
                    front, back = server.text(card, "front", 2000), server.text(card, "back", 2000)
                    db.execute("""INSERT INTO deck_cards(deck_id, item, source, front, back) VALUES(?,?,?,?,?)
                                  ON CONFLICT(item, source) DO UPDATE SET back=excluded.back""",
                               (deck, item, f"course:{front}", front, back))

            for file, data in files.items():
                db.execute("DELETE FROM files WHERE item=? AND name=?", (item, file))
                server.add_file(db, item, file, base64.b64decode(data), day)
            counts = [db.execute(f"SELECT COUNT(*) FROM {table} WHERE {column}=?", (value,)).fetchone()[0]
                      for table, column, value in
                      (("topics", "subject_id", subject), ("deck_cards", "item", item), ("files", "item", item))]
    finally:
        db.close()
    return (f"{'Updated' if old else 'Added'} {name}: now {counts[0]} topics, {counts[1]} cards, {counts[2]} files. "
            f"Backup from before this: {saved}")


def upload(path, host, container=CONTAINER):
    path = Path(path)
    course = json.loads(path.read_text(encoding="utf-8"))
    files = {Path(f).name: base64.b64encode((path.parent / f).read_bytes()).decode() for f in course.get("files", [])}
    code = Path(__file__).read_text(encoding="utf-8") + "\nprint(save_course(course, files))\n"
    # The container does not have this script, so its code goes along with the course.
    run = "import json,sys; d=json.load(sys.stdin); d['__name__']='course'; exec(d['code'], d)"
    return subprocess.run(["ssh", host, f'docker exec -i {container} python -c "{run}"'],
                          input=json.dumps({"code": code, "course": course, "files": files}).encode()).returncode


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: python3 upload_course.py content/courses/NAME.json USER@SERVER")
    sys.exit(upload(sys.argv[1], sys.argv[2]))
