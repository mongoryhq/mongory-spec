// mongosh script. Usage inside the container:
//   mongosh --quiet --eval 'var CASES="/fuzz/compat.ndjson"' /runners/mongo.js
// Stores each record with _id = case id, then runs every condition against
// its own record and prints "id<TAB>T|F|E" per case.
const lines = fs.readFileSync(CASES, "utf8").trim().split("\n");
const cases = lines.map((l) => JSON.parse(l));
const coll = db.getSiblingDB("mongory_diff_fuzz").cases;
coll.drop();
const BATCH = 1000;
for (let i = 0; i < cases.length; i += BATCH) {
  coll.insertMany(cases.slice(i, i + BATCH).map((c) => Object.assign({}, c.record, { _id: c.id })));
}
const out = [];
for (const c of cases) {
  let result;
  try {
    result = coll.countDocuments({ $and: [{ _id: c.id }, c.condition] }) === 1 ? "T" : "F";
  } catch (e) {
    result = "E";
  }
  out.push(`${c.id}\t${result}`);
}
print(out.join("\n"));
