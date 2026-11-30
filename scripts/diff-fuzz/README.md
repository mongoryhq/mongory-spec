# Differential fuzz

Generates one random corpus of `{ "id", "condition", "record" }` cases and runs it through several Mongory engines, then checks that every engine returns the same result for every case: `T` (match), `F` (no match), or `E` (compile error).

This complements the fixtures in `fixtures/`. Fixtures pin known answers; the differential fuzz finds cases where engines disagree with each other. Engines that are all wrong in the same way still agree, so the `compat` corpus also runs against a real MongoDB server as a reference.

## Corpora

| File | Default seed | Default count | Focus |
|---|---|---|---|
| `generate.mjs` | `20261121` | 5,000 | General conditions: all 17 operators, nesting up to depth 2, keys such as `"0"`, `"-1"`, `"01"`, `"-0"`, `"a.b"`, `"a\\.b"`, `"tags.99"` |
| `generate-mongo-compatible.mjs` | `20261201` | 5,000 | Only syntax where Mongory and MongoDB are meant to agree (dotted paths, one operator per field, non-null negations only on paths that cannot cross an array, no Mongory-only operators; see the header of the file). Every case must match MongoDB |
| `generate-adversarial.mjs` | `99991` | 10,000 | Edge values (`null`, `[]`, `{}`, `[null]`, `-0`, strings with newlines), `$not` around tricky operators, `$in`/`$nin` with `null`, dotted-key collisions, invalid operator arguments (to compare compile errors) |

Both generators use a fixed-seed PRNG, so the same seed always produces the same corpus.

## Running

Run from anywhere; the engines are expected as sibling checkouts of this repository (`../mongory-go`, `../mongory-js`, ...). Build them first:

- `mongory-js`: `npm run build` (the runner imports `dist/esm/index.js`)
- `mongory-py`: build the extension in place (`python setup.py build_ext --inplace`) for the Python you pass as `PYTHON`
- `mongory-rb`: `bundle exec rake build_all` for the Ruby you pass as `RUBY`

```bash
scripts/diff-fuzz/run.sh                       # go, js, py with the default seeds
ENGINES="go js py rb" scripts/diff-fuzz/run.sh # add Ruby
CORPORA=compat ENGINES="go js py mongo" scripts/diff-fuzz/run.sh  # compare with MongoDB (needs Docker)
SEED=42 ADV_SEED=7 COUNT=20000 scripts/diff-fuzz/run.sh
```

| Variable | Default | Meaning |
|---|---|---|
| `ENGINES` | `go js py` | Space-separated subset of `go js py rb mongo`. `mongo` runs only on the `compat` corpus |
| `CORPORA` | `cases adv_cases` | Space-separated subset of `cases adv_cases compat` |
| `MONGO_IMAGE` | `mongo:8.0` | Docker image for the `mongo` engine |
| `WORKSPACE` | parent directory of this repository | Where the `mongory-*` checkouts live |
| `SEED`, `COUNT` | `20261121`, `5000` | General corpus |
| `ADV_SEED`, `ADV_COUNT` | `99991`, `10000` | Adversarial corpus |
| `COMPAT_SEED`, `COMPAT_COUNT` | `20261201`, `5000` | MongoDB-compatible corpus |
| `PYTHON` | `python3` | Python used for `compare.py` and the `py` runner |
| `RUBY` | `ruby` | Command used for the `rb` runner, e.g. `RUBY="orb /home/<user>/.rvm/rubies/ruby-3.4.0/bin/ruby"` to run in an OrbStack Linux machine |
| `OUT_DIR` | `scripts/diff-fuzz/out` (git-ignored) | Corpora and per-engine results. Keep it inside the workspace when `RUBY` runs in a VM, so the VM can read it |

`run.sh` exits non-zero when any engine disagrees. `compare.py` prints the agreement count, the overall `T`/`F`/`E` distribution, and each disagreement pattern with up to three example cases:

```text
out/cases.ndjson: total=5000 agree=5000 (F=3192 T=1808) diff=0
out/adv_cases.ndjson: total=10000 agree=10000 (E=1382 F=5742 T=2876) diff=0
```

A disagreement on the `compat` corpus is either a bug or an undocumented difference from MongoDB. Fix the engine, or add the difference to `docs/mongodb-differences.md` and exclude that syntax in `generate-mongo-compatible.mjs`.

To rerun a single engine against an existing corpus, call its runner directly (`runners/go`, `runners/js.mjs`, `runners/py.py`, `runners/rb.rb`, `runners/mongo.js` inside a `mongo` container); each prints `id<TAB>T|F|E` per case.
