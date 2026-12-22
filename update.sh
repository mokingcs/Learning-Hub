#!/usr/bin/env sh
# Update Study Desk to the latest code: back up your data, pull, rebuild, restart.
#   ./update.sh
set -eu
cd "$(dirname "$0")"

git fetch --quiet || { echo "Error: could not reach the repository." >&2; exit 1; }

new=$(git rev-list --count 'HEAD..@{u}')
running=$(docker compose ps -q --status running study-desk 2>/dev/null)

if [ "$new" -eq 0 ] && [ -n "$running" ]; then
  echo "Already on the latest version."
  exit 0
fi

# Back up the database first, if the site is running on a version that is not the latest.
if [ -n "$(docker compose ps -q --status running study-desk 2>/dev/null)" ]; then
  mkdir -p backups
  file="backups/study-$(date +%Y%m%d-%H%M%S).db"
  docker compose exec -T study-desk python -c \
    'import sqlite3; sqlite3.connect("/data/study.db").backup(sqlite3.connect("/tmp/backup.db"))'
  docker compose cp study-desk:/tmp/backup.db "$file"
  echo "Backed up your data to $file"
else
  echo "The site is not running, so no backup was made."
fi

if ! git pull --ff-only; then
  echo "Error: could not pull. If you edited a file here, see 'git status'." >&2
  exit 1
fi

exec ./deploy.sh
