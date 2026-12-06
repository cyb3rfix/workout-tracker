#!/usr/bin/env sh
# Starts the Daily Workout Tracker for the local network (Linux/macOS).
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "ERROR: Node.js 20.19+ or 22.12+ is required (https://nodejs.org)."; exit 1; }
exec node scripts/lan.mjs start
