// The eval list (tests/evals.js) stays in step with the transcripts, members and catalog. Free: it
// checks the definitions only. Scoring the agent's runs is `npm run evals` (see that file).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { EVALS } from "./evals.js";
import { M } from "../src/data/members.js";
import { buildCatalog } from "../src/data/catalog.js";
import { fileFor } from "../src/recorded.js";

const catalog = buildCatalog(
  readFileSync(new URL("../src/data/kp_resource_opportunity_catalog.csv", import.meta.url), "utf8"),
);
const ids = (ev) => [
  ...(ev.must || []),
  ...(ev.mustAny || []).flat(),
  ...(ev.mustNot || []),
  ...(ev.watch || []),
  ...(ev.flagged || []),
  ...(ev.linkRemoved || []),
  ...(ev.order || []),
  ...Object.keys(ev.priority || {}),
];

test("every eval names a transcript, a known member and real catalog resources", () => {
  const seen = new Set();
  for (const ev of EVALS) {
    assert.ok(!seen.has(ev.id), `${ev.id} is listed twice`);
    seen.add(ev.id);
    assert.ok(
      existsSync(new URL(`./transcripts/${ev.file}.txt`, import.meta.url)),
      `${ev.id}: no ${ev.file}.txt`,
    );
    assert.ok(
      M.some((m) => m.id === ev.file.split("--")[0]),
      `${ev.id}: unknown member`,
    );
    assert.equal(
      !!ev.name,
      ev.file.includes("--"),
      `${ev.id}: a variant needs a name, a sample none`,
    );
    // A run is saved under a file named from its name (src/recorded.js): it must be the transcript's.
    assert.equal(
      fileFor(ev.file.split("--")[0], ev.name),
      `${ev.file}.json`,
      `${ev.id}: name saves elsewhere`,
    );
    for (const id of ids(ev)) assert.ok(catalog.get(id), `${ev.id}: ${id} is not in the catalog`);
  }
});

test("every transcript in tests/transcripts is an eval", () => {
  const files = readdirSync(new URL("./transcripts/", import.meta.url))
    .filter((f) => f.endsWith(".txt"))
    .map((f) => f.slice(0, -4));
  for (const f of files)
    assert.ok(
      EVALS.some((e) => e.file === f),
      `${f}.txt is in no eval`,
    );
});
