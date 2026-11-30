#!/usr/bin/env bash
# Differential fuzz: generate one corpus and run it through several Mongory
# engines, then compare their T/F/E results. See README.md.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE="${WORKSPACE:-$(cd "$HERE/../../.." && pwd)}"
ENGINES="${ENGINES:-go js py}"
OUT_DIR="${OUT_DIR:-$HERE/out}"
PYTHON="${PYTHON:-python3}"
RUBY="${RUBY:-ruby}"
read -r -a RUBY_CMD <<<"$RUBY"

mkdir -p "$OUT_DIR"
echo "workspace: $WORKSPACE"
echo "engines:   $ENGINES"
echo "output:    $OUT_DIR"

FUZZ_SEED="${SEED:-20261121}" FUZZ_COUNT="${COUNT:-5000}" \
  node "$HERE/generate.mjs" "$OUT_DIR/cases.ndjson"
FUZZ_SEED="${ADV_SEED:-99991}" FUZZ_COUNT="${ADV_COUNT:-10000}" \
  node "$HERE/generate-adversarial.mjs" "$OUT_DIR/adv_cases.ndjson"

run_engine() {
  local engine="$1" cases="$2" out="$3"
  case "$engine" in
    go)
      # Build a throwaway module that points at the local mongory-go checkout.
      local mod="$OUT_DIR/go-runner"
      if [ ! -x "$mod/runner" ]; then
        mkdir -p "$mod"
        cp "$HERE/runners/go/main.go" "$mod/main.go"
        printf 'module mongorydifffuzz\n\ngo 1.22\n\nrequire github.com/mongoryhq/mongory-go v0.0.0\n\nreplace github.com/mongoryhq/mongory-go => %s\n' \
          "$WORKSPACE/mongory-go" >"$mod/go.mod"
        (cd "$mod" && go mod tidy >/dev/null && go build -o runner .)
      fi
      "$mod/runner" "$cases" >"$out"
      ;;
    js) node "$HERE/runners/js.mjs" "$WORKSPACE/mongory-js" "$cases" >"$out" ;;
    py) "$PYTHON" "$HERE/runners/py.py" "$WORKSPACE/mongory-py" "$cases" >"$out" ;;
    rb) "${RUBY_CMD[@]}" "$HERE/runners/rb.rb" "$WORKSPACE/mongory-rb" "$cases" >"$out" ;;
    *) echo "unknown engine: $engine" >&2; return 2 ;;
  esac
}

status=0
for corpus in cases adv_cases; do
  args=()
  for engine in $ENGINES; do
    run_engine "$engine" "$OUT_DIR/$corpus.ndjson" "$OUT_DIR/$corpus.$engine.txt"
    args+=("$engine=$OUT_DIR/$corpus.$engine.txt")
  done
  "$PYTHON" "$HERE/compare.py" "$OUT_DIR/$corpus.ndjson" "${args[@]}" || status=1
done
exit "$status"
