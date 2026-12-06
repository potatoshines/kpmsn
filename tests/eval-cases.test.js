// Evaluation cases (tests/transcripts/*.txt) run through the keyword rules against the real catalog.
// The keyword rules are deterministic, so these check the parts of each case the site itself decides:
// matching, abstaining, record conflicts and link handling. The agent's own tagging is checked by
// replaying or live-running the same transcripts from the admin console (see tests/transcripts/README.md).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCatalog, matchTags } from "../src/data/catalog.js";
import { tagText, tagProfile, conflicts } from "../src/data/tag-rules.js";
import { cardParts, isFlagged, linkProblem } from "../src/card.js";
import { M } from "../src/data/members.js";

const catalog = buildCatalog(
  readFileSync(new URL("../src/data/kp_resource_opportunity_catalog.csv", import.meta.url), "utf8"),
);
const member = (id) => M.find((x) => x.id === id);
// Same format the site accepts: one "Rep:" or "Member:" line per turn.
const transcript = (name) =>
  readFileSync(new URL(`./transcripts/${name}.txt`, import.meta.url), "utf8")
    .split(/\r?\n/)
    .map((l) => l.match(/^(Rep|Member):\s*(.+)$/i))
    .filter(Boolean)
    .map((x) => [x[1][0].toUpperCase() === "R" ? "Rep" : "Member", x[2]]);
// Transcript tags and the resources they select.
function run(name) {
  const tags = [
    ...new Set(transcript(name).flatMap(([w, t]) => (w === "Member" ? tagText(t) : []))),
  ];
  return { tags, ids: matchTags(catalog, tags).map((h) => h.id) };
}

test("2. no relevant resource: the transcript selects nothing (abstain)", () => {
  const { tags, ids } = run("KP-100871--no-matching-resource");
  assert.deepEqual(tags, []);
  assert.deepEqual(ids, []);
  assert.deepEqual(tagProfile(member("KP-100871")), [], "James's record adds nothing either");
});

test("3. multiple concerns: one resource per concern", () => {
  const { ids } = run("KP-100234--multiple-concerns");
  for (const id of ["FIN-08", "FIN-01", "SOC-02", "SOC-05"]) assert.ok(ids.includes(id), id);
  assert.equal(conflicts(run("KP-100234--multiple-concerns").tags, member("KP-100234")).length, 0);
});

test("4. profile and transcript disagree: flagged for the representative", () => {
  const { tags, ids } = run("KP-100871--profile-conflict");
  assert.ok(ids.includes("FIN-01") && ids.includes("FIN-08"), "billing help is still suggested");
  const c = conflicts(tags, member("KP-100871"));
  assert.equal(c.length, 1);
  assert.match(c[0], /record shows no amount due/);
  // The same words from a member who does owe money raise no flag.
  assert.deepEqual(conflicts(tags, member("KP-100234")), []);
});

test("6. expired link: resource kept, link removed for the member, representative warned", () => {
  const { ids } = run("KP-100234--expired-link");
  assert.ok(ids.includes("FIN-01"));
  // The case's fixture marks the real FIN-01 link as expired, only while this case is loaded.
  const fx = JSON.parse(
    readFileSync(new URL("../src/data/fixtures.json", import.meta.url), "utf8"),
  )["KP-100234--expired-link"];
  const r = catalog.withLinkStatus(fx.links).get("FIN-01");
  assert.equal(r.url, "", "no link can reach the member");
  assert.ok(!isFlagged(r), "still selectable for the follow-up");
  assert.match(linkProblem(r), /test case marks the link as expired/);
  const { body, noLink } = cardParts(r);
  assert.ok(noLink && /Link not available/.test(body) && /leave the link out/.test(body));
  assert.ok(!body.includes("<a "), "no anchor on the card");
  assert.ok(body.includes("Description:"), "description kept");
  assert.ok(catalog.get("FIN-01").url, "the plain catalog is untouched");
});

test("6b. a link that fails the link check is treated the same way", () => {
  const csv = readFileSync(
    new URL("../src/data/kp_resource_opportunity_catalog.csv", import.meta.url),
    "utf8",
  );
  const c = buildCatalog(csv, {
    checkedAt: "2026-12-01T10:00:00Z",
    links: { "FIN-01": { ok: false, code: 404 } },
  });
  const r = c.get("FIN-01");
  assert.equal(r.url, "");
  assert.ok(r.issues.includes("link_unreachable"));
  assert.match(linkProblem(r), /HTTP 404, checked 2026-12-01/);
  assert.ok(!isFlagged(r));
  assert.ok(c.get("FIN-08").url, "other rows keep their links");
});

test("each member's sample .txt matches the built-in call in members.js", async () => {
  const fs = await import("node:fs");
  const { M } = await import("../src/data/members.js");
  for (const m of M) {
    const f = new URL(`./transcripts/${m.id}.txt`, import.meta.url);
    const lines = fs
      .readFileSync(f, "utf8")
      .trim()
      .split("\n")
      .map((l) => /^(Rep|Member):\s*(.*)$/.exec(l).slice(1));
    assert.deepEqual(lines, m.tr, `${m.id}.txt is out of date with members.js`);
  }
});
