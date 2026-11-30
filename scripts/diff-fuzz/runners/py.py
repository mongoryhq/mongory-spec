"""Usage: python py.py <mongory-py dir> <cases.ndjson>; prints "id<TAB>T|F|E" per line."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "src"))
import mongory  # noqa: E402

with open(sys.argv[2], encoding="utf-8") as f:
    for line in f:
        row = json.loads(line)
        try:
            result = "T" if mongory.compile(row["condition"]).match(row["record"]) else "F"
        except Exception:
            result = "E"
        print(f"{row['id']}\t{result}")
