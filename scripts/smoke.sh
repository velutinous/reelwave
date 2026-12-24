#!/usr/bin/env bash
# Clean-start smoke test: fresh database, real server process, demo flow over HTTP, then shut down.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
PORT="${SMOKE_PORT:-3917}"
trap 'kill $PID 2>/dev/null || true; rm -rf "$TMP"' EXIT
cd "$ROOT"
DATABASE_PATH="$TMP/smoke.sqlite" PORT="$PORT" node --disable-warning=ExperimentalWarning src/server.ts >"$TMP/server.log" 2>&1 &
PID=$!
for _ in $(seq 1 50); do curl -sf "http://127.0.0.1:$PORT/healthz" >/dev/null && break; sleep 0.2; done
curl -sf "http://127.0.0.1:$PORT/healthz" | grep -q '"ok":true' || { echo "healthz failed"; cat "$TMP/server.log"; exit 1; }
JAR="$TMP/jar"
CSRF=$(curl -s -c "$JAR" -b "$JAR" "http://127.0.0.1:$PORT/" | grep -o 'name="_csrf" value="[^"]*"' | head -1 | sed 's/.*value="//;s/"//')
curl -s -o /dev/null -w '%{http_code}' -c "$JAR" -b "$JAR" -X POST -H 'content-type: application/x-www-form-urlencoded' --data "_csrf=$CSRF" "http://127.0.0.1:$PORT/demo" | grep -q 303
curl -s -b "$JAR" "http://127.0.0.1:$PORT/today" | grep -q '3.5×' || { echo "demo alert missing"; exit 1; }
echo "smoke: healthz ok, demo sandbox created, fixture alert shows 3.5x"
