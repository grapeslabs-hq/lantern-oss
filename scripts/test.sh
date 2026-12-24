#!/usr/bin/env bash
# Installs the dependencies and runs every test.
set -euo pipefail
cd "$(dirname "$0")/.."
npm ci --ignore-scripts --no-audit --no-fund
npm test
