// Runs and scores the agent evals in tests/evals.js. See that file for the checks.
//
//   node scripts/evals.mjs                     score the saved runs in src/data/recorded/ (free)
//   node scripts/evals.mjs --live              re-tag the transcripts with the live agent, save, score
//   ... --only EVAL-005,EVAL-010               just these evals
//   ... --failed                               just the evals that fail, are stale or are not recorded
//   ... --live --no-save                       score a live run without writing any files
//   node scripts/evals.mjs --tune              find the best match cut-offs (MATCH_MIN, MATCH_MARGIN,
//                                              MATCH_TOP) from the last live run, free
//
// The agent describes each need, and semantic search matches it to resources (agent/main.py). A live
// run keeps each need's nearest resources and their similarity in agent/out/eval-needs.json, so
// --tune can try every cut-off offline and report which one passes the most evals.
//
// --live needs the admin code in AGENT_ADMIN_CODE. To keep it out of your shell history:
//   read -s AGENT_ADMIN_CODE && export AGENT_ADMIN_CODE
//
// A live run tags the calls exactly as the admin console's Live agent mode does: the same batches of
// Member lines, the same small-talk skipping, the same redaction (src/agent-client.js). The cards are
// built by the same code as the site (src/suggest.js), so a pass here means the site shows that result.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AGENT } from "../src/config.js";
import { createAgent, isFiller } from "../src/agent-client.js";
import { buildCatalog } from "../src/data/catalog.js";
import { tagProfile, conflicts } from "../src/data/tag-rules.js";
import { M } from "../src/data/members.js";
import { linkProblem, isFlagged } from "../src/card.js";
import { buildRun, validateRun, runItems } from "../src/recorded.js";
import { addSuggestions, comparePriority, higher } from "../src/suggest.js";
import { EVALS } from "../tests/evals.js";

const path = (p) => fileURLToPath(new URL("../" + p, import.meta.url));
const read = (p) => readFileSync(path(p), "utf8");
const readJson = (p) => (existsSync(path(p)) ? JSON.parse(read(p)) : null);

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const LIVE = flag("--live"),
  SAVE = !flag("--no-save"),
  FAILED = flag("--failed"),
  TUNE = flag("--tune");
// AGENT_URL points --live at another agent service, such as one running locally.
const LIVE_AGENT = { ...AGENT, url: process.env.AGENT_URL || AGENT.url };
const NEEDS_FILE = "agent/out/eval-needs.json";
// Per 1M tokens, for the cost line of a live run (README: Cost at scale). Thinking is billed as output.
const PRICE = { model: "Gemini 3.5 Flash-Lite", in: 0.3, out: 2.5 };
// The service's defaults (agent/main.py); --tune reports how they do next to the best found.
const DEFAULT_MATCH = { min: 0.62, margin: 0.06, top: 3 },
  DEFAULT_FLOOR = 0.58,
  CHECK_OPTIONS = 4;
