"""Writes agent/vocabulary.json from the catalog CSV. Run before deploying, after any catalog change.

The service matches each need the model describes to these resources by semantic search over their
name, description and tags (never eligibility or links; the model itself never sees this file). A
match is returned as the one tag only that resource has, so the site's tag matching selects exactly
that resource. For a large catalog, also run `python main.py embed` to precompute the embeddings."""
import csv, json, re, pathlib
src = pathlib.Path(__file__).parent.parent / "src/data/kp_resource_opportunity_catalog.csv"
norm = lambda t: re.sub(r"[\s-]+", "_", t.strip().lower())
rows = []
with open(src, newline="", encoding="utf-8-sig") as f:
    for row in csv.DictReader(f):
        tags = list(dict.fromkeys(norm(t) for t in re.split(r"[,;|]", row.get("matching_tags") or "") if t.strip()))
        rid, name = (row.get("resource_id") or "").strip(), (row.get("resource_name") or "").strip()
        if rid and name and tags:
            rows.append({"id": rid, "name": name, "description": (row.get("description") or "").strip(), "tags": tags})
count = {}
for r in rows:
    for t in r["tags"]:
        count[t] = count.get(t, 0) + 1
for r in rows:
    own = [t for t in r["tags"] if count[t] == 1]
    if not own:
        raise SystemExit(f"{r['id']} has no tag of its own; add one to its matching_tags so it can be chosen.")
    r["tag"] = own[0]
out = pathlib.Path(__file__).parent / "vocabulary.json"
out.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
print(f"{len(rows)} resources, {len(count)} tags -> {out}")
