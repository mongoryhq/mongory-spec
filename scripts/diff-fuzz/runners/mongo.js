// mongosh script. Usage inside the container:
//   mongosh --quiet --eval 'var CASES="/fuzz/compat.ndjson"' /runners/mongo.js
// Stores each record with _id = case id, then runs every condition against
// its own record and prints "id<TAB>T|F|E|S" per case. S (skipped) marks
// records MongoDB cannot store: non-object roots or documents it rejects.
const cases = fs.readFileSync(CASES, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const coll = db.getSiblingDB("mongory_diff_fuzz").cases;
coll.drop();

const isDoc = (r) => r !== null && typeof r === "object" && !Array.isArray(r) && !("_id" in r);
const stored = new Set();
const docs = cases.filter((c) => isDoc(c.record)).map((c) => Object.assign({}, c.record, { _id: c.id }));
for (let i = 0; i < docs.length; i += 1000) {
  const batch = docs.slice(i, i + 1000);
  try {
    coll.insertMany(batch, { ordered: false });
    batch.forEach((d) => stored.add(d._id));
  } catch (e) {
    const failed = new Set((e.writeErrors || []).map((w) => batch[w.index]._id));
    batch.forEach((d) => failed.has(d._id) || stored.add(d._id));
  }
}

const out = [];
for (const c of cases) {
  let result;
  if (!stored.has(c.id)) {
    result = "S";
  } else {
    try {
      result = coll.countDocuments({ $and: [{ _id: c.id }, c.condition] }) === 1 ? "T" : "F";
    } catch (e) {
      result = "E";
    }
  }
  out.push(`${c.id}\t${result}`);
}
print(out.join("\n"));
