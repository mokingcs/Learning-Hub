#!/usr/bin/env sh
# Put a backup back. Your current data is saved first.
#   ./restore.sh                         list the daily backups on this server
#   ./restore.sh study-2026-01-31.db     restore one of those
#   ./restore.sh path/to/backup.db       restore a file, such as one you downloaded
set -eu
cd "$(dirname "$0")"

if [ -z "$(docker compose ps -q --status running study-desk 2>/dev/null)" ]; then
  echo "Error: the site is not running. Start it with ./deploy.sh first." >&2
  exit 1
fi

if [ $# -eq 0 ]; then
  echo "Daily backups:"
  docker compose exec -T study-desk sh -c 'ls -1 /data/backups 2>/dev/null || echo "  none yet"'
  echo "Restore one with ./restore.sh NAME, or a file of your own with ./restore.sh path/to/file.db"
elif [ -f "$1" ]; then
  docker compose exec -T study-desk python server.py restore - <"$1"
else
  docker compose exec -T study-desk python server.py restore "$1"
fi
