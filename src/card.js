// Rendering of one catalog row for the representative's suggestion card.
// Order: description, eligibility, region, then the program link last. Optional fields (description,
// eligibility, region) are left out when empty, so there is never a label with nothing after it.
// A missing name is NOT left out: the card says so, is flagged, and cannot be added to a follow-up.
// A missing, invalid or unreachable link is NOT hidden either: the card warns the representative, and
// the resource can still be shared by name and description, without a link.

export const esc = (s) =>
  String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
// For values placed inside an HTML attribute (href, data-*): also escape quotes.
export const escAttr = (s) => esc(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const nameOf = (r) => r.name || `Name not available (${r.id})`;
export const isFlagged = (r) => r.issues.includes("name_missing");
// Why the program link cannot be used, or "" when it is fine.
export function linkProblem(r) {
  if (r.issues.includes("link_missing")) return "the catalog has no link for this resource";
  if (r.issues.includes("link_invalid")) return "the catalog link is not a valid web address";
  if (r.linkFixture) return `this test case marks the link as ${r.linkNote || "broken"}`;
  if (r.issues.includes("link_unreachable"))
    return `the link failed the last check${r.linkNote ? ` (${r.linkNote})` : ""}`;
  return "";
}

export function cardParts(r) {
  const flagged = isFlagged(r),
    noLink = linkProblem(r),
    parts = [];
  const title = r.name
    ? `<b>${esc(r.name)}</b>`
    : `<b class="flag">⚠ Resource name not available</b>`;
  if (r.description) parts.push(`<p><b>Description:</b> ${esc(r.description)}</p>`);
  if (r.eligibility) parts.push(`<p class="mut"><b>Eligibility:</b> ${esc(r.eligibility)}</p>`);
  if (r.region) parts.push(`<p class="mut"><b>Region:</b> ${esc(r.region)}</p>`);
  // The link is always the last item on the card.
  parts.push(
    r.url
      ? `<p class="lnk"><a href="${escAttr(r.url)}" target="_blank" rel="noopener">Open program link <span aria-hidden="true">↗</span></a></p>`
      : `<p class="flag">⚠ Link not available: ${esc(noLink)}.${r.badUrl ? ` <span class="mut">Catalog value: ${esc(r.badUrl)}</span>` : ""} The member’s follow-up will leave the link out; share the resource by name.</p>`,
  );
  if (flagged)
    parts.push(
      `<p class="mut">Catalog ID ${esc(r.id)}. This cannot be added to a follow-up until the catalog row is fixed.</p>`,
    );
  return { title, body: parts.join(""), flagged, noLink };
}
