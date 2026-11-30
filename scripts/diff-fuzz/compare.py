"""Usage: compare.py <cases.ndjson> <engine>=<results.txt>...

Prints how many cases every engine agrees on, groups disagreements by result
pattern with a few examples, and exits 1 when any engine disagrees.
"""
import json
import sys
from collections import defaultdict


def load(path):
    with open(path, encoding="utf-8") as f:
        return dict(line.rstrip("\n").split("\t") for line in f if line.strip())


def main():
    cases_path, specs = sys.argv[1], sys.argv[2:]
    results = {name: load(path) for name, path in (s.split("=", 1) for s in specs)}
    with open(cases_path, encoding="utf-8") as f:
        cases = [json.loads(line) for line in f if line.strip()]

    patterns = defaultdict(list)
    counts = defaultdict(int)
    for case in cases:
        key = str(case["id"])
        values = {name: res.get(key, "?") for name, res in results.items()}
        if len(set(values.values())) == 1:
            counts[next(iter(values.values()))] += 1
        else:
            patterns[" ".join(f"{n}={v}" for n, v in values.items())].append(case)

    agree = sum(counts.values())
    dist = " ".join(f"{k}={counts[k]}" for k in sorted(counts))
    print(f"{cases_path}: total={len(cases)} agree={agree} ({dist}) diff={len(cases) - agree}")
    for pattern, items in sorted(patterns.items(), key=lambda kv: -len(kv[1])):
        print(f"  [{len(items)}] {pattern}")
        for case in items[:3]:
            cond = json.dumps(case["condition"], ensure_ascii=False)
            rec = json.dumps(case["record"], ensure_ascii=False)
            print(f"      #{case['id']} cond={cond} rec={rec}")
    return 1 if patterns else 0


if __name__ == "__main__":
    sys.exit(main())
