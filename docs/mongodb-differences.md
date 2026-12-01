# Differences from MongoDB

Mongory uses MongoDB query syntax, but it is **MongoDB-style, not MongoDB-compatible**. Some behaviors differ on purpose because they make in-memory rules easier to write. This page lists every known difference so you can tell when a query copied from MongoDB will give a different answer.

Every example below was run against MongoDB 7.0 and 8.0 and against all Mongory implementations. The cases live in [`fixtures/`](../fixtures).

## Same as MongoDB

Since spec `0.5.0`, these follow MongoDB:

- `null` means "explicit `null` or missing". `{ a: null }`, `{ a: { $eq: null } }`, and `{ a: { $in: [null] } }` all match `{}` and `{ a: null }`.
- `$ne: null` and `$nin` with `null` negate the whole field path. `{ "a.b": { $ne: null } }` does not match `{}`, `{ a: 1 }`, or `{ a: [{ b: 1 }, {}] }`.
- When a parent along a path is missing or not an object or array, the field counts as missing for every operator. `{ "a.b": { $ne: 5 } }` matches `{}` and `{ a: 1 }`.

## Query results that differ

| Behavior | Query | Record | Mongory | MongoDB |
|---|---|---|---|---|
| A nested object is a path, not an exact document | `{ address: { city: "Taipei" } }` | `{ address: { city: "Taipei", zip: "100" } }` | match | no match |
| Dotted keys with a shared prefix must match the same array element | `{ "a.b": 1, "a.c": 2 }` | `{ a: [{ b: 1 }, { c: 2 }] }` | no match | match |
| Several comparisons on an array field must hold for one element | `{ scores: { $gt: 5, $lt: 8 } }` | `{ scores: [1, 10] }` | no match | match |
| Object equality ignores key order | `{ address: { $eq: { city: "Taipei", zip: "100" } } }` | `{ address: { zip: "100", city: "Taipei" } }` | match | no match |
| Negative indexes count from the end of an array | `{ "a.-1": 3 }` | `{ a: [1, 2, 3] }` | match | no match (`-1` is a field name) |
| Empty `$elemMatch` matches scalar elements | `{ tags: { $elemMatch: {} } }` | `{ tags: [1, 2] }` | match | no match (MongoDB requires an object or array element) |
| Dotted keys expand operator segments too | `{ "abilities.$size.$lte": 2 }` | `{ abilities: [1, 2] }` | match | no match (`$size` and `$lte` are read as field names) |
| Other negations through an array apply per element | `{ "a.b": { $ne: 5 } }` | `{ a: [{ b: 5 }, {}] }` | match | no match |
| | `{ "a.b": { $exists: false } }` | `{ a: [{ b: 1 }, {}] }` | match | no match |
| | `{ "a.b": { $ne: 5 } }` | `{ a: [1, 2] }` | no match | match |
| Numeric path segments only index arrays | `{ "a.0.b": null }` | `{ a: [{ b: 1 }] }` | no match | match (`0` is also read as a field name on each element) |
| Out-of-bounds or non-object array indexing counts as missing, and missing equals `null` | `{ "a.0.b": null }` | `{ a: [1] }` | match | no match |
| | `{ "tags.0": null }` | `{ tags: [] }` | match | no match (MongoDB treats it as missing for `$exists: false` but not as `null`) |
| | `{ "tags.0": { $ne: null } }` | `{ tags: [] }` | no match | match |
| `\.` in a key is a literal dot | `{ "a\\.b": 1 }` | `{ "a.b": 1 }` | match | no match (the backslash is part of the field name) |
| Range operators only compare numbers, strings, and converted values such as dates | `{ a: { $gt: false } }` | `{ a: true }` | no match | match |
| | `{ a: { $gte: null } }` | `{}` | no match | match |

How to get the MongoDB result in Mongory:

- Exact document match: use `$eq`, e.g. `{ address: { $eq: { city: "Taipei" } } }`.
- Conditions on different elements: put them in `$and`, e.g. `{ $and: [{ "a.b": 1 }, { "a.c": 2 }] }`.
- Independent comparisons on an array: split them, e.g. `{ $and: [{ scores: { $gt: 5 } }, { scores: { $lt: 8 } }] }`.
- A negation over the whole path through an array: put `$not` around the positive form, e.g. `{ $not: { "a.b": 5 } }`.

## Accepted by Mongory, rejected by MongoDB

These queries are errors in MongoDB, so they never change the result of a query copied from MongoDB.

| Feature | Example | Mongory result |
|---|---|---|
| `$and` / `$or` / `$nor` at field level | `{ a: { $or: [{ $eq: 1 }, { $eq: 2 }] } }` | applies to the field value |
| Empty logical arrays | `{ $and: [] }`, `{ $or: [] }`, `{ $nor: [] }` | `true`, `false`, `true` |
| `$not` at top level | `{ $not: { "a.b": null } }` | negates the whole condition (MongoDB requires `$nor`) |
| `$not` with a non-object argument | `{ a: { $not: null } }` | negates a literal condition |
| `$size` with operators | `{ tags: { $size: { $gte: 1 } } }` | compares the array length |
| `$every` | `{ tags: { $every: { $regex: "^go" } } }` | every element matches; `false` on `[]` |
| `$present` | `{ name: { $present: true } }` | `false` for missing, `null`, `false`, `""`, `[]`, `{}` |
| Operators at the top level | `{ $eq: 5 }`, `{ $in: [1, 2] }` | apply to the record itself |

## Rejected by Mongory, accepted by MongoDB

| Feature | Example | MongoDB result |
|---|---|---|
| `$exists` with a non-boolean value | `{ a: { $exists: 1 } }` | treats the value as truthy or falsy; Mongory requires `true` or `false` |
| Unknown `$` operator inside a dotted key | `{ "age.$foo": 1 }` | treats `"$foo"` as a regular field name; Mongory expands it to `{ age: { $foo: 1 } }` and fails compilation |

## Not supported

- Operators outside the 18 built-ins (`$expr`, `$type`, `$mod`, `$text`, `$where`, geospatial, bitwise, array update operators) fail compilation, like any unknown `$` key.
- `$regex` is limited to the cross-engine subset in [README §3.4](../README.md#34-official-cross-engine-regex-subset-regex), and `$options` accepts only `i`, `m`, `s`.
- Records do not have to be documents. A non-object record (such as `null` or a number) never matches a field condition (including `$ne: null` and `$exists: false`), whereas operator conditions such as `{ $eq: 5 }` apply to the record itself and top-level `$not` / `$nor` negate their inner result as pure boolean logic.
