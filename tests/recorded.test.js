import test from "node:test";
import assert from "node:assert/strict";
import { validateRun, buildRun, loadRun, runItems } from "../src/recorded.js";

const good = () => ({
  version: 1,
  member: "KP-1",
  recordedAt: "2026-11-18T17:02:11.000Z",
  model: "gemini-x",
  transcript: [
    ["Rep", "How can I help?"],
    ["Member", "I cannot afford this bill"],
    ["Rep", "Ok"],
    ["Member", "thanks"],
  ],
  tags: { 2: ["Payment Difficulty", "medical_bills"], 4: [] },
});
const err = (mut, re) => {
  const r = good();
  mut(r);
  const v = validateRun(r, "KP-1");
  assert.equal(v.ok, false);
  assert.match(v.error, re);
};

test("a good run is accepted and tags are normalized", () => {
  const v = validateRun(good(), "KP-1");
  assert.equal(v.ok, true);
  assert.deepEqual(v.run.tags[2], ["payment_difficulty", "medical_bills"]);
  assert.deepEqual(
    runItems(v.run, 2).map((x) => [x.tag, x.turn, x.source]),
    [
      ["payment_difficulty", 2, "transcript"],
      ["medical_bills", 2, "transcript"],
    ],
  );
  assert.equal(runItems(v.run, 2)[0].evidence, "I cannot afford this bill");
  assert.deepEqual(runItems(v.run, 4), []);
});

test("bad files are rejected with a clear reason", () => {
  assert.equal(validateRun(null, "KP-1").ok, false);
  assert.equal(validateRun([], "KP-1").ok, false);
  assert.equal(validateRun("x", "KP-1").ok, false);
  err((r) => (r.version = 2), /version/);
  err((r) => (r.member = "KP-2"), /KP-2/);
  err((r) => (r.transcript = []), /empty/);
  err((r) => (r.transcript = "x"), /empty/);
  err((r) => (r.transcript[0] = ["Bot", "hi"]), /Rep or Member/);
  err((r) => (r.transcript[0] = ["Rep", "  "]), /no text/);
  err((r) => (r.transcript[0] = ["Rep"]), /\[speaker, text\]/);
  err((r) => (r.transcript[0] = ["Rep", "x".repeat(601)]), /longer than/);
  err((r) => (r.transcript = Array.from({ length: 101 }, () => ["Rep", "x"])), /more than/);
  err((r) => (r.transcript = [["Rep", "only rep"]]), /no Member lines/);
  err((r) => delete r.tags, /tags are missing/);
  err((r) => (r.tags[1] = ["x"]), /not a Member line/);
  err((r) => (r.tags[9] = ["x"]), /not a Member line/);
  err((r) => (r.tags[2] = "x"), /short list/);
  err((r) => (r.tags[2] = [1]), /short list/);
  err((r) => delete r.tags[4], /no tag entry/);
  err((r) => (r.recordedAt = "yesterday"), /recordedAt/);
});

test("buildRun only produces complete files and round-trips through validateRun", () => {
  const g = good();
  const b = buildRun({
    member: "KP-1",
    transcript: g.transcript,
    tagsByTurn: { 2: ["medical_bills"], 4: [] },
    model: "m",
  });
  assert.equal(b.ok, true);
  assert.equal(validateRun(JSON.parse(b.json), "KP-1").ok, true);
  const missing = buildRun({ member: "KP-1", transcript: g.transcript, tagsByTurn: { 2: [] } });
  assert.equal(missing.ok, false);
});

test("loadRun: missing, broken, invalid, wrong member and unsafe ids", async () => {
  const res =
    (status, body, json = true) =>
    async () => ({
      ok: status === 200,
      status,
      json: json
        ? async () => body
        : async () => {
            throw new Error("bad");
          },
    });
  assert.equal((await loadRun("KP-1", res(200, good()))).ok, true);
  const miss = await loadRun("KP-1", res(404));
  assert.deepEqual([miss.ok, miss.missing], [false, true]);
  assert.match((await loadRun("KP-1", res(500))).error, /HTTP 500/);
  assert.match((await loadRun("KP-1", res(200, null, false))).error, /not valid JSON/);
  assert.match((await loadRun("KP-1", res(200, { ...good(), member: "KP-2" }))).error, /invalid/);
  assert.match(
    (
      await loadRun("KP-1", async () => {
        throw new Error("x");
      })
    ).error,
    /network/,
  );
  let asked = false;
  assert.equal((await loadRun("../secret", async () => (asked = true))).ok, false);
  assert.equal(asked, false);
});

test("variant names map to file names and back", async () => {
  const { slug, fileFor, memberOfFile, runLabel, MAIN_NAME } = await import("../src/recorded.js");
  assert.equal(slug("Unrelated call (negative)!"), "unrelated-call-negative");
  assert.equal(fileFor("KP-1", ""), "KP-1.json");
  assert.equal(fileFor("KP-1", "Member’s sample"), "KP-1.json");
  assert.equal(fileFor("KP-1", "Unrelated call"), "KP-1--unrelated-call.json");
  assert.equal(memberOfFile("KP-1--unrelated-call.json"), "KP-1");
  assert.equal(memberOfFile("KP-1.json"), "KP-1");
  assert.equal(memberOfFile("index.json"), null);
  assert.equal(memberOfFile("README.md"), null);
  assert.equal(memberOfFile("KP-1--Bad Name.json"), null);
  assert.equal(runLabel("KP-1.json", "ignored"), MAIN_NAME);
  assert.equal(runLabel("KP-1--unrelated-call.json"), "Unrelated call");
  assert.equal(
    runLabel("KP-1--unrelated-call.json", "Unrelated call (neg)"),
    "Unrelated call (neg)",
  );
});

