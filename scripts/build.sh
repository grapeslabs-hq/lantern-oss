#!/usr/bin/env bash
# Installs the dependencies and builds what the server needs (the User guide), checking the translations.
set -euo pipefail
cd "$(dirname "$0")/.."
npm ci --ignore-scripts --no-audit --no-fund
npm run build
