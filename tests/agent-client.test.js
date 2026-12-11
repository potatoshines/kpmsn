import test from "node:test";
import assert from "node:assert/strict";
import { createAgent, redact, isFiller } from "../src/agent-client.js";
import { M } from "../src/data/members.js";

const maria = M[0];
const cfg = {
  url: "https://agent.example/",
  timeoutMs: 200,
  maxCalls: 3,
  contextLines: 2,
};
const mk = (o = {}) => createAgent({ cfg, getCode: () => "code1", ...o });
const lines = [
  ["Rep", "How can I help?"],
  ["Member", "Hi, this is Maria Alvarez, my number is 555-010-2231."],
  ["Member", "I cannot afford this bill"],
];
const ok = (items) => async () => ({ ok: true, json: async () => ({ items }) });

test("no url configured: keyword rules answer, no network call", async () => {
  let hit = 0;
  const a = createAgent({
    cfg: { ...cfg, url: "" },
    getCode: () => "code1",
    fetchFn: async () => (hit++, ok([])()),
  });
  const r = await a.tagMemberLine(lines, 3, maria);
  assert.equal(r.mode, "rules");
  assert.ok(r.items.some((x) => x.tag === "payment_difficulty"));
  assert.equal(hit, 0);
});

test("agent answer: only tags for the new line, normalized, de-duplicated, with the real line as evidence", async () => {
  let sent;
  const a = mk({
    fetchFn: async (url, o) => {
      sent = { url, o, body: JSON.parse(o.body) };
      return ok([
        { tag: "Payment Difficulty", source: "transcript", turn: 3, evidence: "x" },
        { tag: "payment_difficulty", source: "transcript", turn: 3, evidence: "x" },
        { tag: "medical_bills", source: "transcript", evidence: "x" },
        { tag: "food_insecurity", source: "transcript", turn: 2, evidence: "x" },
      ])();
    },
  });
  const r = await a.tagMemberLine(lines, 3, maria);
  assert.equal(r.mode, "agent");
  assert.deepEqual(
    r.items.map((x) => x.tag),
    ["payment_difficulty", "medical_bills"],
  );
  assert.ok(
    r.items.every((x) => x.source === "transcript" && x.turn === 3 && x.evidence === lines[2][1]),
  );
  assert.equal(sent.url, "https://agent.example/tag");
  assert.equal(sent.o.headers["x-admin-code"], "code1");
  assert.deepEqual(
    sent.body.transcript.map((t) => t.turn),
    [1, 2, 3],
  );
  assert.equal(sent.body.transcript[0].speaker, "representative");
});

test("identifiers are removed before anything is sent", async () => {
  let body;
  const a = mk({ fetchFn: async (u, o) => ((body = o.body), ok([])()) });
  await a.tagMemberLine(lines, 3, maria);
  for (const s of ["Maria", "Alvarez", "555-010-2231", "KP-100234"])
    assert.ok(!body.includes(s), s);
  assert.ok(body.includes("[removed]"));
  assert.equal(
    redact("call me at (626) 555-1234 or a.b@mail.com", null),
    "call me at [removed] or [removed]",
  );
});

test("failures fall back to the keyword rules and never throw", async () => {
  const bad = [
    async () => ({ ok: false, status: 502, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => ({ nope: 1 }) }),
    async () => ({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    }),
    async () => {
      throw new TypeError("network");
    },
    (u, o) =>
      new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted")))),
  ];
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const f of bad) {
      const r = await mk({ fetchFn: f }).tagMemberLine(lines, 3, maria);
      assert.equal(r.mode, "fallback");
      assert.ok(r.items.some((x) => x.tag === "payment_difficulty"));
    }
  } finally {
    console.warn = warn;
  }
});

test("the same line is only sent once; the call cap switches to keyword rules", async () => {
  let n = 0;
  const a = mk({
    fetchFn: async () => (n++, ok([{ tag: "medical_bills", turn: 3 }])()),
  });
  await a.tagMemberLine(lines, 3, maria);
  const again = await a.tagMemberLine(lines, 3, maria);
  assert.equal(n, 1);
  assert.equal(again.mode, "agent");
  again.items[0].tag = "changed"; // callers cannot corrupt the cache
  assert.equal((await a.tagMemberLine(lines, 3, maria)).items[0].tag, "medical_bills");
  for (let k = 0; k < 6; k++) await a.tagMemberLine([["Member", "line " + k]], k + 10, maria);
  assert.equal(n, 3);
  assert.equal((await a.tagMemberLine([["Member", "one more bill"]], 99, maria)).mode, "fallback");
});

