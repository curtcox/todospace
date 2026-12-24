#!/usr/bin/env bash
# Run one of the actions (src/main.ts). Its TypeScript runs as it is, so it needs a Node that takes the types out.
set -euo pipefail

node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 6) ? 0 : 1)' ||
  { echo "::error::This action needs Node 22.6 or later: run setup-dba, or actions/setup-node, first"; exit 1; }
exec node --experimental-strip-types --no-warnings "$(dirname "${BASH_SOURCE[0]}")/src/main.ts" "$1"
