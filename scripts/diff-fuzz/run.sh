#!/usr/bin/env bash
# Differential fuzz: generate one corpus and run it through several Mongory
# engines, then compare their T/F/E results. See README.md.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE="${WORKSPACE:-$(cd "$HERE/../../.." && pwd)}"
ENGINES="${ENGINES:-go js py}"
CORPORA="${CORPORA:-cases adv_cases}"
MONGO_IMAGE="${MONGO_IMAGE:-mongo:8.0}"
OUT_DIR="${OUT_DIR:-$HERE/out}"
PYTHON="${PYTHON:-python3}"
RUBY="${RUBY:-ruby}"
read -r -a RUBY_CMD <<<"$RUBY"

mkdir -p "$OUT_DIR"
echo "workspace: $WORKSPACE"
echo "engines:   $ENGINES"
echo "corpora:   $CORPORA"
echo "output:    $OUT_DIR"

generate() {
  case "$1" in
    cases)
      FUZZ_SEED="${SEED:-20261121}" FUZZ_COUNT="${COUNT:-5000}" \
        node "$HERE/generate.mjs" "$OUT_DIR/cases.ndjson" ;;
    adv_cases)
      FUZZ_SEED="${ADV_SEED:-99991}" FUZZ_COUNT="${ADV_COUNT:-10000}" \
        node "$HERE/generate-adversarial.mjs" "$OUT_DIR/adv_cases.ndjson" ;;
    compat)
      FUZZ_SEED="${COMPAT_SEED:-20261201}" FUZZ_COUNT="${COMPAT_COUNT:-5000}" \
        node "$HERE/generate-mongo-compatible.mjs" "$OUT_DIR/compat.ndjson" ;;
    *) echo "unknown corpus: $1" >&2; return 2 ;;
  esac
}

mongo_started=""
go_built=""
cleanup() {
  if [ -n "$mongo_started" ]; then docker stop mongory-diff-fuzz >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

start_mongo() {
  [ -n "$mongo_started" ] && return
  docker run -d --rm --name mongory-diff-fuzz \
    -v "$OUT_DIR:/fuzz:ro" -v "$HERE/runners:/runners:ro" "$MONGO_IMAGE" >/dev/null
  mongo_started=1
  for _ in $(seq 1 60); do
    docker exec mongory-diff-fuzz mongosh --quiet --eval 1 >/dev/null 2>&1 && return
    sleep 1
  done
  echo "mongo did not start" >&2
  return 1
}

run_engine() {
  local engine="$1" cases="$2" out="$3"
  case "$engine" in
    go)
      # Build a throwaway module that points at the local mongory-go checkout.
      local mod="$OUT_DIR/go-runner"
      if [ -z "$go_built" ]; then
        mkdir -p "$mod"
        cp "$HERE/runners/go/main.go" "$mod/main.go"
        printf 'module mongorydifffuzz\n\ngo 1.22\n\nrequire github.com/mongoryhq/mongory-go v0.0.0\n\nreplace github.com/mongoryhq/mongory-go => %s\n' \
          "$WORKSPACE/mongory-go" >"$mod/go.mod"
        (cd "$mod" && go mod tidy >/dev/null && go build -o runner .)
        go_built=1
      fi
      "$mod/runner" "$cases" >"$out"
      ;;
    js) node "$HERE/runners/js.mjs" "$WORKSPACE/mongory-js" "$cases" >"$out" ;;
    py) "$PYTHON" "$HERE/runners/py.py" "$WORKSPACE/mongory-py" "$cases" >"$out" ;;
    rb) "${RUBY_CMD[@]}" "$HERE/runners/rb.rb" "$WORKSPACE/mongory-rb" "$cases" >"$out" ;;
    mongo)
      start_mongo
      docker exec mongory-diff-fuzz mongosh --quiet \
        --eval "var CASES='/fuzz/$(basename "$cases")'" /runners/mongo.js >"$out"
      ;;
    *) echo "unknown engine: $engine" >&2; return 2 ;;
  esac
}

status=0
for corpus in $CORPORA; do
  generate "$corpus"
  args=()
  rm -f "$OUT_DIR/$corpus.mongo.txt"
  for engine in $ENGINES; do
    if [ "$engine" = mongo ] && [ "$corpus" != compat ]; then
      # The other corpora intentionally include documented differences, so
      # MongoDB is classified against docs/mongodb-differences.md instead.
      run_engine mongo "$OUT_DIR/$corpus.ndjson" "$OUT_DIR/$corpus.mongo.txt"
      continue
    fi
    run_engine "$engine" "$OUT_DIR/$corpus.ndjson" "$OUT_DIR/$corpus.$engine.txt"
    args+=("$engine=$OUT_DIR/$corpus.$engine.txt")
  done
  if [ "${#args[@]}" -gt 0 ]; then
    "$PYTHON" "$HERE/compare.py" "$OUT_DIR/$corpus.ndjson" "${args[@]}" || status=1
  fi
  if [ -f "$OUT_DIR/$corpus.mongo.txt" ] && [ "$corpus" != compat ] && [ "${#args[@]}" -gt 0 ]; then
    # Every MongoDB disagreement must map to a documented difference.
    first="${args[0]#*=}"
    "$PYTHON" "$HERE/classify.py" "$OUT_DIR/$corpus.ndjson" "$first" "$OUT_DIR/$corpus.mongo.txt" || status=1
  fi
done
exit "$status"
