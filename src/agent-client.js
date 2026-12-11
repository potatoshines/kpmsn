// Client for the tagging agent. Sends one or more new member lines (plus a little context) to
// POST {url}/tag, with the needs already found in this call (known_needs) so the agent skips repeats,
// and returns the tags in the shape applyTags() expects:
//   { tag, source: "transcript", turn, evidence, need?, score?, priority? }
// plus `needs` (each need the agent found this batch, to pass back as known_needs next time).
// The agent costs money per call, so it is only used with the admin code (sent as x-admin-code and
// checked by the server). With no code, nothing is ever sent. Nothing here throws: if the agent is off,
// slow, refused or returns something unusable, the keyword rules in tag-rules.js answer instead, and
// `mode` says which one produced the result.
//   mode "agent"    the agent answered
//   mode "rules"    no agent available (no URL or no admin code)
//   mode "fallback" the agent could not be used for this line; `reason` is "unauthorized" (the server
//                   refused the code), "limit" (daily or page limit), or "error"

import { AGENT } from "./config.js";
import { tagLine } from "./data/tag-rules.js";
import { normTag } from "./data/catalog.js";

// Pleasantries that never carry a need. Live mode skips the agent for these (no call, no tokens).
// Kept narrow on purpose: "yes", "no" and "not really" are answers and still go to the agent.
const FILLER =
  /^(?:(?:ok(?:ay)?|alright|all right|great|perfect|sure|cool|got it|sounds good|mhm|uh[- ]?huh|hmm|hi|hello|hey|bye|goodbye|good ?bye|thanks?|thank you|thank you so much|thanks so much|you too|have a (?:good|great|nice) (?:day|one)|that'?s (?:all|it|great|perfect))[\s,.!]*)+$/i;
export const isFiller = (text) => FILLER.test(String(text || "").trim());
// How urgent the agent rated a need: "high", "medium" or "low" ("" when not rated), and the 1-10
// score that level comes from (null when the agent gave none), used to rank the cards.
export const PRIORITY = ["high", "medium", "low"];
export const toScore = (v) => (Number.isInteger(v) && v >= 1 && v <= 10 ? v : null);

const rx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Removes what identifies the member before any text leaves the browser: name, member ID, phone,
// date of birth, address, plus any phone number or email address that appears in the words.
// Emails and phone numbers go first, so a name inside an email address cannot break the match.
// The member's own details are also matched the way people say them: the date of birth as
// "April 12, 1978" or "4/12/78", the member ID without its letters, "Street" for "St".
const MONTHS =
  "january february march april may june july august september october november december".split(
    " ",
  );
const SUFFIX = {
  st: "street",
  ave: "avenue",
  rd: "road",
  blvd: "boulevard",
  dr: "drive",
  ln: "lane",
  ct: "court",
  pl: "place",
};
function dobPatterns(dob) {
  const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob || "").trim());
  if (!x) return [];
  const [, y, mo, d] = x,
    name = MONTHS[+mo - 1],
    month = `(?:${name}|${name.slice(0, 3)}\\.?)`,
    day = `0?${+d}(?:st|nd|rd|th)?`,
    year = `(?:${y}|'?${y.slice(2)})`;
  return [
    `${month}\\s+${day},?\\s+(?:of\\s+)?${year}`, // April 12, 1978
    `${day}\\s+(?:of\\s+)?${month},?\\s+${year}`, // 12th of April 1978
    `\\b0?${+mo}[/.-]0?${+d}[/.-]${year}\\b`, // 4/12/1978, 04-12-78
  ];
}
function addressPatterns(addr) {
  const street = String(addr || "")
    .split(",")[0]
    .trim();
  const x = /^(.*?)\s+([A-Za-z]+)\.?$/.exec(street);
  if (!x) return [];
  const suf = x[2].toLowerCase(),
    long = SUFFIX[suf] || suf,
    short = Object.keys(SUFFIX).find((k) => SUFFIX[k] === long) || suf;
  return [`\\b${rx(x[1])}\\s+(?:${long}|${short}\\.?)\\b`];
}
export function redact(text, m) {
  let out = String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[removed]")
    .replace(/(?:\(\s*)?\b\d{3}[-.\s)]*\d{3}[-.\s]?\d{4}\b/g, "[removed]");
  if (!m) return out;
  const ids = new Set([m.id, m.ph, m.dob, m.addr, m.name]);
  String(m.name || "")
    .split(/\s+/)
    .forEach((p) => ids.add(p));
  String(m.addr || "")
    .split(",")
    .forEach((p) => ids.add(p));
  const digits = String(m.id || "").replace(/\D/g, "");
  if (digits.length >= 5) ids.add(digits);
  const patterns = [
    ...dobPatterns(m.dob),
    ...addressPatterns(m.addr),
    ...[...ids]
      .map((s) => String(s || "").trim())
      .filter((s) => s.length >= 3)
      .sort((a, b) => b.length - a.length)
      .map(rx),
  ];
  for (const p of patterns) out = out.replace(new RegExp(p, "gi"), "[removed]");
  return out;
}

