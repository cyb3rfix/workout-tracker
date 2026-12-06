#!/usr/bin/env sh
# Stops only the Daily Workout Tracker server started by start.sh. Data is kept.
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "ERROR: Node.js is required."; exit 1; }
exec node scripts/lan.mjs stop
