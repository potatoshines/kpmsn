// Rebuilds src/data/recorded/index.json, the list of recorded runs the dropdown reads.
// Runs on `npm start` and in the Pages deploy, so a run file dropped into the folder just shows up.
// Invalid files are listed and left out; they never stop the site from starting or deploying.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildIndex, indexJson, memberOfFile } from "../src/recorded.js";

const dir = fileURLToPath(new URL("../src/data/recorded/", import.meta.url));
const entries = [],
  problems = [];
for (const file of readdirSync(dir).sort()) {
  if (!memberOfFile(file)) continue;
  try {
    entries.push({ file, raw: JSON.parse(readFileSync(dir + file, "utf8")) });
  } catch {
    problems.push(`${file}: not valid JSON.`);
  }
}
const r = buildIndex(entries);
problems.push(...r.problems);
writeFileSync(dir + "index.json", indexJson(r.index));
const n = Object.values(r.index.runs).reduce((a, l) => a + l.length, 0);
console.log(`Recorded runs: ${n} listed in src/data/recorded/index.json`);
for (const p of problems) console.warn("  skipped " + p);
