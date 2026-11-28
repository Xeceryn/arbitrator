#!/usr/bin/env bash
# A/B benchmark driver. Usage: .bench/ab.sh <label> [reps]
# Measures the lister (AOT bundle vs JIT) and the synthetic 200-route app.
set -u
LABEL="${1:-run}"
REPS="${2:-3}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT" || exit 1

OUT="/tmp/bench-$LABEL.jsonl"
: >"$OUT"

measure() { bun apps/lister/.bench/measure.ts "$@" >>"$OUT" 2>/dev/null; }

for i in $(seq 1 "$REPS"); do
    measure --cwd apps/lister --cmd "bun dist/index.js" --path "/openapi/json" \
        --port 3001 --label "lister-aot-openapi $LABEL"
    measure --cwd apps/lister --cmd "bun dist/index.js" --path "/exchange?limit=10" \
        --port 3001 --label "lister-aot-db $LABEL"
    measure --cwd apps/lister --cmd "bun src/index.ts" --path "/openapi/json" \
        --port 3001 --label "lister-jit-openapi $LABEL"
    measure --cwd apps/lister --cmd "bun src/index.ts" --path "/exchange?limit=10" \
        --port 3001 --label "lister-jit-db $LABEL"
done

echo "raw: $OUT"
bun "$ROOT/apps/lister/.bench/summarize.ts" "$OUT"
