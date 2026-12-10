import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCatalog } from "../src/data/catalog.js";
import { addSuggestions, comparePriority } from "../src/suggest.js";

const catalog = buildCatalog(
  readFileSync(new URL("../src/data/kp_resource_opportunity_catalog.csv", import.meta.url), "utf8"),
);
const order = (sug) => Object.keys(sug).sort((a, b) => comparePriority(sug, a, b));
const item = (tag, turn, priority, score) => ({
  tag,
  source: "transcript",
  turn,
  evidence: "x",
  priority,
  score,
});

test("cards rank by the agent's score, highest first, whatever order they were raised in", () => {
  const sug = addSuggestions({}, catalog, [
    item("gym_membership", 2, "low", 2),
    item("food_assistance", 4, "medium", 5),
    item("utility_assistance", 5, "high", 9),
  ]);
  assert.deepEqual(order(sug), ["SOC-04", "SOC-02", "FIT-01"]);
  assert.equal(sug["SOC-04"].score, 9);
});

test("scores separate needs that share a level; equal scores keep call order", () => {
  const sug = addSuggestions({}, catalog, [
    item("food_assistance", 2, "high", 8),
    item("utility_assistance", 4, "high", 10),
    item("childcare_assistance", 6, "high", 8),
  ]);
  assert.deepEqual(order(sug), ["SOC-04", "SOC-02", "SOC-05"]);
});

test("a card keeps the highest score of its tags", () => {
  const sug = addSuggestions({}, catalog, [item("medical_bills", 2, "medium", 5)]);
  addSuggestions(sug, catalog, [item("payment_plans", 4, "high", 8)]);
  assert.equal(sug["FIN-08"].score, 8);
  assert.equal(sug["FIN-08"].pri, "high");
});

test("older runs rank by level; unrated cards sit after medium and before low", () => {
  const sug = addSuggestions({}, catalog, [
    item("gym_membership", 2, "low"),
    item("food_assistance", 4, "medium"),
    item("utility_assistance", 5, "high"),
  ]);
  addSuggestions(sug, catalog, [{ tag: "caregiver_support", source: "profile", evidence: "x" }]);
  assert.deepEqual(order(sug), ["SOC-04", "SOC-02", "CG-01", "FIT-01"]);
});