test("no admin code: nothing is ever sent, even with a URL configured", async () => {
  let hit = 0;
  const a = createAgent({ cfg, getCode: () => "", fetchFn: async () => (hit++, ok([])()) });
  assert.equal(a.enabled, false);
  assert.equal((await a.tagMemberLine(lines, 3, maria)).mode, "rules");
  assert.equal(hit, 0);
});

test("the server refusing the code or the daily limit is reported, not hidden", async () => {
  const st = (status) => async () => ({ ok: false, status, json: async () => ({}) });
  const r1 = await mk({ fetchFn: st(401) }).tagMemberLine(lines, 3, maria);
  assert.deepEqual([r1.mode, r1.reason], ["fallback", "unauthorized"]);
  const r2 = await mk({ fetchFn: st(429) }).tagMemberLine(lines, 3, maria);
  assert.deepEqual([r2.mode, r2.reason], ["fallback", "limit"]);
  const r3 = await mk({ fetchFn: st(500) }).tagMemberLine(lines, 3, maria);
  assert.equal(r3.reason, "error");
});

test("verify: accepts the right code, explains the wrong ones, and reads the budget", async () => {
  const res =
    (status, body = {}) =>
    async () => ({ ok: status === 200, status, json: async () => body });
  const a = mk({ fetchFn: res(200, { ok: true, remaining: 290, limit: 300, model: "gem" }) });
  const r = await a.verify(" code1 ");
  assert.equal(r.ok, true);
  assert.deepEqual(a.budget, { remaining: 290, limit: 300, model: "gem" });
  for (const [status, reason] of [
    [401, "wrong"],
    [429, "locked"],
    [503, "unconfigured"],
    [500, "network"],
  ])
    assert.equal((await mk({ fetchFn: res(status) }).verify("x")).reason, reason);
  assert.equal((await mk({ fetchFn: res(200) }).verify("  ")).reason, "wrong");
  assert.equal(
    (
      await mk({
        fetchFn: async () => {
          throw new Error("down");
        },
      }).verify("x")
    ).reason,
    "network",
  );
  assert.equal((await createAgent({ cfg: { ...cfg, url: "" } }).verify("x")).reason, "no_url");
});

test("the agent's reply updates the remaining-call budget", async () => {
  const a = mk({
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ items: [], remaining: 41, limit: 50, model: "m" }),
    }),
  });
  await a.tagMemberLine(lines, 3, maria);
  assert.equal(a.budget.remaining, 41);
});

test("tagTurns: one call for several Member lines, tags placed on their own line", async () => {
  let body,
    n = 0;
  const call = [
    ["Rep", "How can I help?"],
    ["Member", "I cannot afford this bill"],
    ["Rep", "I see."],
    ["Member", "And I have no ride to the clinic"],
    ["Member", "My wife's stroke has worn me out"],
  ];
  const a = mk({
    fetchFn: async (u, o) => (
      n++,
      (body = JSON.parse(o.body)),
      {
        ok: true,
        json: async () => ({
          items: [
            { tag: "payment_difficulty", turn: 2, evidence: "x", priority: "high", score: 9 },
            { tag: "transportation", turn: 4, evidence: "x", score: 11 }, // out of range: no score
            { tag: "caregiver_burnout", turn: 5, evidence: "x" },
            { tag: "medical_bills", turn: 1, evidence: "x" }, // a context line: dropped
            { tag: "food_insecurity", evidence: "x" }, // no turn with several lines: dropped
          ],
          usage: { in: 950, out: 30, cached: 0 },
        }),
      }
    ),
  });
  const r = await a.tagTurns(call, [2, 4, 5], maria);
  assert.equal(n, 1);
  assert.deepEqual(body.tag_turns, [2, 4, 5]);
  assert.deepEqual(
    body.transcript.map((t) => t.turn),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    r.items.map((x) => [x.turn, x.tag]),
    [
      [2, "payment_difficulty"],
      [4, "transportation"],
      [5, "caregiver_burnout"],
    ],
  );
  assert.equal(r.items[2].evidence, call[4][1]);
  assert.deepEqual(
    r.items.map((x) => x.priority),
    ["high", "", ""],
  );
  assert.deepEqual(
    r.items.map((x) => x.score),
    [9, null, null],
  );
  assert.deepEqual(a.tokens, { in: 950, out: 30, cached: 0, calls: 1 });
  assert.equal(a.batchLines, 1); // not set: one line per call
  assert.equal(createAgent({ cfg: { ...cfg, batchLines: 3 }, getCode: () => "c" }).batchLines, 3);
  assert.equal(createAgent({ cfg, getCode: () => "" }).batchLines, 1); // keyword rules: no batching
});

