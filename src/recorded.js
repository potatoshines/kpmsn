// Saved ("recorded") agent runs. The public site never calls the agent; it replays one of these files,
// which an admin created by running the real agent live and saving the result. Each member has a main
// run and any number of named variants (eval cases, positive and negative tests):
//
//   src/data/recorded/KP-100234.json                     the main run, shown as "Member's sample"
//   src/data/recorded/KP-100234--unrelated-call.json     a variant named "Unrelated call"
//   src/data/recorded/index.json                         the list the dropdown reads (built, see below)
//
//   { "version": 1, "member": "KP-100234", "name": "Unrelated call", "recordedAt": "2026-11-18T17:02:11.000Z",
//     "model": "gemini-...",
//     "transcript": [["Rep", "..."], ["Member", "..."]],
//     "tags": { "2": ["medical_bills", "payment_difficulty"], "4": [] },
//     "priority": { "medical_bills": "high" }, "score": { "medical_bills": 9 } }   (both optional)
//
// `tags` is keyed by the 1-based line number of each Member line and holds only what the agent returned.
// The cards are computed from these tags and the current catalog every time, so a catalog edit shows up
// without recording again. Anything that does not match this shape is rejected with a plain message.
// `name` is optional; the main run needs none.
//
// index.json is rebuilt by `node scripts/index-runs.mjs` (run by `npm start` and by the Pages deploy) and
// by the admin console's direct save, so a file dropped into the folder shows up without editing anything.
import { normTag } from "./data/catalog.js";

export const RUN_VERSION = 1,
  MAX_LINES = 100,
  MAX_TEXT = 600,
  MAX_TAGS = 20;
const ID = /^[A-Za-z0-9-]{1,32}$/;
export const MAIN_NAME = "Member’s sample",
  MAX_NAME = 60;

