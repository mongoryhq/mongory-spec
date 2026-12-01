r"""Usage: classify.py <cases.ndjson> <mongory results> <mongo results> [--show N]

Explains every case where a Mongory engine and MongoDB disagree, using the
rules in docs/mongodb-differences.md. A case is "classified" when at least
one documented difference applies to its condition and record; the rest are
printed for review and make the script exit 1. Records MongoDB cannot store
(result S) are skipped.

The rules are a machine-readable form of docs/mongodb-differences.md: keep
them in sync when that page changes. Tags and the rows they stand for:

  nested-object-path          A nested object is a path, not an exact document
  shared-prefix               Dotted keys with a shared prefix match the same element
  several-operators-on-array  Several comparisons on an array field hold for one element
  object-equality             Object equality ignores key order
  negative-index              Negative indexes count from the end of an array
  index-on-array-of-documents Numeric path segments only index arrays
  out-of-bounds-index-null    Out-of-bounds or non-object array indexing counts as missing, missing equals null
  empty-elem-match            Empty $elemMatch matches scalar elements
  dotted-operator             Dotted keys expand operator segments too
  negation-through-array      Other negations through an array apply per element
  range-on-non-orderable      Range operators only compare orderable values
  escaped-dot                 `\.` in a key is a literal dot
  mongodb-rejects             Accepted by Mongory, rejected by MongoDB
  operator-on-root            Operators at the top level apply to the record itself
  exists-needs-boolean        Rejected by Mongory, accepted by MongoDB: $exists needs a boolean
  dotted-unknown-operator     Rejected by Mongory, accepted by MongoDB: unknown "$" inside dotted key
  unsupported-regex-option    Rejected by Mongory, accepted by MongoDB: unsupported $options flag
"""
import json
import re
import sys
from collections import Counter, defaultdict

COMPARE = {"$gt", "$gte", "$lt", "$lte"}
NEGATIONS = {"$ne", "$nin", "$not"}
LOGICAL = {"$and", "$or", "$nor"}
MONGORY_ONLY = {"$every", "$present"}
KNOWN_DOLLAR_KEYS = COMPARE | NEGATIONS | LOGICAL | MONGORY_ONLY | {
    "$eq", "$in", "$exists", "$elemMatch", "$size", "$regex", "$options"
}
INDEX = re.compile(r"^-?\d+$")
# Tags that explain a compile error on one side only.
MONGODB_ERROR_TAGS = {"mongodb-rejects", "operator-on-root"}
MONGORY_ERROR_TAGS = {"exists-needs-boolean", "dotted-unknown-operator", "unsupported-regex-option"}


def split_path(key):
    """Split a field key on unescaped dots; True as second value when it uses `\\.`."""
    return [p.replace("\\.", ".") for p in re.split(r"(?<!\\)\.", key)], "\\." in key


def resolve(record, segments):
    """Values reached along a path, following MongoDB-style array traversal one level deep.

    Returns (values, crossed_array, index_on_docs, index_oob).
    """
    values = [record]
    crossed = index_on_docs = oob = False
    for i, seg in enumerate(segments):
        nxt = []
        for v in values:
            if isinstance(v, list):
                if i > 0:
                    crossed = True
                if INDEX.match(seg):
                    idx = int(seg)
                    if any(isinstance(e, dict) for e in v):
                        index_on_docs = True
                    if -len(v) <= idx < len(v):
                        elem = v[idx]
                        nxt.append(elem)
                        if i < len(segments) - 1 and not isinstance(elem, (dict, list)):
                            oob = True
                    else:
                        oob = True
                for e in v:
                    if isinstance(e, dict) and seg in e:
                        nxt.append(e[seg])
            elif isinstance(v, dict) and seg in v:
                nxt.append(v[seg])
        values = nxt
    return values, crossed, index_on_docs, oob