test("tagTurns falls back to keyword rules per line", async () => {
  const a = createAgent({ cfg: { ...cfg, url: "" } });
  const r = await a.tagTurns(
    [
      ["Member", "hello"],
      ["Member", "I cannot afford this bill"],
    ],
    [1, 2],
  );
  assert.equal(r.mode, "rules");
  assert.ok(r.items.every((x) => x.turn === 2));
});

test("isFiller: pleasantries only, never answers or needs", () => {
  for (const t of ["Okay, thanks!", "Thank you so much, bye.", "Have a great day", "mhm"])
    assert.equal(isFiller(t), true, t);
  for (const t of [
    "Yes",
    "No.",
    "Not really",
    "Okay, I can't pay the bill",
    "Thanks, but I'm scared",
  ])
    assert.equal(isFiller(t), false, t);
});

test("redact: the member's details as people say them, and emails before names", async () => {
  const { M } = await import("../src/data/members.js");
  const maria = M.find((m) => m.id === "KP-100234");
  const said = [
    "Sure, it's Maria Alvarez, member ID KP-100234, or just 100234.",
    "April 12, 1978, or 12th of April 1978, or 4/12/78.",
    "My email is maria.alvarez@example.com and my cell is 555-010-2231.",
    "We live at 22 Elm Street in Pasadena.",
  ].map((t) => redact(t, maria));
  for (const leak of [
    "Maria",
    "Alvarez",
    "100234",
    "April",
    "1978",
    "4/12",
    "example.com",
    "2231",
    "Elm",
    "Pasadena",
  ])
    assert.ok(!said.join(" ").includes(leak), `${leak} leaked: ${said.join(" | ")}`);
  // What the agent needs stays: other dates and amounts.
  assert.equal(
    redact("Shutoff on the 18th, bill is $412.", maria),
    "Shutoff on the 18th, bill is $412.",
  );
});

test("known needs: sent with the batch, this batch's needs returned, cache keyed on them", async () => {
  const bodies = [];
  const a = mk({
    fetchFn: async (u, o) => (
      bodies.push(JSON.parse(o.body)),
      {
        ok: true,
        json: async () => ({
          items: [
            { tag: "utility_assistance", turn: 2, evidence: "x", priority: "high", score: 9 },
          ],
          needs: [
            { need: "help paying an electric bill", turn: 2 },
            { need: "from a context line", turn: 1 }, // not asked about: not returned
            { need: "  ", turn: 2 }, // empty: not returned
          ],
        }),
      }
    ),
  });
  const call = [
    ["Rep", "Hi"],
    ["Member", "They will shut off my power Friday."],
  ];
  const known = [
    "help paying an electric bill",
    "help paying an electric bill",
    "Maria Alvarez needs food",
  ];
  const r = await a.tagTurns(call, [2], maria, known);
  assert.deepEqual(r.needs, ["help paying an electric bill"]);
  assert.deepEqual(bodies[0].known_needs, ["help paying an electric bill", "[removed] needs food"]);
  assert.ok(!("profile" in bodies[0]));
  await a.tagTurns(call, [2], maria, known); // same input: cached, no new request
  assert.equal(bodies.length, 1);
  await a.tagTurns(call, [2], maria, []); // different known needs: asked again
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].known_needs, []);
  const many = Array.from({ length: 40 }, (_, k) => `need ${k}`);
  await a.tagTurns(call, [2], maria, many);
  assert.equal(bodies[2].known_needs.length, 20, "only the 20 most recent");
  assert.equal(bodies[2].known_needs[19], "need 39");
});