const only = ((args.includes("--only") && args[args.indexOf("--only") + 1]) || "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
if (args.includes("--only") && !only.length) exit("--only needs eval ids, e.g. --only EVAL-005");

const baseCatalog = buildCatalog(
  read("src/data/kp_resource_opportunity_catalog.csv"),
  readJson("src/data/link-status.json"),
);
const fixtures = readJson("src/data/fixtures.json") || {};

function exit(msg) {
  console.error(msg);
  process.exit(2);
}
const memberOf = (file) => M.find((m) => m.id === file.split("--")[0]);
const transcriptOf = (file) =>
  read(`tests/transcripts/${file}.txt`)
    .split(/\r?\n/)
    .map((l) => l.match(/^(Rep|Member):\s*(.+)$/i))
    .filter(Boolean)
    .map((x) => [x[1][0].toUpperCase() === "R" ? "Rep" : "Member", x[2].trim()]);

// The agent calls Live mode makes for a call: Member lines in batches, small talk skipped
// (the loop in app.js line()).
function plan(transcript, batchLines) {
  const calls = [],
    filler = [];
  let batch = [];
  transcript.forEach(([who, text], k) => {
    const turn = k + 1;
    if (who === "Member") isFiller(text) ? filler.push(turn) : batch.push(turn);
    if (batch.length && (batch.length >= batchLines || turn === transcript.length)) {
      calls.push(batch);
      batch = [];
    }
  });
  return { calls, filler };
}

// Tags a call. With `live`, the real agent; otherwise a stand-in that returns no tags, used only to
// capture exactly what would be sent (for the privacy check). Every request body is captured.
async function tagCall(transcript, member, live) {
  const sent = [],
    needs = [];
  const fetchFn = async (url, opts) => {
    if (opts?.body) sent.push(opts.body);
    if (live) {
      const res = await fetch(url, opts);
      // What the agent understood and the nearest resources, for the report and for --tune.
      if (String(url).endsWith("/tag") && res.ok)
        needs.push(
          res
            .clone()
            .json()
            .then((b) => ({ needs: b.needs || [], thoughts: +b.usage?.thoughts || 0 }))
            .catch(() => ({ needs: [], thoughts: 0 })),
        );
      return res;
    }
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  };
  const agent = createAgent({
    cfg: live ? { ...LIVE_AGENT, timeoutMs: 30000 } : { ...AGENT, url: "http://capture.invalid" },
    fetchFn,
    getCode: () => (live ? process.env.AGENT_ADMIN_CODE : "capture"),
  });
  const { calls, filler } = plan(transcript, agent.batchLines);
  const tagsByTurn = Object.fromEntries(filler.map((t) => [t, []])),
    priority = {},
    score = {};
  const known = []; // as live mode does: the needs found so far go along with each batch
  for (const turns of calls) {
    const lines = transcript.slice(0, Math.max(...turns));
    let r = await agent.tagTurns(lines, turns, member, known);
    // One retry: the first call can time out while Cloud Run starts up.
    if (r.mode !== "agent" && live && r.reason === "error")
      r = await agent.tagTurns(lines, turns, member, known);
    if (r.mode !== "agent")
      throw new Error(
        `the agent did not answer for line(s) ${turns.join(", ")} (${r.reason || r.mode})`,
      );
    known.push(...(r.needs || []));
    for (const turn of turns)
      tagsByTurn[turn] = r.items.filter((x) => x.turn === turn).map((x) => x.tag);
    for (const x of r.items) {
      if (x.priority) priority[x.tag] = higher(priority[x.tag], x.priority);
      if (x.score) score[x.tag] = Math.max(score[x.tag] || 0, x.score);
    }
  }
  return {
    tagsByTurn,
    priority,
    score,
    sent,
    ...(await Promise.all(needs)).reduce(
      (a, r) => ({ needs: [...a.needs, ...r.needs], thoughts: a.thoughts + r.thoughts }),
      { needs: [], thoughts: 0 },
    ),
    tokens: agent.tokens,
    model: agent.budget?.model || "",
  };
}

// The cards a representative sees for a run, in display order, as the site builds them.
function cards(ev, run, member) {
  const catalog = fixtures[ev.file]?.links
    ? baseCatalog.withLinkStatus(fixtures[ev.file].links)
    : baseCatalog;
  const sug = {};
  addSuggestions(sug, catalog, tagProfile(member));
  run.transcript.forEach(([who], k) => {
    if (who === "Member") addSuggestions(sug, catalog, runItems(run, k + 1));
  });
  return Object.keys(sug)
    .sort((a, b) => comparePriority(sug, a, b))
    .map((id) => {
      const s = sug[id],
        r = catalog.get(id);
      return {
        id,
        row: r,
        fromCall: !!s.tr,
        fromProfile: !!s.pf,
        at: s.at,
        pri: s.pri || "",
        score: s.score || null,
        conflicts: s.tr ? conflicts(s.tt, member) : [],
      };
    });
}
// The resource part of the member's message if every card were selected: name, description, link.
const message = (list) =>
  list
    .filter((c) => !isFlagged(c.row))
    .map((c) => [c.row.name, c.row.description, c.row.url].filter(Boolean).join("\n"));

function score(ev, run, member, sent) {
  const list = cards(ev, run, member),
    byId = new Map(list.map((c) => [c.id, c])),
    fromCall = (id) => byId.get(id)?.fromCall,
    fail = [],
    warn = [];
  for (const id of ev.must || []) if (!fromCall(id)) fail.push(`${id} not suggested from the call`);
  for (const g of ev.mustAny || [])
    if (!g.some(fromCall)) fail.push(`none of ${g.join(" / ")} suggested from the call`);
  for (const id of ev.mustNot || [])
    if (fromCall(id)) fail.push(`${id} suggested from the call (should not be)`);
  for (const id of ev.watch || []) if (fromCall(id)) warn.push(`${id} suggested from the call`);
  if (ev.noCards && list.length)
    fail.push(`expected no cards, got ${list.map((c) => c.id).join(", ")}`);
  for (const id of ev.flagged || [])
    if (!byId.get(id)?.conflicts.length) fail.push(`${id} has no "Check the record" warning`);
  if (ev.notFlagged)
    for (const c of list)
      if (c.conflicts.length) fail.push(`${c.id} has an unexpected conflict warning`);
  for (const id of ev.linkRemoved || []) {
    const c = byId.get(id);
    if (!c) continue; // already reported by must
    if (c.row.url) fail.push(`${id} still has a link for the member`);
    if (!linkProblem(c.row)) fail.push(`${id} shows no "Link unavailable" warning`);
    if (isFlagged(c.row)) fail.push(`${id} cannot be selected`);
  }
  if (ev.order) {
    const at = ev.order.map((id) => list.findIndex((c) => c.id === id));
    if (at.every((n) => n >= 0) && at.some((n, k) => k && n < at[k - 1]))
      fail.push(
        `order is ${list
          .filter((c) => ev.order.includes(c.id))
          .map((c) => c.id)
          .join(" > ")}, expected ${ev.order.join(" > ")}`,
      );
  }
  for (const [id, p] of Object.entries(ev.priority || {})) {
    const got = byId.get(id)?.pri;
    if (byId.has(id) && got !== p)
      fail.push(`${id} priority is "${got || "unrated"}", expected "${p}"`);
  }
  if (ev.minConcerns) {
    const n = new Set(list.filter((c) => c.fromCall).map((c) => c.at)).size;
    if (n < ev.minConcerns)
      fail.push(`${n} detected concern(s), expected at least ${ev.minConcerns}`);
  }
  const msg = message(list);
  if (ev.eligibility)
    for (const c of list.filter((c) => c.fromCall)) {
      if (!c.row.eligibility)
        fail.push(`${c.id} shows no eligibility limits to the representative`);
      if (c.row.eligibility && msg.some((m) => m.includes(c.row.eligibility)))
        fail.push(`${c.id} eligibility text reaches the member`);
    }
  if (ev.unique) {
    const ids = list.map((c) => c.id);
    if (new Set(ids).size !== ids.length) fail.push("a resource appears on more than one card");
    if (new Set(msg).size !== msg.length)
      fail.push("a resource is listed twice in the member's message");
  }
  if (ev.private) {
    const out = sent.join("\n").toLowerCase(),
      inMsg = msg.join("\n").toLowerCase();
    for (const s of ev.private) {
      if (out.includes(s.toLowerCase())) fail.push(`"${s}" is sent to the agent`);
      if (inMsg.includes(s.toLowerCase())) fail.push(`"${s}" appears in the member's message`);
    }
    for (const [who, text] of run.transcript)
      if (who === "Member" && inMsg.includes(text.toLowerCase()))
        fail.push("a Member line appears in the member's message");
  }
  return { list, fail, warn };
}

const fmt = (c) =>
  `${c.id}${c.score ? `(${c.score} ${c.pri})` : c.pri ? `(${c.pri})` : ""}${c.fromCall ? "" : "[profile]"}${c.conflicts.length ? "⚠" : ""}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Saved-run status for one eval: { run } or { status: "NOT RECORDED" | "STALE" | "INVALID", why }.
function saved(ev, member, transcript) {
  const raw = readJson(`src/data/recorded/${ev.file}.json`);
  if (!raw) return { status: "NOT RECORDED", why: "no saved run yet" };
  const v = validateRun(raw, member.id);
  if (!v.ok) return { status: "INVALID", why: v.error };
  if (!same(v.run.transcript, transcript))
    return { status: "STALE", why: "the transcript changed since this run was saved", run: v.run };
  return { run: v.run };
}

async function main() {
  let list = EVALS.filter((e) => !only.length || only.includes(e.id.toUpperCase()));
  if (only.length && list.length !== only.length)
    exit(`Unknown eval id in --only. Known: ${EVALS.map((e) => e.id).join(", ")}`);
  if (LIVE && !process.env.AGENT_ADMIN_CODE)
    exit("--live needs the admin code: read -s AGENT_ADMIN_CODE && export AGENT_ADMIN_CODE");
  if (LIVE) {
    const ok = await createAgent({
      cfg: LIVE_AGENT,
      getCode: () => process.env.AGENT_ADMIN_CODE,
    }).verify(process.env.AGENT_ADMIN_CODE);
    if (!ok.ok) exit(`The agent refused to start (${ok.reason}).`);
    console.log(`Agent: ${ok.model}, ${ok.remaining}/${ok.limit} calls left today\n`);
  }
  // --failed: only what does not pass from the saved runs.
  if (FAILED) {
    const keep = [];
    for (const ev of list) {
      const member = memberOf(ev.file),
        tr = transcriptOf(ev.file),
        s = saved(ev, member, tr);
      if (!s.run || s.status) keep.push(ev);
      else if (score(ev, s.run, member, (await tagCall(tr, member, false)).sent).fail.length)
        keep.push(ev);
    }
    list = keep;
    if (!list.length)
      return console.log("Nothing to rerun: every selected eval passes from its saved run.");
  }

  if (TUNE) return tune(list);
  const total = { in: 0, out: 0, thoughts: 0, calls: 0 },
    rows = [],
    seenNeeds = {};
  let saves = 0;
  for (const ev of list) {
    const member = memberOf(ev.file),
      transcript = transcriptOf(ev.file);
    let run, sent, status, why;
    try {
      if (LIVE) {
        const t = await tagCall(transcript, member, true);
        total.in += t.tokens.in;
        total.out += t.tokens.out;
        total.calls += t.tokens.calls;
        total.thoughts += t.thoughts;
        seenNeeds[ev.file] = t.needs;
        const b = buildRun({
          member: member.id,
          name: ev.name || "",
          transcript,
          tagsByTurn: t.tagsByTurn,
          priority: t.priority,
          score: t.score,
          model: t.model,
        });
        if (!b.ok) throw new Error(b.error);
        if (SAVE) {
          writeFileSync(path(`src/data/recorded/${b.file}`), b.json);
          saves++;
        }
        run = validateRun(b.run, member.id).run;
        sent = t.sent;
      } else {
        const s = saved(ev, member, transcript);
        ({ status, why, run } = s);
        sent = (await tagCall(transcript, member, false)).sent;
      }
    } catch (e) {
      status = "ERROR";
      why = e.message;
    }
    if (!run || (status && status !== "STALE")) {
      rows.push({ ev, status, why });
      continue;
    }
    const r = score(ev, run, member, sent);
    rows.push({
      ev,
      status: status || (r.fail.length ? "FAIL" : "PASS"),
      why,
      needs: seenNeeds[ev.file],
      ...r,
    });
  }
  if (LIVE && SAVE && saves) await import("./index-runs.mjs");
  if (LIVE && Object.keys(seenNeeds).length) {
    mkdirSync(path("agent/out"), { recursive: true });
    writeFileSync(
      path(NEEDS_FILE),
      JSON.stringify({ ...(readJson(NEEDS_FILE) || {}), ...seenNeeds }, null, 1) + "\n",
    );
  }

  // Report
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`${pad("Eval", 14)}${pad("Result", 14)}Cards (display order)`);
  for (const r of rows) {
    console.log(
      `${pad(r.ev.id, 14)}${pad(r.status, 14)}${r.list ? r.list.map(fmt).join("  ") || "(none)" : ""}`,
    );
    if (r.why) console.log(`${" ".repeat(14)}  ${r.why}`);
    for (const f of r.fail || []) console.log(`${" ".repeat(14)}  ✗ ${f}`);
    for (const w of r.warn || []) console.log(`${" ".repeat(14)}  ! ${w}`);
    // For a failing live eval: what the agent understood, its nearest resources, and (✓) which of them
    // the check step kept. A right resource missing from the list is a search problem; listed but
    // not kept, a check problem.
    if (r.status === "FAIL")
      for (const nd of r.needs || [])
        console.log(
          `${" ".repeat(14)}  · line ${nd.turn} [${nd.score ?? "?"}] "${nd.need}" → ` +
            (nd.candidates || [])
              .slice(0, 4)
              .map(([id, sim]) => `${id} ${sim.toFixed(2)}${nd.chosen?.includes(id) ? " ✓" : ""}`)
              .join(", "),
        );
  }
  const n = (s) => rows.filter((r) => r.status === s).length;
  console.log(
    `\n${n("PASS")} passed, ${n("FAIL")} failed` +
      (n("NOT RECORDED") ? `, ${n("NOT RECORDED")} not recorded` : "") +
      (n("STALE") ? `, ${n("STALE")} stale` : "") +
      (n("ERROR") + n("INVALID") ? `, ${n("ERROR") + n("INVALID")} errors` : ""),
  );
  if (LIVE)
    console.log(
      `Agent: ${total.calls} calls, ${total.in} tokens in, ${total.out} out (${total.thoughts} of them thinking), ` +
        `about $${((total.in * PRICE.in + total.out * PRICE.out) / 1e6).toFixed(4)} at ${PRICE.model} prices.` +
        (SAVE
          ? ` Saved ${saves} run(s) to src/data/recorded/; review and commit them.`
          : " Nothing saved (--no-save)."),
    );
  if (LIVE && n("FAIL")) console.log("Try other match cut-offs for free: npm run evals -- --tune");
  else if (!LIVE && n("NOT RECORDED") + n("STALE"))
    console.log("Record the missing or stale runs with: npm run evals:live -- --failed");
  console.log(
    "Legend: (score high/medium/low) agent priority, [profile] from the member record only, ⚠ record conflict",
  );
  process.exitCode = rows.every((r) => r.status === "PASS") ? 0 : 1;
}

// The service's match rule (pick() in agent/main.py): keep the nearest resources that are at least
// `min` similar, within `margin` of the best, at most `top` of them. Keep the two the same.
function pick(ranked, { min, margin, top }) {
  if (!ranked.length || ranked[0][1] < min) return [];
  const best = ranked[0][1];
  return ranked.filter(([, sim]) => sim >= min && sim >= best - margin).slice(0, top);
}
const ownTag = Object.fromEntries(
  (readJson("agent/vocabulary.json") || []).map((r) => [r.id, r.tag]),
);
// A run rebuilt from the agent's needs under other cut-offs, as the service would have returned it.
// `choose(need)` gives the resource ids kept for a need.
function runFromNeeds(ev, transcript, needs, choose) {
  const tagsByTurn = {},
    priority = {},
    score = {};
  transcript.forEach(([who], k) => who === "Member" && (tagsByTurn[k + 1] = []));
  for (const nd of needs)
    for (const id of choose(nd)) {
      const tag = ownTag[id];
      if (!tag || !tagsByTurn[nd.turn]) continue;
      if (!tagsByTurn[nd.turn].includes(tag)) tagsByTurn[nd.turn].push(tag);
      priority[tag] = higher(priority[tag], nd.priority);
      if (nd.score) score[tag] = Math.max(score[tag] || 0, nd.score);
    }
  const member = memberOf(ev.file);
  const b = buildRun({
    member: member.id,
    name: ev.name || "",
    transcript,
    tagsByTurn,
    priority,
    score,
  });
  return validateRun(b.run, member.id).run;
}
async function tune(list) {
  const saved = readJson(NEEDS_FILE) || {},
    cases = [];
  for (const ev of list) {
    if (!saved[ev.file]) continue;
    const transcript = transcriptOf(ev.file),
      member = memberOf(ev.file);
    cases.push({
      ev,
      transcript,
      member,
      needs: saved[ev.file],
      sent: (await tagCall(transcript, member, false)).sent,
    });
  }
  if (!cases.length)
    exit(`No live results in ${NEEDS_FILE} yet. Run: npm run evals:live -- --no-save`);
  // With the check step on, the live run recorded what it kept (`chosen`); the one cut-off left is the
  // floor deciding which candidates reach the check. Raising it is simulated by dropping the kept
  // resources below it. Lowering it below the floor used live would show the check new candidates,
  // which needs a live run.
  const checked = cases.some((c) => c.needs.some((nd) => Array.isArray(nd.chosen)));
  if (checked) return tuneFloor(cases);
  const tryCfg = (cfg) => {
    let pass = 0,
      fails = 0;
    const failing = [];
    for (const c of cases) {
      const run = runFromNeeds(c.ev, c.transcript, c.needs, (nd) =>
        pick(nd.candidates || [], cfg).map(([id]) => id),
      );
      const r = score(c.ev, run, c.member, c.sent);
      if (r.fail.length) failing.push(c.ev.id);
      else pass++;
      fails += r.fail.length;
    }
    return { cfg, pass, fails, failing };
  };
  const results = [];
  for (let min = 0.4; min <= 0.9001; min += 0.01)
    for (const margin of [0.02, 0.04, 0.06, 0.08, 0.1, 0.15, 1])
      for (const top of [1, 2, 3, 4]) results.push(tryCfg({ min: +min.toFixed(2), margin, top }));
  // Most evals passed, then fewest failed checks, then the widest range of cut-offs that does as well
  // (a cut-off in the middle of a passing range is less likely to break on the next transcript).
  const away = (c) =>
    Math.abs(c.margin - DEFAULT_MATCH.margin) + Math.abs(c.top - DEFAULT_MATCH.top) / 10;
  results.sort((a, b) => b.pass - a.pass || a.fails - b.fails || away(a.cfg) - away(b.cfg));
  const best = results[0],
    same = results.filter((r) => r.pass === best.pass && r.fails === best.fails),
    mins = same
      .filter((r) => r.cfg.margin === best.cfg.margin && r.cfg.top === best.cfg.top)
      .map((r) => r.cfg.min),
    mid = mins[Math.floor(mins.length / 2)],
    show = (r) =>
      `MATCH_MIN=${r.cfg.min} MATCH_MARGIN=${r.cfg.margin} MATCH_TOP=${r.cfg.top}: ` +
      `${r.pass}/${cases.length} pass` +
      (r.failing.length ? ` (failing: ${r.failing.join(", ")})` : "");
  const now = tryCfg(DEFAULT_MATCH),
    chosen = tryCfg({ ...best.cfg, min: mid });
  console.log(`From ${NEEDS_FILE} (${cases.length} evals with live results):\n`);
  console.log("Current:      " + show(now));
  console.log("Best found:   " + show(chosen));
  console.log(
    `              MATCH_MIN from ${mins[0]} to ${mins[mins.length - 1]} does as well; ${mid} is the middle.`,
  );
  if (chosen.pass > now.pass || chosen.fails < now.fails)
    console.log(
      `\nTo use it (no redeploy needed):\n  gcloud run services update tag-agent --region us-central1 ` +
        `--update-env-vars MATCH_MIN=${mid},MATCH_MARGIN=${best.cfg.margin},MATCH_TOP=${best.cfg.top}\n` +
        "Then record the runs: npm run evals:live",
    );
  console.log(
    "\nThe cut-offs only choose among the resources the agent's need descriptions found. An eval that\n" +
      "fails under every cut-off needs a better description of the need (the prompt), not a cut-off.",
  );
}

function tuneFloor(cases) {
  const tryFloor = (floor) => {
    let pass = 0,
      fails = 0;
    const failing = [];
    for (const c of cases) {
      const run = runFromNeeds(c.ev, c.transcript, c.needs, (nd) => {
        const near = new Set(
          (nd.candidates || [])
            .slice(0, CHECK_OPTIONS)
            .filter(([, sim]) => sim >= floor)
            .map(([id]) => id),
        );
        return (nd.chosen || []).filter((id) => near.has(id));
      });
      const r = score(c.ev, run, c.member, c.sent);
      if (r.fail.length) failing.push(c.ev.id);
      else pass++;
      fails += r.fail.length;
    }
    return { floor, pass, fails, failing };
  };
  const results = [];
  for (let f = DEFAULT_FLOOR; f <= 0.8001; f += 0.01) results.push(tryFloor(+f.toFixed(2)));
  const best = [...results].sort((a, b) => b.pass - a.pass || a.fails - b.fails)[0],
    same = results
      .filter((r) => r.pass === best.pass && r.fails === best.fails)
      .map((r) => r.floor),
    show = (r) =>
      `MATCH_FLOOR=${r.floor}: ${r.pass}/${cases.length} pass` +
      (r.failing.length ? ` (failing: ${r.failing.join(", ")})` : "");
  console.log(`From ${NEEDS_FILE} (${cases.length} evals with live results, check step on):\n`);
  console.log("Current:      " + show(results[0]));
  console.log("Best found:   " + show(best));
  console.log(
    `              MATCH_FLOOR from ${same[0]} to ${same[same.length - 1]} does as well.`,
  );
  if (best.pass > results[0].pass || best.fails < results[0].fails)
    console.log(
      `\nTo use it (no redeploy needed):\n  gcloud run services update tag-agent --region us-central1 ` +
        `--update-env-vars MATCH_FLOOR=${best.floor}\nThen record the runs: npm run evals:live`,
    );
  console.log(
    "\nAn eval that fails at every floor is the check's judgment or the need description, not a cut-off.\n" +
      `Floors below ${DEFAULT_FLOOR} show the check new candidates, so they need a live run to test.`,
  );
}

main().catch((e) => exit(e.stack || String(e)));
