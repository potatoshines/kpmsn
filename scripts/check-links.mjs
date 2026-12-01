// Link validation: checks every resource_url in the catalog and writes src/data/link-status.json.
// The site reads that file and treats a failed link like a missing one: the resource can still be
// suggested and shared, but the member's follow-up leaves the link out and the representative is warned.
//
//   npm run links:check          check every link (one request each, run it before a release)
//
// The result is not part of the catalog dataset; the CSV is never changed. Commit link-status.json.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildCatalog } from "../src/data/catalog.js";

const dataDir = fileURLToPath(new URL("../src/data/", import.meta.url));
const catalog = buildCatalog(readFileSync(dataDir + "kp_resource_opportunity_catalog.csv", "utf8"));
const TIMEOUT = 15000;

async function check(url) {
  for (const method of ["HEAD", "GET"]) {
    try {
      const res = await fetch(url, {
        method,
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT),
        headers: { "user-agent": "resource-link-check/1.0" },
      });
      if (res.ok) return { ok: true, code: res.status };
      if (method === "GET" || ![403, 405, 501].includes(res.status))
        return { ok: false, code: res.status };
    } catch (e) {
      if (method === "GET")
        return { ok: false, error: e.name === "TimeoutError" ? "timeout" : "no response" };
    }
  }
}

const checkedAt = new Date().toISOString(),
  links = {};
const rows = catalog.rows.filter((r) => r.url);
for (const r of rows) {
  const v = await check(r.url);
  links[r.id] = { ...v, checkedAt };
  console.log(`${v.ok ? "ok  " : "FAIL"} ${r.id} ${v.code || v.error}`);
}
writeFileSync(dataDir + "link-status.json", JSON.stringify({ checkedAt, links }, null, 2) + "\n");
const bad = Object.values(links).filter((x) => !x.ok).length;
console.log(`${rows.length} links checked, ${bad} failed. Wrote src/data/link-status.json.`);
