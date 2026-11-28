#!/bin/sh
# Vite serves the interface. The stats server verifies sessions and handles every API request.
set -eu
cd "$(dirname "$0")/.."
exec node node_modules/vite/bin/vite.js
