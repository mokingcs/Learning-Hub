# Study Desk

A small self-hosted site for learning and keeping track of it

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

## Open it safely from anywhere

Over plain HTTP the password is sent without encryption, so do one of these before you
use the site outside your home:

**With your own domain.** Point the domain to your server, open ports 80 and 443, and add
this to `.env`:

```
STUDY_DOMAIN=study.example.com
```

Then run `./deploy.sh`. [Caddy](https://caddyserver.com) gets a certificate and renews it by
itself, and the plain HTTP port is closed to the outside. Remove the line and deploy again to
go back.

**With Tailscale**, without a domain or open ports. Install [Tailscale](https://tailscale.com/download)
on your server and phone, turn on HTTPS certificates in its admin console, and run this on the
server:

```bash
tailscale serve --bg 8000
```

After 5 wrong passwords, each next try has to wait longer, up to 5 minutes.

## Put it on your phone

This needs HTTPS. On an iPhone, open the site in Safari and choose **Share → Add to Home
Screen**. On Android, choose **Install app** in the Chrome menu.

Open it once with a connection. After that you can practise Spanish words offline, if you added them: your
answers are kept on your phone, with the right day, and sent when you are back online. Other
changes and imported cards need a connection.

## How practising works

- A word you know comes back after 1, 3, 7, 14 and then 30 days. A word you miss starts again.
- Extra practice never pushes a word further away. Only new and due words move up.
- **Pick the meaning** and **Type the Spanish** each have their own schedule. Typing forgives
  capitals, punctuation and accents, but ñ is its own letter.
- Keys: 1 to 4 to answer, Enter for the next word, S to listen.

## Your own cards and files

On a subject's page:

- **My cards:** type a question and answer, or paste many at once with `question ; answer` on
  each line.
- **Anki decks (`.apkg`)** become flashcards too. Only text is imported, not images or sound,
  and every card starts as new. Import a deck again to update it; your progress is kept.
- **PDFs** open in the browser. **Word files** are downloaded, so you can open them in Word.

A file can be 100 MB at most. Without Docker, decks in Anki's newest format need Python 3.14.
On an older Python, tick "Support older Anki versions" when you export the deck.

## Your data and backups

Everything you save is in one SQLite file: `data/study.db` locally, or the `study-data` volume
with Docker.

The server makes a backup every day that something changed and keeps the last 14, in a
`backups` folder next to that file. Those are on the same disk, so also use **Settings →
Download my data** now and then and keep the file somewhere else.

To restore, list the daily backups, then name one, or give the path of a file you downloaded:

```bash
./restore.sh
```

```bash
./restore.sh study-2026-01-31.db
```

Your current data is saved first as `before-restore-….db` in the same folder. Without Docker, use
`python3 server.py restore FILE`.

## Add your own lessons

Study Desk comes without courses. You can make subjects on the site, or add lessons as JSON files in
`content/`. Git ignores that folder, so your lessons stay on your computer or server.

A course with chapters can have any file name, such as `content/python.json`. `run` is optional and is shown
below the code of every chapter:

```json
{"name": "Python", "run": "Save this as main.py, then run: python3 main.py",
 "chapters": [{"id": "hello", "title": "Hello world", "explain": "print shows text.",
               "task": "Print your name.", "code": "print('Hello')", "hint": "Put your name between the quotes."}]}
```

Word practice works for Spanish only, in `content/spanish.json`, with at least 4 words in each unit:

```json
{"units": [{"id": "greetings", "title": "Greetings", "words": [{"es": "hola", "en": "hello"}]}]}
```

Reload the page to see a change. With Docker, run `./deploy.sh` again.

## Upload a course

Write a subject with its topics, flashcards and files as one JSON file, and put it on your Docker
server over SSH:

```bash
python3 upload_course.py content/courses/networking.json you@your-server
```

The format is at the top of `upload_course.py`. Git ignores `content/courses/`, so your courses stay
private. Your data is backed up first, and uploading a course again keeps your progress.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `STUDY_PASSWORD` | empty (no login) | Asks for this password |
| `STUDY_PORT` | `8000` | Port |
| `STUDY_HOST` | `127.0.0.1` | Address to listen on (`0.0.0.0` in Docker) |
| `STUDY_DOMAIN` | empty (no HTTPS) | Your domain, for HTTPS with Docker |
| `STUDY_DB` | `data/study.db` | Database file |
| `STUDY_BACKUPS` | `backups` next to the database | Folder for the daily backups |

## Change the code

`static/ui.js` has the building blocks of every screen. Open `/ui-kit` on your site to see them
all with example code. Run the tests with:

```bash
python3 -m unittest discover -s tests
```

GitHub runs them on every push and pull request, and builds the Docker image.