// "Unrelated call (negative)" -> "unrelated-call-negative". Empty for the main run.
export const slug = (name) =>
  String(name || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
const isMainName = (name) => !slug(name) || slug(name) === slug(MAIN_NAME);
// The file a run is saved as: KP-100234.json for the main run, KP-100234--<slug>.json for a variant.
export const fileFor = (member, name) =>
  isMainName(name) ? `${member}.json` : `${member}--${slug(name)}.json`;
// The member a file belongs to, or null if the name is not a run file.
export function memberOfFile(file) {
  const x = /^([A-Za-z0-9-]{1,32}?)(?:--([a-z0-9-]{1,48}))?\.json$/.exec(String(file));
  return x && ID.test(x[1]) && x[1] !== "index" ? x[1] : null;
}
// Dropdown label for a run: its saved name, or one made from the file name.
export function runLabel(file, name) {
  const v = /--([a-z0-9-]+)\.json$/.exec(file);
  if (!v) return MAIN_NAME;
  if (name && String(name).trim()) return String(name).trim().slice(0, MAX_NAME);
  const t = v[1].replace(/-/g, " ");
  return t[0].toUpperCase() + t.slice(1);
}
// index.json from a list of { file, raw } (raw = parsed JSON). Invalid files are left out and reported.
export function buildIndex(entries) {
  const runs = {},
    problems = [];
  for (const { file, raw } of entries) {
    const member = memberOfFile(file);
    if (!member) continue;
    const v = validateRun(raw, member);
    if (!v.ok) {
      problems.push(`${file}: ${v.error}`);
      continue;
    }
    (runs[member] ||= []).push({ file, name: runLabel(file, v.run.name) });
  }
  for (const list of Object.values(runs))
    list.sort(
      (a, b) => a.file.includes("--") - b.file.includes("--") || a.name.localeCompare(b.name),
    );
  const sorted = Object.fromEntries(
    Object.keys(runs)
      .sort()
      .map((k) => [k, runs[k]]),
  );
  return { index: { version: 1, runs: sorted }, problems };
}
export const indexJson = (index) => JSON.stringify(index, null, 2) + "\n";

export function validateRun(raw, memberId) {
  const bad = (error) => ({ ok: false, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("It is not a JSON object.");
  if (raw.version !== RUN_VERSION) return bad(`Unsupported version (expected ${RUN_VERSION}).`);
  if (raw.member !== memberId) return bad(`It is for member ${raw.member}, not ${memberId}.`);
  const t = raw.transcript;
  if (!Array.isArray(t) || !t.length) return bad("The transcript is missing or empty.");
  if (t.length > MAX_LINES) return bad(`The transcript has more than ${MAX_LINES} lines.`);
  const transcript = [];
  for (const [n, line] of t.entries()) {
    if (!Array.isArray(line) || line.length !== 2)
      return bad(`Line ${n + 1} is not [speaker, text].`);
    const [who, text] = line;
    if (who !== "Rep" && who !== "Member")
      return bad(`Line ${n + 1}: speaker must be Rep or Member.`);
    if (typeof text !== "string" || !text.trim()) return bad(`Line ${n + 1} has no text.`);
    if (text.length > MAX_TEXT) return bad(`Line ${n + 1} is longer than ${MAX_TEXT} characters.`);
    transcript.push([who, text.trim()]);
  }
  if (!transcript.some(([w]) => w === "Member")) return bad("The transcript has no Member lines.");
  if (!raw.tags || typeof raw.tags !== "object" || Array.isArray(raw.tags))
    return bad("The tags are missing.");
  const tags = {};
  for (const [k, v] of Object.entries(raw.tags)) {
    const n = Number(k);
    if (!Number.isInteger(n) || n < 1 || n > transcript.length || transcript[n - 1][0] !== "Member")
      return bad(`Tags are attached to line "${k}", which is not a Member line.`);
    if (
      !Array.isArray(v) ||
      v.length > MAX_TAGS ||
      v.some((x) => typeof x !== "string" || x.length > 80)
    )
      return bad(`The tags for line ${k} are not a short list of text values.`);
    tags[n] = [...new Set(v.map(normTag).filter(Boolean))];
  }
  transcript.forEach(([w], n) => {
    if (w === "Member" && !tags[n + 1]) tags[n + 1] = null;
  });
  const missing = Object.keys(tags).filter((k) => tags[k] === null);
  if (missing.length)
    return bad(`Member line(s) ${missing.join(", ")} have no tag entry (use [] for none).`);
  // Optional: { tag: "high" | "medium" | "low" }, the agent's urgency for each tag (newer runs only).
  const priority = {};
  if (raw.priority != null) {
    if (typeof raw.priority !== "object" || Array.isArray(raw.priority))
      return bad("priority must be an object of tag: high, medium or low.");
    for (const [k, v] of Object.entries(raw.priority))
      if (["high", "medium", "low"].includes(v) && normTag(k)) priority[normTag(k)] = v;
  }
  // Optional: { tag: 1-10 }, the agent's urgency score for each tag (used to rank the cards).
  const score = {};
  if (raw.score != null) {
    if (typeof raw.score !== "object" || Array.isArray(raw.score))
      return bad("score must be an object of tag: a whole number from 1 to 10.");
    for (const [k, v] of Object.entries(raw.score))
      if (Number.isInteger(v) && v >= 1 && v <= 10 && normTag(k)) score[normTag(k)] = v;
  }
  if (raw.name != null && (typeof raw.name !== "string" || raw.name.length > MAX_NAME))
    return bad(`name must be text of at most ${MAX_NAME} characters.`);
  const when = new Date(raw.recordedAt);
  if (typeof raw.recordedAt !== "string" || Number.isNaN(+when))
    return bad("recordedAt is not a date.");
  return {
    ok: true,
    run: {
      member: memberId,
      recordedAt: when.toISOString(),
      model: String(raw.model || "").slice(0, 80),
      name: raw.name ? raw.name.trim() : "",
      transcript,
      tags,
      priority,
      score,
    },
  };
}

// Builds a file from a finished live run. Refuses anything that is not a complete, clean agent run.
export function buildRun({
  member,
  name,
  transcript,
  tagsByTurn,
  priority,
  score,
  model,
  recordedAt = new Date(),
}) {
  const main = isMainName(name);
  const raw = {
    version: RUN_VERSION,
    member,
    ...(main ? {} : { name: String(name).trim().slice(0, MAX_NAME) }),
    recordedAt: new Date(recordedAt).toISOString(),
    model: model || "",
    transcript,
    tags: tagsByTurn,
    ...(priority && Object.keys(priority).length ? { priority } : {}),
    ...(score && Object.keys(score).length ? { score } : {}),
  };
  const v = validateRun(JSON.parse(JSON.stringify(raw)), member);
  return v.ok
    ? { ok: true, run: raw, file: fileFor(member, name), json: JSON.stringify(raw, null, 2) + "\n" }
    : v;
}

// The run list for the dropdown. If index.json is missing or broken, each member falls back to its
// main file so the public button keeps working.
export async function loadIndex(fetchFn = (...a) => fetch(...a)) {
  try {
    const res = await fetchFn(new URL("./data/recorded/index.json", import.meta.url), {
      cache: "no-cache",
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const raw = await res.json();
    if (!raw || typeof raw.runs !== "object") throw new Error("bad shape");
    const runs = {};
    for (const [member, list] of Object.entries(raw.runs)) {
      if (!ID.test(member) || !Array.isArray(list)) continue;
      runs[member] = list
        .filter((x) => x && memberOfFile(x.file) === member)
        .map((x) => ({ file: x.file, name: runLabel(x.file, x.name) }));
    }
    return { ok: true, runs };
  } catch (e) {
    return { ok: false, runs: null, error: "The list of recorded runs could not be loaded." };
  }
}
export const runsFor = (index, memberId) =>
  index?.runs ? index.runs[memberId] || [] : [{ file: `${memberId}.json`, name: MAIN_NAME }];

export async function loadRun(memberId, file, fetchFn = (...a) => fetch(...a)) {
  if (typeof file === "function") [file, fetchFn] = [undefined, file];
  file ||= `${memberId}.json`;
  if (!ID.test(String(memberId)) || memberOfFile(file) !== memberId)
    return { ok: false, error: "Unknown member or run file." };
  try {
    const res = await fetchFn(new URL(`./data/recorded/${file}`, import.meta.url), {
      cache: "no-cache",
    });
    if (res.status === 404)
      return { ok: false, missing: true, error: "No recorded run exists for this member yet." };
    if (!res.ok)
      return { ok: false, error: `The recorded run could not be loaded (HTTP ${res.status}).` };
    let raw;
    try {
      raw = await res.json();
    } catch {
      return { ok: false, error: "The recorded run file is not valid JSON." };
    }
    const v = validateRun(raw, memberId);
    return v.ok
      ? { ok: true, run: { ...v.run, file } }
      : { ok: false, error: "The recorded run file is invalid. " + v.error };
  } catch {
    return { ok: false, error: "The recorded run could not be loaded (network error)." };
  }
}

// The agent-style items for one Member line of a recorded run, as applyTags() expects.
export const runItems = (run, turn) =>
  (run.tags[turn] || []).map((tag) => ({
    tag,
    source: "transcript",
    turn,
    evidence: run.transcript[turn - 1][1],
    priority: run.priority?.[tag] || "",
    score: run.score?.[tag] ?? null,
  }));
