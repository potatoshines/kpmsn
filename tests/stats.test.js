import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStats } from "../src/stats.js";
import { buildCatalog } from "../src/data/catalog.js";

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};
const catalog = buildCatalog(
  readFileSync(new URL("../src/data/kp_resource_opportunity_catalog.csv", import.meta.url), "utf8"),
);

test("every resource has plausible demo numbers (dismissed below suggested)", () => {
  for (const r of catalog.rows) {
    assert.ok(r.uses.suggested > 0, r.id);
    assert.ok(r.uses.dismissed < r.uses.suggested, r.id);
  }
});

test("this session's calls are added on top and survive a reload in the same session", () => {
  const store = memStore(),
    row = catalog.get("FIN-01");
  const a = createStats({ store });
  a.hit("FIN-01", "suggested");
  a.hit("FIN-01", "suggested");
  a.hit("FIN-01", "dismissed");
  assert.deepEqual(a.get(row), {
    suggested: row.uses.suggested + 2,
    dismissed: row.uses.dismissed + 1,
  });
  // A page reload in the same tab reads the same session store.
  assert.deepEqual(createStats({ store }).get(row), a.get(row));
  // A new session starts again from the made-up numbers.
  assert.deepEqual(createStats({ store: memStore() }).get(row), row.uses);
});

test("blocked storage still counts for the page", () => {
  const bad = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  };
  const s = createStats({ store: bad });
  s.hit("X-1", "suggested");
  assert.deepEqual(s.get({ id: "X-1" }), { suggested: 1, dismissed: 0 });
});
