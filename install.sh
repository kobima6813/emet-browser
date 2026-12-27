#!/bin/sh
# Checks this machine and makes emet ready to run. No network is needed when node_modules/ is already there.
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. emet needs Node.js 22.22.2 or newer: https://nodejs.org" >&2
  exit 1
fi
node -e '
const [maj, min, pat] = process.versions.node.split(".").map(Number);
const ok = (maj === 22 && (min > 22 || (min === 22 && pat >= 2))) || (maj === 24 && min >= 15) || maj >= 26 || (maj === 25 && false);
if (!ok) { console.error("Node.js " + process.versions.node + " is too old or not supported. emet needs 22.22.2+, 24.15+ or 26+."); process.exit(1); }
'
if [ ! -d node_modules/jsdom ]; then
  echo "installing the runtime dependency (jsdom) ..."
  if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi
fi
chmod +x bin/emet bin/emet-safe 2>/dev/null || true
./bin/emet doctor
echo
echo "ready. try:  ./bin/emet open https://example.org"
