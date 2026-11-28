#!/bin/sh
# Run the explorer server from this checkout against the database of a local install, at http://127.0.0.1:8099.
# - Start the install first: ./intellagents up
# - Front-end edits show on a browser refresh. Server and query edits restart node.
# - Build the app first for the browser pages and Ask: pnpm -C app build
# - The passwords come from .env into the environment only, never into argv.
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || { echo 'Run ./intellagents up first.' >&2; exit 1; }
set -a
. ./.env
set +a
export IDB_AI_MODULE="$PWD/app/dist-server/ai.mjs"
export IDB_APP_DIR="$PWD/app/dist"
export ASK_CONNECTOR_DIR="${ASK_CONNECTOR_DIR:-$PWD/.demo/dev-state}"
export ASK_STREAM_LOCK_DIR="${ASK_STREAM_LOCK_DIR:-$ASK_CONNECTOR_DIR/ask-stream-locks}"
export ASK_API_KEY_FILE="$PWD/.secrets/ask-api-key"
export PORT="${PORT:-8099}" HOST="${HOST:-127.0.0.1}" IDB_QUERIES_DIR="$PWD/queries"
export CLICKHOUSE_URL="http://127.0.0.1:$IDB_DB_PORT"
export EXPLORER_ORIGINS="http://localhost:$PORT,http://127.0.0.1:$PORT"
mkdir -p "$ASK_STREAM_LOCK_DIR"
exec node --watch-path=explorer/lib --watch-path=explorer/server.mjs --watch-path=queries explorer/server.mjs
