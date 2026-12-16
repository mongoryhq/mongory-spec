# Unified Explain & Trace Tree Schema

All Mongory implementations provide structured AST inspection (`explain_tree` / `explainTree` / `ExplainTree`) and per-record evaluation traces (`trace_tree` / `traceTree` / `TraceTree`).

This document defines the shared semantic schema across all five implementations (`mongory-core`, `mongory-go`, `mongory-js`, `mongory-py`, `mongory-rb`) while preserving each language's idiomatic naming style.

---

## 1. Idiomatic Naming Conventions

| Aspect | `mongory-js` & `mongory-go` (JSON) | `mongory-core`, `mongory-py`, `mongory-rb` |
|---|---|---|
| **`status` values** | `"pass"`, `"fail"`, `"skip"` (lowercase) | `"pass"`, `"fail"`, `"skip"` (lowercase) |
| **Multi-word field keys** | `camelCase` (`valueText`, `skippedCount`) | `snake_case` (`value_text`, `skipped_count`) |
| **Multi-word `kind` values** | `camelCase` (`elemMatch`) | `snake_case` (`elem_match`) |
| **Host struct/dict keys** | TS object keys `camelCase`; Go struct fields `PascalCase` with `camelCase` JSON tags | C table keys & Python dict keys `str` (`snake_case`); Ruby Hash keys `Symbol` (`snake_case`) |

---

## 2. `ExplainNode`

Represents a compiled matcher AST node in priority-sorted evaluation order.

| Field (camelCase / snake_case) | Type | Required | Description |
|---|---|---|---|
| `kind` | `string` | Yes | Semantic node category (see Section 4) |
| `label` | `string` | Yes | Human-readable single-line label for tree rendering (e.g. `Field("age")`, `$gte(18)`, `And`) |
| `priority` | `number` | Yes | Estimated evaluation cost used to order siblings (lower runs first) |
| `order` | `int` | No | 0-based execution order index within parent after priority sorting |
| `operator` | `string` | No | `$`-prefixed operator name for operator/custom nodes (e.g. `"$gte"`, `"$in"`, `"$regex"`) |
| `field` | `string` | No | Field segment or array index key for `"field"` nodes |
| `detail` | `string` | No | Optional static annotation |
| `children` | `ExplainNode[]` | Yes* | Child nodes in execution order (`[]` for leaf nodes; may be omitted when empty in Go JSON via `omitempty`) |

---

## 3. `TraceNode`

Extends `ExplainNode` with runtime evaluation outcomes for a single record.

| Field (camelCase / snake_case) | Type | Required | Description |
|---|---|---|---|
| *(all `ExplainNode` fields)* | — | — | Same meaning; `children` contains `TraceNode[]` |
| `status` | `"pass" \| "fail" \| "skip"` | Yes | Lowercase outcome of evaluating this node |
| `value` | `any` (JSON-safe) | No | Bounded, cycle-safe, JSON-serializable snapshot of the evaluated record value (omitted on `"skip"`) |
| `valueText` / `value_text` | `string` | No | Formatted display string of the evaluated value (e.g. `"25"`, `"<missing>"`) |
| `exists` | `boolean` | No | `false` when the looked-up field/value was `MISSING`; `true` when present (including explicit `null`) |
| `index` | `int` | No | 0-based array element index for `"element"` nodes |
| `skippedCount` / `skipped_count` | `int` | No | Count of skipped sibling branches/elements for `"skip"` summary nodes |
| `detail` | `string` | No | Reason tag such as `"short-circuited"`, `"non-container"`, `"non-array"`, `"empty-array"` |

---

## 4. Standard `kind` Values

| Category | `camelCase` (`js`, `go`) | `snake_case` (`core`, `py`, `rb`) | Notes |
|---|---|---|---|
| Logical | `"and"`, `"or"`, `"nor"`, `"not"` | `"and"`, `"or"`, `"nor"`, `"not"` | Composite boolean combinators |
| Field lookup | `"field"` | `"field"` | Carries `field` segment name |
| Array operators | `"elemMatch"`, `"every"`, `"size"` | `"elem_match"`, `"every"`, `"size"` | Array container operators |
| Built-in leaf operator | `"operator"` | `"operator"` | Carries `operator` (e.g. `"$eq"`, `"$gte"`, `"$in"`, `"$exists"`, `"$regex"`) |
| Custom operator | `"custom"` | `"custom"` | User-registered `$` operator; carries `operator` |
| Trace-only element | `"element"` | `"element"` | Per-element evaluation inside `$elemMatch` / `$every` (carries `index`) |
| Trace-only skip | `"skip"` | `"skip"` | Summarized short-circuited branches/elements (carries `skippedCount` / `skipped_count`) |

---

## 5. Short-Circuiting Representation

Implementations may represent short-circuited sibling branches/elements in either of two valid ways, both using `status: "skip"`:

1. **Recursive skip subtree**: Emit unevaluated child AST nodes with `status: "skip"` and `detail: "short-circuited"` (preferred for visual debuggers like the Playground).
2. **Summary skip node**: Emit a single trailing child with `kind: "skip"`, `status: "skip"`, and `skippedCount` / `skipped_count: N`.
