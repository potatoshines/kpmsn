// Resource catalog: reads kp_resource_opportunity_catalog.csv and turns each row into the shape the
// representative cards use. The CSV is the single source of truth; nothing from it is copied into code.
//
//   resource_id, resource_name, description, matching_tags, eligibility_description, resource_url, region,
//   times_suggested, times_dismissed (made-up demo usage numbers, see src/stats.js; optional)
//
// Required: resource_name. Without it the card is flagged and cannot be shared.
// resource_url: when it is missing, not a web address, or marked unreachable in link-status.json, the
// resource is still suggested and can be shared by name and description, but the link is left out of
// the member's follow-up and the representative sees a warning.
// Optional: description, eligibility_description and region. When empty the card leaves them out.
// Eval cases can mark a real row's link as broken for that case only (src/data/fixtures.json); the
// catalog file itself is never changed for testing.
// matching_tags is what the tagging agent's tags are matched against (see matchTags).

export const CATALOG_URL = new URL("./kp_resource_opportunity_catalog.csv", import.meta.url);
// Link validation results (scripts/check-links.mjs). Not part of the dataset; optional.
export const LINK_STATUS_URL = new URL("./link-status.json", import.meta.url);

const COLUMNS = [
  "resource_id",
  "resource_name",
  "description",
  "matching_tags",
  "eligibility_description",
  "resource_url",
  "region",
];
const ISSUE_TEXT = {
  name_missing: "resource_name is empty",
  link_missing: "resource_url is empty",
  link_invalid: "resource_url is not a valid http(s) link",
  link_unreachable: "resource_url failed the last link check",
};

// Spreadsheet exports often write "empty" as N/A, null or nan; treat those as empty too.
const EMPTY = /^(?:|n\/a|#n\/a|nan|null|none|-|—)$/i;
const clean = (v) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return EMPTY.test(s) ? "" : s;
};

// Tags compare case-insensitively with spaces and hyphens folded to underscores, so the agent may
// return "Payment Difficulty" and still match payment_difficulty.
export const normTag = (t) =>
  String(t ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
export const humanTag = (t) => {
  const s = normTag(t).replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

// RFC 4180: quoted cells, "" for a quote, commas and line breaks inside quotes, CRLF or LF, BOM.
export function parseCsv(text) {
  const s = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw new Error("The catalog file has an unterminated quote.");
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

// Only web links are allowed: a catalog cell must never become a javascript: or data: link.
export function safeUrl(v) {
  const s = clean(v);
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

export function normalizeRow(raw) {
  const rawUrl = clean(raw.resource_url),
    url = safeUrl(rawUrl),
    name = clean(raw.resource_name),
    issues = [];
  if (!name) issues.push("name_missing");
  if (!rawUrl) issues.push("link_missing");
  else if (!url) issues.push("link_invalid");
  return {
    id: clean(raw.resource_id),
    name,
    description: clean(raw.description),
    eligibility: clean(raw.eligibility_description),
    url,
    badUrl: rawUrl && !url ? rawUrl : "", // shown to the representative as text, never as a link
    linkNote: "",
    region: clean(raw.region),
    uses: {
      suggested: Math.max(0, parseInt(raw.times_suggested, 10) || 0),
      dismissed: Math.max(0, parseInt(raw.times_dismissed, 10) || 0),
    },
    tags: [
      ...new Set(
        String(raw.matching_tags ?? "")
          .split(/[,;|]/)
          .map(normTag)
          .filter(Boolean),
      ),
    ],
    issues,
  };
}

export function emptyCatalog() {
  return {
    rows: [],
    byId: new Map(),
    byTag: new Map(),
    order: new Map(),
    vocabulary: [],
    problems: [],
    get: () => undefined,
    idsForTag: () => [],
  };
}

// Throws when the file cannot be used at all. Row-level problems never throw: the row is kept and
// flagged (missing name or link) or skipped (no id, duplicate id), and a note goes into `problems`.
// linkStatus: { checkedAt, links: { "<resource_id>": { ok: false, code?, error?, checkedAt? } } }
export function buildCatalog(text, linkStatus) {
  const table = parseCsv(text);
  if (!table.length) throw new Error("The catalog file is empty.");
  const head = table[0].map((h) => h.trim().toLowerCase());
  for (const c of ["resource_id", "matching_tags"])
    if (!head.includes(c)) throw new Error(`The catalog file has no "${c}" column.`);
  const problems = COLUMNS.filter((c) => !head.includes(c)).map((c) => `Column "${c}" is missing.`);
  const rows = [],
    byId = new Map(),
    byTag = new Map(),
    order = new Map();
  table.slice(1).forEach((cells, n) => {
    const r = normalizeRow(Object.fromEntries(head.map((h, j) => [h, cells[j] ?? ""])));
    if (!r.id) {
      problems.push(`Data row ${n + 1}: no resource_id, skipped.`);
      return;
    }
    if (byId.has(r.id)) {
      problems.push(`${r.id}: duplicate resource_id, later row skipped.`);
      return;
    }
    const ls = linkStatus?.links?.[r.id];
    if (r.url && ls && ls.ok === false) {
      r.badUrl = r.url;
      r.url = "";
      r.issues.push("link_unreachable");
      const why = ls.code ? `HTTP ${ls.code}` : String(ls.error || "no response"),
        when = String(ls.checkedAt || linkStatus.checkedAt || "").slice(0, 10);
      r.linkNote = ls.fixture ? why : when ? `${why}, checked ${when}` : why;
      r.linkFixture = !!ls.fixture;
    }
    if (r.issues.length)
      problems.push(`${r.id}: ${r.issues.map((i) => ISSUE_TEXT[i]).join("; ")}.`);
    if (!r.tags.length) problems.push(`${r.id}: no matching_tags, so it can never be suggested.`);
    order.set(r.id, rows.length);
    rows.push(r);
    byId.set(r.id, r);
    r.tags.forEach((t) => (byTag.get(t) || byTag.set(t, []).get(t)).push(r.id));
  });
  return {
    rows,
    byId,
    byTag,
    order,
    vocabulary: [...byTag.keys()].sort(),
    problems,
    get: (id) => byId.get(id),
    idsForTag: (t) => byTag.get(normTag(t)) || [],
    // The same catalog with extra link results on top (an eval case's fixture).
    withLinkStatus: (links) =>
      buildCatalog(text, { ...linkStatus, links: { ...(linkStatus?.links || {}), ...links } }),
  };
}

export async function loadCatalog(url = CATALOG_URL, statusUrl = LINK_STATUS_URL) {
  const [res, ls] = await Promise.all([
    fetch(url),
    fetch(statusUrl, { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);
  if (!res.ok) throw new Error(`The catalog file could not be loaded (HTTP ${res.status}).`);
  return buildCatalog(await res.text(), ls);
}

// Which catalog rows do these tags select? A row is selected when it shares at least one tag, and
// rows sharing more tags come first (ties keep catalog order). The Python matcher uses the same rule.
export function matchTags(catalog, tags) {
  const hits = new Map();
  for (const t of tags)
    for (const id of catalog.idsForTag(t))
      (hits.get(id) || hits.set(id, new Set()).get(id)).add(normTag(t));
  return [...hits]
    .map(([id, set]) => ({ id, tags: [...set] }))
    .sort(
      (a, b) => b.tags.length - a.tags.length || catalog.order.get(a.id) - catalog.order.get(b.id),
    );
}
