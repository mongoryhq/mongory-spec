// Usage: node js.mjs <mongory-js dir> <cases.ndjson>; prints "id<TAB>T|F|E" per line.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [jsDir, casesPath] = process.argv.slice(2);
const { compileMatcher } = await import(pathToFileURL(path.join(jsDir, "dist/esm/index.js")).href);

const out = [];
for (const line of fs.readFileSync(casesPath, "utf8").trim().split("\n")) {
  const { id, condition, record } = JSON.parse(line);
  let result;
  try {
    result = compileMatcher(condition).match(record) ? "T" : "F";
  } catch {
    result = "E";
  }
  out.push(`${id}\t${result}`);
}
process.stdout.write(out.join("\n") + "\n");
