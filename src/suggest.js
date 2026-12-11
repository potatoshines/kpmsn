// Turns tag items into suggestion cards. Shared by the site (app.js) and the eval runner
// (scripts/evals.mjs), so an eval scores exactly the cards a representative would see.
//
// items: [{ tag, source: "transcript" | "profile", turn?, evidence, score?, priority? }]
// sug:   { [resource_id]: { tr?, at?, tt?, pf?, pri? } }, filled in place, one entry per resource.
//   tr/at/tt  the first transcript line that produced the card: quote, line number, matched tags
//   pf        the profile evidence, when the member record also selects it
//   pri       the highest priority the agent gave any of its tags ("" when not rated)
//   score     the highest 1-10 urgency score the agent gave any of its tags (absent when none)
import { matchTags, normTag } from "./data/catalog.js";

// Cards sort by the agent's 1-10 score, highest first. Saved runs from before scores rank by their
// level (high 9, medium 5.5, low 2). Unrated cards (profile-only, keyword rules) count as 3.5: after
// any medium need, before any low one. Ties keep call order.
export const RANK = { high: 0, medium: 1, "": 2, low: 3 };
export const higher = (a = "", b = "") => (!b ? a : !a || RANK[b] < RANK[a] ? b : a);
const LEVEL = { high: 9, medium: 5.5, low: 2 };
export const rankScore = (s) => s.score ?? LEVEL[s.pri] ?? 3.5;
export const comparePriority = (sug, a, b) => rankScore(sug[b]) - rankScore(sug[a]);

export function addSuggestions(sug, catalog, items) {
  const groups = new Map();
  for (const it of items) {
    const key = it.source == "profile" ? "pf" : "tr" + it.turn;
    (groups.get(key) || groups.set(key, []).get(key)).push(it);
  }
  for (const [key, g] of groups)
    for (const hit of matchTags(
      catalog,
      g.map((x) => x.tag),
    )) {
      const why = g.find((x) => hit.tags.includes(normTag(x.tag))),
        s = sug[hit.id] || (sug[hit.id] = {});
      if (key == "pf") {
        if (!s.pf) s.pf = why.evidence;
      } else {
        if (!s.tr) Object.assign(s, { tr: why.evidence, at: why.turn, tt: hit.tags });
        for (const x of g)
          if (hit.tags.includes(normTag(x.tag))) {
            s.pri = higher(s.pri, x.priority);
            if (x.score && !(s.score >= x.score)) s.score = x.score;
          }
      }
    }
  return sug;
}