test("buildRun names the file and buildIndex lists valid runs, main first", async () => {
  const { buildIndex } = await import("../src/recorded.js");
  const base = {
    member: "KP-1",
    transcript: good().transcript,
    tagsByTurn: good().tags,
    model: "m",
  };
  const main = buildRun(base),
    neg = buildRun({ ...base, name: "Unrelated call" });
  assert.equal(main.file, "KP-1.json");
  assert.equal(main.run.name, undefined);
  assert.equal(neg.file, "KP-1--unrelated-call.json");
  assert.equal(neg.run.name, "Unrelated call");
  const { index, problems } = buildIndex([
    { file: neg.file, raw: neg.run },
    { file: main.file, raw: main.run },
    { file: "KP-2.json", raw: { ...main.run } }, // member mismatch
    { file: "README.md", raw: {} },
  ]);
  assert.deepEqual(index.runs["KP-1"], [
    { file: "KP-1.json", name: "Member’s sample" },
    { file: "KP-1--unrelated-call.json", name: "Unrelated call" },
  ]);
  assert.equal(index.runs["KP-2"], undefined);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /KP-2\.json/);
});

test("loadRun loads a named variant and refuses another member's file", async () => {
  const run = buildRun({
    member: "KP-1",
    name: "Neg",
    transcript: good().transcript,
    tagsByTurn: good().tags,
  }).run;
  let asked = "";
  const fetchFn = async (u) => (
    (asked = String(u)),
    { ok: true, status: 200, json: async () => run }
  );
  const r = await loadRun("KP-1", "KP-1--neg.json", fetchFn);
  assert.equal(r.ok, true);
  assert.equal(r.run.file, "KP-1--neg.json");
  assert.equal(r.run.name, "Neg");
  assert.match(asked, /KP-1--neg\.json$/);
  assert.equal((await loadRun("KP-1", "KP-2.json", fetchFn)).ok, false);
  assert.equal((await loadRun("KP-1", "../x.json", fetchFn)).ok, false);
});

test("priority: saved with a run, checked on load, and attached on replay", async () => {
  const { buildRun, validateRun, runItems } = await import("../src/recorded.js");
  const r = buildRun({
    member: "KP-100234",
    name: "",
    transcript: [["Member", "I can't pay this bill and the pharmacy trips are hard"]],
    tagsByTurn: { 1: ["payment_difficulty", "home_delivery"] },
    priority: { payment_difficulty: "high", home_delivery: "low" },
    model: "m",
  });
  assert.equal(r.ok, true);
  const v = validateRun(JSON.parse(r.json), "KP-100234");
  assert.deepEqual(
    runItems(v.run, 1).map((x) => [x.tag, x.priority]),
    [
      ["payment_difficulty", "high"],
      ["home_delivery", "low"],
    ],
  );
  // Older runs have no priority: still valid, replayed unrated.
  const old = JSON.parse(r.json);
  delete old.priority;
  assert.equal(runItems(validateRun(old, "KP-100234").run, 1)[0].priority, "");
  // Bad values are dropped, a wrong shape is refused.
  assert.deepEqual(
    validateRun({ ...old, priority: { home_delivery: "urgent" } }, "KP-100234").run.priority,
    {},
  );
  assert.equal(validateRun({ ...old, priority: ["high"] }, "KP-100234").ok, false);
});

test("score: saved with a run, checked on load, and attached on replay", () => {
  const r = buildRun({
    member: "KP-100234",
    name: "",
    transcript: [["Member", "Power shutoff Friday, and is there a gym discount?"]],
    tagsByTurn: { 1: ["utility_assistance", "gym_membership"] },
    priority: { utility_assistance: "high", gym_membership: "low" },
    score: { utility_assistance: 9, gym_membership: 2 },
    model: "m",
  });
  assert.equal(r.ok, true);
  const v = validateRun(JSON.parse(r.json), "KP-100234");
  assert.deepEqual(
    runItems(v.run, 1).map((x) => [x.tag, x.score]),
    [
      ["utility_assistance", 9],
      ["gym_membership", 2],
    ],
  );
  const old = JSON.parse(r.json);
  delete old.score;
  assert.equal(
    runItems(validateRun(old, "KP-100234").run, 1)[0].score,
    null,
    "older runs: no score",
  );
  assert.deepEqual(
    validateRun({ ...old, score: { gym_membership: 0, utility_assistance: 7.5 } }, "KP-100234").run
      .score,
    {},
    "out of range or not whole: dropped",
  );
  assert.equal(validateRun({ ...old, score: [9] }, "KP-100234").ok, false);
});