export function createAgent({
  cfg = AGENT,
  fetchFn = (...a) => fetch(...a),
  getCode = () => "",
} = {}) {
  const cache = new Map();
  let calls = 0,
    budget = null; // { remaining, limit, model } from the server's last reply
  const base = () => String(cfg.url || "").replace(/\/+$/, "");
  const enabled = () => !!cfg.url && !!getCode();
  const tokens = { in: 0, out: 0, cached: 0, calls: 0 };
  const count = (u) => {
    if (!u || typeof u !== "object") return;
    tokens.in += +u.in || 0;
    tokens.out += +u.out || 0;
    tokens.cached += +u.cached || 0;
    tokens.calls++;
  };
  const note = (b) => {
    if (b && typeof b.remaining === "number")
      budget = { remaining: b.remaining, limit: b.limit, model: b.model || budget?.model || "" };
  };
  async function post(path, payload, code) {
    const ctl = new AbortController(),
      timer = setTimeout(() => ctl.abort(), cfg.timeoutMs ?? 8000);
    try {
      return await fetchFn(base() + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-code": code },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  // Checks an admin code with the server. Costs nothing: no model call is made.
  async function verify(code) {
    if (!cfg.url) return { ok: false, reason: "no_url" };
    if (!String(code || "").trim()) return { ok: false, reason: "wrong" };
    try {
      const res = await post("/auth", null, String(code).trim());
      if (res.status === 401) return { ok: false, reason: "wrong" };
      if (res.status === 429) return { ok: false, reason: "locked" };
      if (res.status === 503) return { ok: false, reason: "unconfigured" };
      if (!res.ok) return { ok: false, reason: "network" };
      const b = await res.json();
      note(b);
      return { ok: true, ...(budget || {}) };
    } catch {
      return { ok: false, reason: "network" };
    }
  }

  // Tags one or more Member lines in a single agent call.
  // lines: the transcript so far, [[speaker, text], ...]; line k is turn k + 1.
  // turns: the Member turns to tag. Earlier lines (cfg.contextLines before the first turn) and any
  // lines in between go along as context only; the server tells the model not to tag them.
  // known: the needs the agent already found earlier in this call (their descriptions), so it reports
  // only new or changed ones; repeats cost output tokens and an extra check.
  // Returns { items, needs, mode, reason }: items each carry the turn they belong to; needs are the
  // descriptions of the needs found in these turns, to pass as `known` next time.
  async function tagTurns(lines, turns, member, known = []) {
    const want = [...new Set(turns)].sort((a, b) => a - b);
    const textOf = (t) => String(lines[t - 1]?.[1] ?? "");
    const rules = (mode, reason) => ({
      items: want.flatMap((t) => tagLine(textOf(t), t)),
      mode,
      reason,
    });
    if (!want.length) return { items: [], mode: enabled() ? "agent" : "rules" };
    if (!enabled()) return rules("rules");
    const first = Math.max(0, want[0] - 1 - (cfg.contextLines ?? 2)),
      last = want[want.length - 1];
    const send = lines.slice(first, last).map(([w, t], k) => ({
      turn: first + k + 1,
      speaker: String(w).toLowerCase() === "member" ? "member" : "representative",
      text: redact(t, member),
    }));
    // The agent's own descriptions, which name no one; redacted anyway, like everything sent.
    const knownNeeds = [
      ...new Set(known.map((k) => redact(String(k).slice(0, 150), member))),
    ].slice(-20);
    const key = JSON.stringify([send, want, knownNeeds]);
    if (cache.has(key)) {
      const c = cache.get(key);
      return { items: c.items.map((x) => ({ ...x })), needs: [...c.needs], mode: "agent" };
    }
    if (calls >= (cfg.maxCalls ?? 150)) return rules("fallback", "limit");
    calls++;
    try {
      const res = await post(
        "/tag",
        { transcript: send, tag_turns: want, known_needs: knownNeeds },
        getCode(),
      );
      if (res.status === 401 || res.status === 503) return rules("fallback", "unauthorized");
      if (res.status === 429) return rules("fallback", "limit");
      if (!res.ok) throw new Error("HTTP " + res.status);
      const body = await res.json();
      if (!body || !Array.isArray(body.items)) throw new Error("unexpected response");
      note(body);
      count(body.usage);
      const seen = new Set(),
        items = [];
      for (const it of body.items) {
        const tag = normTag(it?.tag);
        // An item with no turn can only be placed when one line was asked about.
        const turn = it?.turn == null && want.length === 1 ? want[0] : it?.turn;
        // Only tags about the asked-for lines count; context lines were tagged when they played.
        if (!tag || !want.includes(turn) || seen.has(turn + " " + tag)) continue;
        seen.add(turn + " " + tag);
        const priority = PRIORITY.includes(it?.priority) ? it.priority : "";
        items.push({
          tag,
          source: "transcript",
          turn,
          evidence: textOf(turn),
          priority,
          score: toScore(it?.score),
        });
      }
      const needs = (Array.isArray(body.needs) ? body.needs : [])
        .filter((n) => n && want.includes(n.turn) && typeof n.need === "string" && n.need.trim())
        .map((n) => n.need.trim());
      cache.set(key, { items, needs });
      return { items: items.map((x) => ({ ...x })), needs: [...needs], mode: "agent" };
    } catch (e) {
      console.warn("Tagging agent unavailable, using keyword rules:", e.message || e);
      return rules("fallback", "error");
    }
  }
  // One line at a time: the original interface, kept for callers and tests.
  const tagMemberLine = (lines, turn, member) => tagTurns(lines, [turn], member);
  return {
    tagMemberLine,
    tagTurns,
    // How many Member lines to collect before calling the agent. Rules are free, so 1 without it.
    get batchLines() {
      return enabled() ? Math.max(1, Math.floor(cfg.batchLines ?? 1)) : 1;
    },
    // Tokens the agent reported for this page's calls: { in, out, cached, calls }.
    get tokens() {
      return { ...tokens };
    },
    verify,
    get enabled() {
      return enabled();
    },
    get calls() {
      return calls;
    },
    get budget() {
      return budget;
    },
  };
}
