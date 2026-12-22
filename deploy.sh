#!/usr/bin/env sh
# Start or update Study Desk with Docker.
#   ./deploy.sh            build and start
#   ./deploy.sh --update   pull the latest code first
set -eu
cd "$(dirname "$0")"

fail() {
  echo "Error: $1" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || fail "Docker is not installed. See https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || fail "The Docker Compose plugin is not installed."
docker info >/dev/null 2>&1 || fail "Cannot reach Docker. Is it running? You may need sudo."

if [ "${1:-}" = "--update" ]; then
  git pull --ff-only
fi

# First run: create a password so the site is never open by accident.
if ! grep -q '^STUDY_PASSWORD=.' .env 2>/dev/null; then
  password=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
  (umask 077 && printf 'STUDY_PASSWORD=%s\n' "$password" >>.env)
  echo "Created a password and saved it in .env: $password"
fi

# HTTPS runs next to the site when STUDY_DOMAIN is in .env.
domain=${STUDY_DOMAIN:-$(sed -n 's/^STUDY_DOMAIN=//p' .env | tail -n 1 | tr -d "\"' \r")}
if [ -n "$domain" ]; then
  docker compose --profile https up -d --build ||
    fail "Could not start with HTTPS. If the message above says a port is already in use, another web server is using port 80 or 443. Stop that one, or remove STUDY_DOMAIN from .env."
else
  docker compose --profile https rm -sf caddy >/dev/null 2>&1 || true
  docker compose up -d --build
fi

echo "Waiting for the site to start..."
tries=0
until docker compose exec -T study-desk python -c \
  'import socket; socket.create_connection(("127.0.0.1", 8000), 2)' >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -ge 30 ]; then
    docker compose logs --tail 30
    fail "The site did not start. The log is above."
  fi
  sleep 1
done

if [ -n "$domain" ]; then
  echo "Study Desk is running. Open https://$domain and log in with any username and the password from .env."
  echo "The first time, getting the certificate can take a minute. If it does not work: docker compose logs caddy"
  exit 0
fi

address=$(docker compose port study-desk 8000)
echo "Study Desk is running on port ${address##*:}."
echo "Open http://<your-server-address>:${address##*:} and log in with any username and the password from .env."
