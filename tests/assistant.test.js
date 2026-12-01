import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROMPTS,
  INTENTS,
  normalize,
  editDistance,
  wordScore,
  matchIntent,
  answer,
  reply,
} from "../src/assistant.js";

const intentOf = (q) => matchIntent(q).intent;

test("each ready-made prompt goes to its own topic", () => {
  for (const [name, it] of Object.entries(INTENTS))
    if (it.prompt) assert.equal(intentOf(it.prompt), name, it.prompt);
  assert.equal(PROMPTS.length, 4);
});

test("Billing summary is about billing, not a summary of the call", () => {
  assert.equal(intentOf("Billing summary"), "billing");
  assert.equal(intentOf("summary of the bill"), "billing");
});

const CASES = {
  summary: [
    "summarize the call",
    "Summarise",
    "sumarize the cal",
    "sumary",
    "summery pls",
    "summrize",
    "recap",
    "give me a recap",
    "quick overview?",
    "what happened on this call",
    "SUMMARIZE THE CALL!!!",
    "can you sum up the call",
  ],
  next: [
    "suggest next steps",
    "next steps",
    "nxt steps",
    "nex step",
    "sugest next stpes",
    "what should I do next",
    "what should i do",
    "any recommendations?",
    "recomend something",
    "what now",
  ],
  verify: [
    "what needs verification?",
    "verify",
    "verfy",
    "verifcation",
    "what should I double check",
    "is she eligible",
    "is she eligable",
    "elegibility",
    "what do I need to confirm",
    "check requirements",
  ],
  billing: [
    "billing summary",
    "biling",
    "bilin summery",
    "whats the balance",
    "balanse",
    "how much does she owe",
    "how much is due",
    "payment status",
    "paymnet",
    "any charges?",
  ],
  clinical: [
    "what medications is she on",
    "medicaitons",
    "meds",
    "any allergies?",
    "alergies",
    "next appointment",
    "apointment",
    "prescriptions",
  ],
};

for (const [want, qs] of Object.entries(CASES))
  test(`questions about ${want} are understood despite spelling and wording`, () => {
    for (const q of qs) assert.equal(intentOf(q), want, `"${q}" -> ${JSON.stringify(matchIntent(q).scores)}`);
  });

test("unrelated text matches nothing, so the assistant offers the prompts", () => {
  for (const q of ["hello", "thanks", "the weather today", "asdfgh", "", "   ", "ok"]) {
    assert.equal(intentOf(q), null, q);
    const r = reply(q, { member: {} });
    assert.deepEqual(r.choices, PROMPTS, q);
  }
});

test("short words must match exactly", () => {
  assert.equal(wordScore("the", "due"), 0);
  assert.equal(wordScore("pay", "pay"), 1);
  assert.ok(wordScore("verif", "verify") > 0.8);
  assert.equal(editDistance("medicaiton", "medication"), 1);
});

test("normalize removes case, accents and punctuation", () => {
  assert.deepEqual(normalize("  Résumé, the CALL?! "), ["resume", "the", "call"]);
  assert.deepEqual(normalize("what's due"), ["whats", "due"]);
});

const maria = {
  id: "KP-1",
  due: 412.6,
  dd: "2026-11-05",
  meds: "Metformin 500 mg",
  al: "Penicillin",
  ap: "2026-11-12 Primary care follow-up",
};
const rows = [
  { id: "R1", name: "Payment plan", eligibility: "Balance over $100", url: "https://x" },
  { id: "R2", name: "Food bank", eligibility: "", url: "" },
];

test("answers use the member and suggestions on screen", () => {
  assert.equal(answer("summary", {}), "Look up a member first.");
  assert.match(answer("summary", { member: maria, suggestions: rows }), /Payment plan; Food bank/);
  assert.match(
    answer("summary", { member: maria, suggestions: rows, callInProgress: true }),
    /still in progress/,
  );
  assert.equal(answer("summary", { member: maria, suggestions: [] }), "Nothing in the transcript yet to summarize.");
  assert.match(answer("next", { member: maria, suggestions: rows }), /check eligibility, then review/);
  assert.match(answer("next", { member: maria, suggestions: rows }), /Food bank: no link available/);
  assert.match(answer("verify", { member: maria, suggestions: rows }), /Food bank: no eligibility note/);
  assert.match(answer("billing", { member: maria }), /\$412\.60 due 2026-11-05/);
  assert.equal(answer("billing", { member: { ...maria, due: 0 } }), "Recorded: no amount due.");
  assert.match(answer("clinical", { member: maria }), /Metformin 500 mg; allergies Penicillin/);
});

test("a misspelled question gets the same answer as the prompt", () => {
  const ctx = { member: maria, suggestions: rows };
  assert.deepEqual(reply("biling sumary", ctx), reply("Billing summary", ctx));
  assert.deepEqual(reply("verfy", ctx), reply("What needs verification?", ctx));
});
