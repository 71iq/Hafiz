#!/bin/bash
# Copy data files to public/ for web static serving.
# Delegates to prepare-web-data.mjs to avoid spawning thousands of stat subprocesses.

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/prepare-web-data.mjs"
