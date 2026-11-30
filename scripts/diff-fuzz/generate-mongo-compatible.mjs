// Generates cases that stay inside the syntax where Mongory and MongoDB are
// meant to agree (see docs/mongodb-differences.md), so every case must give
// the same result as a real MongoDB server. It deliberately avoids:
//   - nested object conditions (paths are always dotted keys)
//   - two dotted keys sharing a prefix in the same object (`a.b` + `a.c`)
//   - several comparison operators on one field
//   - numeric path segments over arrays of objects, negative indexes, `\.`
//   - null conditions on array-index paths (MongoDB treats an out-of-bounds
//     index as missing for $exists but not as null)
//   - non-null negations ($ne, $nin, $not, $exists: false) on paths that can
//     cross an array
//   - range comparisons against null / booleans / objects
//   - Mongory-only operators ($every, $present, $size with operators,
//     field-level $and/$or, empty logical arrays, top-level $not)
//   - nested arrays, non-object roots, `_id`, and strings with newlines
import fs from "node:fs";

const COUNT = Number(process.env.FUZZ_COUNT ?? 5000);
const SEED = Number(process.env.FUZZ_SEED ?? 20261201);
const OUT = process.argv[2];

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng(SEED);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const chance = (p) => rng() < p;
const times = (max, fn) => Array.from({ length: Math.floor(rng() * (max + 1)) }, fn);

const NUMBERS = [0, 1, 2, 3, 5, 10, -1, 1.5, 2.5];
const STRINGS = ["", "a", "ab", "abc", "b", "B", "foo", "bar", "1", "10"];
const SCALARS = [...NUMBERS, ...STRINGS, true, false, null];
const REGEXES = ["^a", "b$", "^ab", "a|b", "[0-9]", "^$", "o+", "^A"];
const OPTIONS = [undefined, "i", "m", "s", "im"];

// Record shape per top-level key. `a` holds documents, the rest hold scalars.
function scalarArray() {
  return times(3, () => pick(SCALARS));
}
function subDoc() {
  const doc = {};
  if (chance(0.7)) doc.b = chance(0.75) ? pick(SCALARS) : scalarArray();
  if (chance(0.5)) doc.c = pick(SCALARS);
  return doc;
}
function genRecord() {
  const rec = {};
  if (chance(0.85)) {
    rec.a = pick([
      () => subDoc(),
      () => times(3, subDoc),
      () => pick(SCALARS),
      () => null,
    ])();
  }
  if (chance(0.85)) rec.b = chance(0.7) ? pick(SCALARS) : scalarArray();
  if (chance(0.85)) rec.tags = chance(0.75) ? scalarArray() : pick(SCALARS);
  if (chance(0.7)) rec.n = pick([...NUMBERS, null]);
  return rec;
}

// Paths that never cross an array before the leaf (negations are safe here).
const FLAT_PATHS = ["b", "tags", "n", "tags.0", "tags.1"];
const INDEX_PATHS = new Set(["tags.0", "tags.1"]);
// Paths that may cross the `a` array (positive operators and null only).
const DEEP_PATHS = ["a", "a.b", "a.c"];

function comparable() {
  return chance(0.5) ? pick(NUMBERS) : pick(STRINGS);
}
function scalarList() {
  return times(3, () => pick(SCALARS));
}

function positiveOp() {
  switch (Math.floor(rng() * 8)) {
    case 0:
      return pick(SCALARS); // literal
    case 1:
      return { $eq: pick(SCALARS) };
    case 2:
      return { [pick(["$gt", "$gte", "$lt", "$lte"])]: comparable() };
    case 3:
      return { $in: scalarList() };
    case 4:
      return { $exists: true };
    case 5: {
      const c = { $regex: pick(REGEXES) };
      const o = pick(OPTIONS);
      if (o) c.$options = o;
      return c;
    }
    case 6:
      return { $ne: null };
    default:
      return { $nin: [...scalarList(), null] };
  }
}

function negativeOp() {
  switch (Math.floor(rng() * 4)) {
    case 0:
      return { $ne: pick(SCALARS) };
    case 1:
      return { $nin: scalarList() };
    case 2:
      return { $exists: false };
    default:
      return { $not: chance(0.5) ? { [pick(["$gt", "$lt"])]: comparable() } : { $regex: pick(REGEXES) } };
  }
}

function fieldClause() {
  if (chance(0.15)) {
    // Array-level operators on scalar arrays and arrays of documents.
    return pick([
      () => ({ tags: { $size: Math.floor(rng() * 4) } }),
      () => ({ tags: { $elemMatch: { [pick(["$gt", "$gte", "$lt", "$lte"])]: pick(NUMBERS) } } }),
      () => ({ tags: { $elemMatch: { $gt: 0, $lt: 5 } } }),
      () => ({ a: { $elemMatch: { b: pick(SCALARS) } } }),
      () => ({ a: { $elemMatch: { b: { $gt: comparable() }, c: { $exists: true } } } }),
      () => ({ tags: scalarArray() }), // whole-array literal
    ])();
  }
  if (chance(0.5)) {
    const path = pick(FLAT_PATHS);
    const gen = () => (chance(0.5) ? positiveOp() : negativeOp());
    let op = gen();
    while (INDEX_PATHS.has(path) && JSON.stringify(op).includes("null")) op = gen();
    return { [path]: op };
  }
  return { [pick(DEEP_PATHS)]: positiveOp() };
}

// One object of clauses on distinct top-level keys (avoids shared prefixes).
function clauseObject() {
  const out = {};
  const used = new Set();
  const n = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < n; i++) {
    const clause = fieldClause();
    const key = Object.keys(clause)[0];
    const root = key.split(".")[0];
    if (used.has(root)) continue;
    used.add(root);
    Object.assign(out, clause);
  }
  return out;
}

function genCondition(depth = 0) {
  if (depth < 2 && chance(0.25)) {
    const op = pick(["$and", "$or", "$nor"]);
    return { [op]: Array.from({ length: 1 + Math.floor(rng() * 3) }, () => genCondition(depth + 1)) };
  }
  return clauseObject();
}

const lines = [];
for (let i = 0; i < COUNT; i++) {
  lines.push(JSON.stringify({ id: i, condition: genCondition(), record: genRecord() }));
}
fs.writeFileSync(OUT, lines.join("\n") + "\n");
console.error(`Generated ${COUNT} MongoDB-compatible cases (seed=${SEED}) -> ${OUT}`);