class Collector:
    def __init__(self, record):
        self.record = record
        self.tags = set()

    def add(self, tag):
        self.tags.add(tag)

    def document(self, cond, record, depth):
        if not isinstance(cond, dict):
            return
        roots = []
        for key, value in cond.items():
            if key in LOGICAL:
                if not isinstance(value, list) or not value:
                    self.add("mongodb-rejects")
                    continue
                for sub in value:
                    self.document(sub, record, depth)
            elif key == "$not":
                self.add("mongodb-rejects")  # top-level $not
                self.document(value, record, depth)
            elif key.startswith("$"):
                if depth == 0:
                    self.add("operator-on-root")
                self.field([], value, record)
            else:
                segs, escaped = split_path(key)
                if escaped:
                    self.add("escaped-dot")
                roots.append(segs[0])
                self.field(segs, value, record)
        if len(roots) != len(set(roots)):
            self.add("shared-prefix")

    def field(self, segs, value, record):
        values, crossed, index_on_docs, oob = resolve(record, segs)
        numeric = [s for s in segs if INDEX.match(s)]
        if any(s.startswith("-") for s in numeric):
            self.add("negative-index")
        if numeric and index_on_docs:
            self.add("index-on-array-of-documents")
        if not isinstance(value, dict):
            if value is None and oob:
                self.add("out-of-bounds-index-null")
            if _has_object(value):
                self.add("object-equality")
            return
        ops = [k for k in value if k.startswith("$")]
        subfields = [k for k in value if not k.startswith("$")]
        if subfields:
            self.add("nested-object-path")
            for k in subfields:
                sub, escaped = split_path(k)
                if escaped:
                    self.add("escaped-dot")
                self.field(segs + sub, value[k], record)
        reached_array = any(isinstance(v, list) for v in values)
        comparisons = [k for k in ops if k in COMPARE or k in {"$eq", "$ne", "$regex", "$in", "$nin"}]
        if len(comparisons) >= 2 and (reached_array or crossed):
            self.add("several-operators-on-array")
        for op in ops:
            arg = value[op]
            if op in MONGORY_ONLY:
                self.add("mongodb-rejects")
            elif op in LOGICAL:
                self.add("mongodb-rejects")  # field-level logical operator
            elif op == "$size" and not (isinstance(arg, int) and not isinstance(arg, bool) and arg >= 0):
                self.add("mongodb-rejects")
            elif op == "$exists" and not isinstance(arg, bool):
                self.add("exists-needs-boolean")
            elif op == "$not" and not isinstance(arg, dict):
                self.add("mongodb-rejects")
            elif op in COMPARE and (arg is None or isinstance(arg, (bool, list, dict))):
                self.add("range-on-non-orderable")
            elif op in COMPARE and any(v is None or isinstance(v, bool) for v in values):
                self.add("range-on-non-orderable")
            if op in ("$eq", "$ne", "$in", "$nin") and _has_object(arg):
                self.add("object-equality")
            if op in NEGATIONS or (op == "$exists" and arg is False):
                null_negation = (op == "$ne" and arg is None) or (
                    op == "$nin" and isinstance(arg, list) and None in arg
                )
                if not null_negation and (crossed or len(segs) > 1 and _array_along(record, segs)):
                    self.add("negation-through-array")
            if (op in ("$eq", "$in") and (arg is None or isinstance(arg, list) and None in arg)) and oob:
                self.add("out-of-bounds-index-null")
            if op in ("$ne", "$nin") and oob:
                self.add("out-of-bounds-index-null")
            if op == "$elemMatch" and isinstance(arg, dict):
                if not arg:
                    if any(
                        isinstance(v, list) and any(not isinstance(e, (dict, list)) for e in v)
                        for v in values
                    ):
                        self.add("empty-elem-match")
                elif _has_fields(arg):
                    for v in values:
                        for e in v if isinstance(v, list) else []:
                            self.document(arg, e, 1)
            if op == "$not" and isinstance(arg, dict):
                self.field(segs, arg, record)


