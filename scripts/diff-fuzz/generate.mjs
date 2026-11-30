import fs from "node:fs";

const COUNT = Number(process.env.FUZZ_COUNT ?? 5000);
const SEED = Number(process.env.FUZZ_SEED ?? 20261121);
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

const KEYS = ["a", "b", "c", "x", "tags", "items", "0", "-1", "01", "-0", "a.b", "a\\.b", "tags.0", "tags.-1", "tags.99", "tags.foo", "a.b.c"];
const SAFE_REGEX = ["^a", "foo$", "[0-9]+", "a|b", "^a.*b$", "hello", ""];
const OPTIONS = ["", "i", "m", "s", "im", "is", "ims"];

function genScalar() {
  return pick([
    null, true, false, 0, 1, -1, 2, 10, 1.0, 1.5, -0.5,
    "", "a", "b", "foo", "bar", "a\nb", "A", "0", "1", "10",
  ]);
}

function genValue(depth = 0) {
  if (depth >= 2) return genScalar();
  const r = rng();
  if (r < 0.55) return genScalar();
  if (r < 0.80) {
    const len = Math.floor(rng() * 4);
    const arr = [];
    for (let i = 0; i < len; i++) arr.push(genValue(depth + 1));
    return arr;
  }
  const obj = {};
  const len = Math.floor(rng() * 4);
  for (let i = 0; i < len; i++) {
    const k = pick(["a", "b", "c", "x", "tags", "items", "0", "-1", "01", "-0", "a.b", "foo"]);
    obj[k] = genValue(depth + 1);
  }
  return obj;
}

function genRecord() {
  if (chance(0.08)) return genValue(0);
  const obj = {};
  const len = Math.floor(rng() * 5);
  for (let i = 0; i < len; i++) {
    const k = pick(["a", "b", "c", "x", "tags", "items", "0", "-1", "01", "-0", "a.b", "foo"]);
    obj[k] = genValue(0);
  }
  return obj;
}

function genOperatorCond(depth) {
  const op = pick([
    "$eq", "$ne", "$gt", "$gte", "$lt", "$lte",
    "$in", "$nin", "$exists", "$present",
    "$and", "$or", "$not",
    "$elemMatch", "$every", "$size", "$regex",
  ]);

  if (depth >= 2 && ["$and", "$or", "$not", "$elemMatch", "$every"].includes(op)) {
    return { $eq: genScalar() };
  }

  switch (op) {
    case "$eq":
    case "$ne":
      return { [op]: genValue(depth + 1) };
    case "$gt":
    case "$gte":
    case "$lt":
    case "$lte":
      return { [op]: pick([0, 1, -1, 1.5, "a", "b", null, true]) };
    case "$in":
    case "$nin": {
      const len = Math.floor(rng() * 4);
      const arr = [];
      for (let i = 0; i < len; i++) arr.push(genValue(depth + 1));
      return { [op]: arr };
    }
    case "$exists":
    case "$present":
      return { [op]: chance(0.5) };
    case "$and":
    case "$or": {
      const len = Math.floor(rng() * 3);
      const arr = [];
      for (let i = 0; i < len; i++) arr.push(genCond(depth + 1));
      return { [op]: arr };
    }
    case "$not":
      return { $not: chance(0.5) ? genOperatorCond(depth + 1) : genCond(depth + 1) };
    case "$elemMatch":
    case "$every":
      return { [op]: chance(0.5) ? genOperatorCond(depth + 1) : genCond(depth + 1) };
    case "$size":
      return { $size: chance(0.6) ? pick([0, 1, 2, 3]) : { [pick(["$gt", "$gte", "$lt", "$lte", "$eq", "$ne"])]: pick([0, 1, 2]) } };
    case "$regex": {
      const c = { $regex: pick(SAFE_REGEX) };
      if (chance(0.4)) c.$options = pick(OPTIONS);
      return c;
    }
  }
}

function genFieldVal(depth) {
  const r = rng();
  if (r < 0.30) return genScalar();
  if (r < 0.45) return genValue(depth + 1);
  if (r < 0.85) {
    const out = {};
    const numOps = chance(0.7) ? 1 : 2;
    for (let i = 0; i < numOps; i++) {
      Object.assign(out, genOperatorCond(depth));
    }
    return out;
  }
  return genCond(depth + 1);
}

function genCond(depth = 0) {
  if (depth >= 2) {
    return { [pick(["a", "b", "x", "0"])]: genScalar() };
  }
  const cond = {};
  const numKeys = Math.floor(rng() * 3);
  for (let i = 0; i < numKeys; i++) {
    if (chance(0.22)) {
      Object.assign(cond, genOperatorCond(depth));
    } else {
      const k = pick(KEYS);
      cond[k] = genFieldVal(depth + 1);
    }
  }
  // Occasionally inject dotted-key collisions
  if (depth === 0 && chance(0.05)) {
    cond["a.b"] = pick([1, { $gt: 0 }, { $exists: false }]);
    cond["a"] = pick([1, { b: 1 }, { c: 2 }]);
  }
  return cond;
}

const lines = [];
for (let i = 0; i < COUNT; i++) {
  lines.push(JSON.stringify({ id: i, condition: genCond(0), record: genRecord() }));
}
fs.writeFileSync(OUT, lines.join("\n") + "\n");
console.error(`Generated ${COUNT} cases (seed=${SEED}) -> ${OUT}`);
