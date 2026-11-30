import fs from "node:fs";

const COUNT = Number(process.env.FUZZ_COUNT ?? 10000);
const SEED = Number(process.env.FUZZ_SEED ?? 99991);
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

const EDGE_VALS = [
  null, true, false, 0, -0, 1, -1, 1.0, 1.5, "", "0", "1", "a", "A", "a\nb",
  [], [null], [[]], [1, 2], [[1], [2]], {}, { a: null }, { a: 1 }, { "": 1 },
];

const EDGE_KEYS = [
  "a", "b", "0", "-1", "01", "-0", "", "a.b", "a\\.b", "a.b.c", "a.0", "a.-1", "a.99", "a.foo",
];

function genAdversarialCond(depth = 0) {
  const mode = rng();
  // 1. Direct comparison with edge values (null, bool, array, object)
  if (mode < 0.20) {
    const k = pick(EDGE_KEYS);
    const op = pick(["$eq", "$ne", "$gt", "$gte", "$lt", "$lte"]);
    return { [k]: { [op]: pick(EDGE_VALS) } };
  }
  // 2. $not wrapping tricky operators & missing keys
  if (mode < 0.35 && depth < 2) {
    const k = pick(EDGE_KEYS);
    const inner = pick([
      { $exists: false },
      { $exists: true },
      { $present: true },
      { $present: false },
      { $eq: null },
      { $ne: null },
      { $in: [null, 1] },
      { $nin: [null, 1] },
      { $gt: 0 },
      { $size: 0 },
      { $regex: "^a" },
      { $elemMatch: { $gt: 0 } },
      { $every: { $gt: 0 } },
      genAdversarialCond(depth + 1),
    ]);
    return chance(0.5) ? { [k]: { $not: inner } } : { $not: { [k]: inner } };
  }
  // 3. $in / $nin with nulls, empty arrays, nested arrays, objects
  if (mode < 0.50) {
    const k = pick(EDGE_KEYS);
    const op = pick(["$in", "$nin"]);
    const len = Math.floor(rng() * 4);
    const list = [];
    for (let i = 0; i < len; i++) list.push(pick(EDGE_VALS));
    return { [k]: { [op]: list } };
  }
  // 4. Dotted key collisions & escaped dots
  if (mode < 0.65) {
    return pick([
      { "a.b": pick(EDGE_VALS), a: pick(EDGE_VALS) },
      { a: pick(EDGE_VALS), "a.b": pick(EDGE_VALS) },
      { "a.b": { $exists: false }, "a.c": { $exists: false } },
      { "a\\.b": pick(EDGE_VALS), a: { b: pick(EDGE_VALS) } },
      { "a.b.c": { $exists: false } },
      { "a.0": { $exists: false } },
      { "a.-1": null },
    ]);
  }
  // 5. Array operators ($elemMatch, $every, $size, implicit array)
  if (mode < 0.80 && depth < 2) {
    const k = pick(["a", "a.b", "0"]);
    const op = pick(["$elemMatch", "$every", "$size"]);
    if (op === "$size") {
      return {
        [k]: {
          $size: pick([0, 1, 2, -1, 1.5, null, "1", { $gte: 0 }, { $lt: 2 }, { $eq: 0 }]),
        },
      };
    }
    return { [k]: { [op]: pick([{}, { $eq: null }, { $exists: false }, { $gt: 0 }, { a: 1 }, genAdversarialCond(depth + 1)]) } };
  }
  // 6. Invalid / edge operator inputs (check error agreement!)
  if (mode < 0.90) {
    return pick([
      { a: { $in: null } },
      { a: { $in: {} } },
      { a: { $nin: "abc" } },
      { a: { $exists: 1 } },
      { a: { $present: "yes" } },
      { $and: {} },
      { $or: null },
      { a: { $not: 123 } },
      { a: { $elemMatch: [] } },
      { a: { $every: null } },
      { a: { $regex: 123 } },
      { a: { $regex: "^a", $options: "g" } },
      { a: { $options: "i" } },
      { a: { $unknown: 1 } },
    ]);
  }
  // 7. Mixed sibling operators on same field
  const k = pick(["a", "a.b"]);
  return {
    [k]: {
      [pick(["$gt", "$gte", "$ne", "$exists", "$present"])]: pick([0, 1, null, true, false]),
      [pick(["$lt", "$lte", "$in", "$nin"])]: pick([0, 2, [1, null], []]),
    },
  };
}

function genAdversarialRecord() {
  if (chance(0.12)) return pick(EDGE_VALS);
  const obj = {};
  const count = Math.floor(rng() * 4);
  for (let i = 0; i < count; i++) {
    const k = pick(["a", "b", "0", "-1", "01", "-0", "", "a.b", "foo"]);
    obj[k] = chance(0.5)
      ? pick(EDGE_VALS)
      : { [pick(["b", "c", "0", "a"])]: pick(EDGE_VALS) };
  }
  return obj;
}

const lines = [];
for (let i = 0; i < COUNT; i++) {
  lines.push(JSON.stringify({ id: i, condition: genAdversarialCond(0), record: genAdversarialRecord() }));
}
fs.writeFileSync(OUT, lines.join("\n") + "\n");
console.error(`Generated ${COUNT} adversarial cases (seed=${SEED}) -> ${OUT}`);