def syntax_tags(cond, context="doc"):
    """Record-independent tags: syntax one side rejects. context is doc, field, or elem."""
    tags = set()
    if not isinstance(cond, dict):
        return tags
    for key, value in cond.items():
        if key in LOGICAL:
            if context == "field" or not isinstance(value, list) or not value:
                tags.add("mongodb-rejects")
            for sub in value if isinstance(value, list) else []:
                tags |= syntax_tags(sub, "doc")
        elif key == "$not":
            if context == "doc":
                tags.add("mongodb-rejects")  # top-level $not
                tags |= syntax_tags(value, "doc")
            elif not isinstance(value, dict) or not value or any(not k.startswith("$") for k in value):
                tags.add("mongodb-rejects")
                tags |= syntax_tags(value, "doc")
            else:
                tags |= syntax_tags(value, "field")
        elif key in MONGORY_ONLY:
            tags.add("mongodb-rejects")
            tags |= syntax_tags(value, "elem")
        elif key == "$size":
            ok = isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 and float(value).is_integer()
            if not ok:
                tags.add("mongodb-rejects")
        elif key == "$exists":
            if not isinstance(value, bool):
                tags.add("exists-needs-boolean")
        elif key == "$options":
            if not isinstance(value, str) or any(ch not in "ims" for ch in value):
                tags.add("unsupported-regex-option")
        elif key == "$elemMatch":
            tags |= syntax_tags(value, "elem")
        elif key.startswith("$"):
            if context == "doc":
                tags.add("operator-on-root")
        else:
            segs, _ = split_path(key)
            for seg in segs[1:]:
                if seg.startswith("$"):
                    if seg not in KNOWN_DOLLAR_KEYS:
                        tags.add("dotted-unknown-operator")
                    else:
                        tags.add("dotted-operator")
            if isinstance(value, dict):
                tags |= syntax_tags(value, "field" if any(k.startswith("$") for k in value) else "doc")
    return tags


def _has_object(v):
    return isinstance(v, dict) or isinstance(v, list) and any(isinstance(e, (dict, list)) for e in v)


def _has_fields(cond):
    return any(not k.startswith("$") for k in cond)


def _array_along(record, segs):
    return resolve(record, segs)[1] or any(
        isinstance(v, list) for v in resolve(record, segs[:-1])[0]
    )


def load(path):
    with open(path, encoding="utf-8") as f:
        return dict(line.rstrip("\n").split("\t") for line in f if line.strip())


def main():
    args = sys.argv[1:]
    show = 3
    if "--show" in args:
        i = args.index("--show")
        show = int(args[i + 1])
        del args[i : i + 2]
    cases_path, mory_path, mongo_path = args
    mory, mongo = load(mory_path), load(mongo_path)
    with open(cases_path, encoding="utf-8") as f:
        cases = [json.loads(line) for line in f if line.strip()]

    same = skipped = 0
    by_tag = Counter()
    unexplained = defaultdict(list)
    for case in cases:
        key = str(case["id"])
        a, b = mory[key], mongo[key]
        if b == "S":
            skipped += 1
            continue
        if a == b:
            same += 1
            continue
        c = Collector(case["record"])
        c.document(case["condition"], case["record"], 0)
        tags = set(c.tags) | syntax_tags(case["condition"])
        if b == "E":
            tags &= MONGODB_ERROR_TAGS
        elif a == "E":
            tags &= MONGORY_ERROR_TAGS
        else:
            tags -= MONGODB_ERROR_TAGS | MONGORY_ERROR_TAGS
        if tags:
            for t in tags:
                by_tag[t] += 1
        else:
            unexplained[f"mongory={a} mongodb={b}"].append(case)

    total = len(cases)
    n_unexplained = sum(len(v) for v in unexplained.values())
    print(
        f"{cases_path}: total={total} same={same} skipped={skipped} "
        f"classified={total - same - skipped - n_unexplained} unexplained={n_unexplained}"
    )
    for tag, n in by_tag.most_common():
        print(f"  {tag}: {n}")
    for pattern, items in sorted(unexplained.items(), key=lambda kv: -len(kv[1])):
        print(f"  UNEXPLAINED [{len(items)}] {pattern}")
        for case in items[:show]:
            cond = json.dumps(case["condition"], ensure_ascii=False)
            rec = json.dumps(case["record"], ensure_ascii=False)
            print(f"      #{case['id']} cond={cond} rec={rec}")
    return 1 if unexplained else 0


if __name__ == "__main__":
    sys.exit(main())
