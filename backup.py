"""Backups of the database, made with SQLite's own backup so a write in progress cannot break them."""
import datetime as dt
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

KEEP = 14
DAILY = re.compile(r"study-\d{4}-\d{2}-\d{2}\.db")


def copy(source, target):
    """Copy one database into another, replacing what is in the target."""
    source_db, target_db = sqlite3.connect(source), sqlite3.connect(target, timeout=30)
    try:
        source_db.backup(target_db)
    finally:
        source_db.close()
        target_db.close()


def save(database, target):
    """Backup to a file that only gets its real name once it is complete."""
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(".partial")
    partial.unlink(missing_ok=True)
    copy(database, partial)
    os.replace(partial, target)


def daily_backups(folder):
    return sorted(f for f in folder.glob("study-*.db") if DAILY.fullmatch(f.name)) if folder.is_dir() else []


def daily(database, folder, day):
    """Make today's backup when something changed since the last one, and drop the oldest ones."""
    existing = daily_backups(folder)
    target = folder / f"study-{day}.db"
    if not database.exists() or target in existing:
        return False
    if existing and existing[-1].stat().st_mtime >= database.stat().st_mtime:
        return False
    save(database, target)
    for old in daily_backups(folder)[:-KEEP]:
        old.unlink()
    return True


def start_daily(database, folder):
    def run():
        while True:
            try:
                daily(database, folder, dt.date.today().isoformat())
            except (OSError, sqlite3.Error) as error:
                print(f"Warning: the daily backup failed: {error}", flush=True)
            time.sleep(3600)
    threading.Thread(target=run, daemon=True).start()


def restore(database, folder, source):
    """Replace the data with a backup, after saving the current data. Returns where that was saved, if anywhere."""
    try:
        db = sqlite3.connect(Path(source).resolve().as_uri() + "?mode=ro", uri=True)
        try:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            healthy = db.execute("PRAGMA quick_check").fetchone()[0] == "ok"
        finally:
            db.close()
    except sqlite3.Error as error:
        raise ValueError(f"this is not a Study Desk backup ({error})") from error
    if not healthy or not {"journal", "cards", "subjects", "topics"} <= tables:
        raise ValueError("this is not a Study Desk backup, or it is damaged")
    saved = None
    if database.exists():
        saved = folder / f"before-restore-{dt.datetime.now():%Y%m%d-%H%M%S}.db"
        save(database, saved)
    database.parent.mkdir(parents=True, exist_ok=True)
    copy(source, database)
    return saved
