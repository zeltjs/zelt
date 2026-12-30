#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# Extraction loads the example application, including its native dependencies.
./integration/scripts/switch-mode.sh dist ec-backend "$@"

mkdir -p .tmp
temp=$(mktemp -d "$PWD/.tmp/studio-snapshot-XXXXXXXX")
trap 'rm -rf "$temp"' EXIT
node packages/cli/dist/cli.js studio extract \
  --config packages/studio-ui/ec-backend.extract.json --output "$temp/snapshot.json"
diff -u packages/studio-ui/test-fixtures/ec-backend.snapshot.json "$temp/snapshot.json"
