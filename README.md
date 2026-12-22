# Study Desk

A small self-hosted site for learning and keeping track of it: Spanish flashcards,
a C roadmap with exercises, your own subjects sorted into folders, a daily plan
and a journal. Works on phones, and follows your light or dark setting.

Click the arrow next to a folder to open or close it. While practising words, press
1 to 4 to answer and Enter for the next word.

## Your own cards and files

Open a subject and click **Import** under "Cards and files":

- **Anki decks (`.apkg`)** become flashcards, with the same review schedule as the
  Spanish words. Only text is imported, not images or sound, and every card starts as
  new. Import a deck again to update it; your progress here is kept.
- **PDFs** open in the browser. **Word files** are downloaded, so you can open them in Word.

A file can be 100 MB at most. Everything goes into the same database, so the backups
include it (and get bigger).

Without Docker, decks in Anki's newest format need Python 3.14. On an older Python, tick
"Support older Anki versions" when you export the deck.

No dependencies: Python's standard library, SQLite, and plain HTML, CSS and JavaScript.

## Run it on your computer

Needs Python 3.9 or newer.

```bash
python3 server.py
```

Then open http://127.0.0.1:8000.

## Run it on your server (Docker)

You need Docker with the Compose plugin, and git.

```bash
git clone https://github.com/mokingcs/Learning-Hub && cd Learning-Hub && ./deploy.sh
```

The first run creates a password, prints it and saves it in `.env`. Then open
`http://your-server-address:8000` and log in with any username and that password.

To update later:

```bash
./update.sh
```

It backs up your data to `backups/`, pulls the latest code and rebuilds.

To use another port, add `STUDY_PORT=9000` to `.env` and run `./deploy.sh` again.

**Before opening it to the internet:** the password is sent without encryption over
plain HTTP. Put it behind HTTPS (for example with Caddy or Tailscale) first.

## Your data

Everything you save is in one SQLite file: `data/study.db` locally, or the
`study-data` volume with Docker. Back it up with:

```bash
docker compose cp study-desk:/data/study.db ./study-backup.db
```

## Change the lessons

Edit `content/spanish.json` (words) and `content/c.json` (chapters). Locally, just
reload the page. With Docker, run `./deploy.sh` again.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `STUDY_PASSWORD` | empty (no login) | Asks for this password |
| `STUDY_PORT` | `8000` | Port |
| `STUDY_HOST` | `127.0.0.1` | Address to listen on (`0.0.0.0` in Docker) |
| `STUDY_DB` | `data/study.db` | Database file |
