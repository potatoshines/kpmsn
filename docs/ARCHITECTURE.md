# Architecture

## Data flow

1. **Lookup** (`find`) selects a member from `M`, loads that member's transcript, and calls `clr`, which tags the member record (`tagProfile`) and applies the result.
2. **Playback** (`line`) reveals one transcript line at a time. For each member line, `tagLine` returns tags with the line as evidence.
3. **Applying tags** (`applyTags`) matches tags to catalog rows (`matchTags`) and records them on `sug`, keyed by `resource_id`. This is the seam: it accepts exactly what the real agent will return (see below).
4. **Rendering** (`draw`) turns `sug` into suggestion cards (`cardParts` in `src/card.js`), detected concerns (one per member line that produced a suggestion) and the pending list. Each card is tagged by source.
5. **Approval** is the `sel` set. **Review** toggles a floating editor (`review`, `closeRev`) over the draft in `dr`; the representative can edit the opening message, each description, and the closing note, or remove items. **Preview** renders the same markup the member will get (`fuHtml(final())`) in a temporary dialog and sends nothing.
6. **Send** (`sendFollowUp`) renders the edited text, not the original resource text, as a one-way message in the member view. It works whether or not the editor was opened. The member side has no input, buttons or replies.

## State (module scope in `app.js`)

| Name       | Purpose                                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `m`        | Active member                                                                                            |
| `txt`, `i` | Loaded transcript and playback index                                                                     |
| `catalog`  | Resource catalog loaded from the CSV (`src/data/catalog.js`)                                             |
| `sug`      | Suggestions by `resource_id`: `{ tr?, at?, tt?, pf? }` (quote, line, that line's tags, profile evidence) |
| `sel`      | Resources the representative selected                                                                    |
| `flt`      | Suggestion source filter: `all`, `tr` or `pf`                                                            |
| `dr`       | Editable draft: `{ intro, items: { id: { d } }, note }`                                                  |

## Resource catalog

`src/data/kp_resource_opportunity_catalog.csv` is the single source of truth for resources. `loadCatalog` fetches it at startup (so the site must be served over HTTP) and `buildCatalog` validates it:

| Column                    | Required | On the card                                                          |
| ------------------------- | -------- | -------------------------------------------------------------------- |
| `resource_id`             | yes      | Key. Rows without one, or duplicates, are skipped with a note        |
| `resource_name`           | yes      | Card title. If empty: "Resource name not available", flagged         |
| `description`             | no       | Description. Left out when empty                                     |
| `matching_tags`           | yes      | Not shown. What agent tags are matched against                       |
| `eligibility_description` | no       | Eligibility. Left out when empty                                     |
| `resource_url`            | yes      | Program link. If empty or not http(s): "Link not available", flagged |
| `region`                  | no       | Region. Left out when empty                                          |

Cells that are blank, `N/A`, `null`, `nan` or `none` count as empty. A flagged card cannot be added to a follow-up. Row problems are listed in the browser console; a file that cannot be loaded or has no `resource_id` or `matching_tags` column shows an error in the suggestions area and the rest of the app keeps working. Eligibility is shown only on the representative's cards ("good to know" when present). The member's message and chat carry just the resource name, description and link.

## The tagging agent

Member lines are tagged by the agent service in `agent/` (Cloud Run, Gemini). Two ways a call runs:

- **Public (default): recorded replay.** `src/recorded.js` loads `src/data/recorded/<member>.json`, a saved real agent run, validates it, and `app.js` feeds each Member line's saved tags to `applyTags`. Nothing is sent to the agent. Cards are recomputed from the tags and the current catalog.
- **Admin: live agent.** `src/admin.js` unlocks only when `POST /auth` accepts the admin code (checked by the server; the code lives only in the tab's `sessionStorage`). Live mode sends Member lines through `src/agent-client.js` in batches of `batchLines` (one call per batch; small talk such as "Okay, thanks" is skipped), with the code in the `x-admin-code` header. A clean, complete live run can be saved as a new recorded run.

Settings are in `src/config.js` (`url`, `timeoutMs`, `maxCalls`, `contextLines`, `batchLines`); there is no secret. With `url` empty the keyword rules in `src/data/tag-rules.js` are used, so a fresh clone and the tests run with no cloud setup.

- **What is sent (live):** the batch's Member lines, the lines between them and up to `contextLines` earlier lines, as `{ turn, speaker, text }`, plus `tag_turns` (the lines to tag; the rest is context), with the member's name, ID, phone, date of birth and address (and any phone number or email in the words) replaced by `[removed]` first. Representative lines are never tagged. Also `known_needs`: the agent's own descriptions of the needs it found earlier in this call (up to 20), so it reports only new or changed needs; repeats would cost output tokens and an extra check. No profile data is sent.
- **What comes back:** `{ items: [{ need, support, tag, sim, source, turn, evidence, score, priority }], needs, remaining, limit, model, usage }`. The service works in three steps, so a call costs the same however large the catalog gets. First the model reads the call with a fixed prompt (it never sees the catalog) and describes each need in plain words, with evidence and a 1–10 urgency `score` (`priority` is the level derived from it). Then semantic search narrows the catalog to each need's few nearest resources: the need is embedded and compared with the catalog's names, descriptions and tags (embedded once per catalog version, never eligibility or links). Last, a short check call shows the model only those candidates (`CHECK_OPTIONS`, at least `MATCH_FLOOR` similar; name and description only) and keeps those that directly help, since similarity alone cannot tell "financial assistance for an electric bill" from medical-bill assistance. Neither model call grows with the catalog. Each kept resource comes back as the tag only that resource has, so the site's tag matching selects exactly it. `needs` lists every need with its five nearest resources, for the evals' `--tune`.
- **Server gate:** every `/tag` and `/auth` call must carry the code (`ADMIN_CODE`, compared in constant time); no code configured means the service refuses everything; repeated wrong codes lock the client out; `DAILY_LIMIT` caps model calls per UTC day per instance (in memory, so it resets on restart).
- **Profile tags** (`tagProfile`) always come from local rules: they read structured fields, so they need no model and no member data leaves the browser.
- **Failure handling (live):** a network error, bad reply, timeout, refused code or reached limit falls back to the keyword rules for that line, and the status line says why. A run with any fallback line cannot be saved as a recorded run. If the server stops accepting the code the console locks itself.
- **Order:** live calls run one at a time so cards keep the first line that produced them; answers for a transcript that has since been reset are dropped.

Tags use this shape either way (`need`, `score` and `priority` come only from the agent; the keyword rules leave them out, so those cards are unrated and rank below scored ones from 4 up):

```js
{ tag: "payment_difficulty", source: "transcript", turn: 2, evidence: "the member's words", need: "...", score: 8, priority: "high" }
{ tag: "outstanding_balance", source: "profile", evidence: "Balance on record: ..." }
```

`agent/make_vocab.py` writes `agent/vocabulary.json` from the CSV: each resource's id, name, description, tags, and the one tag only it has (it stops with an error if a resource has none). The model never sees this file; only the semantic search uses it. Rerun it and redeploy when the CSV changes. For a large catalog, run `python main.py embed` in `agent/` before deploying, so instances load `catalog_vectors.npz` instead of embedding the catalog on their first call.

1. The matching rule is `matchTags`: a resource is selected when it shares at least one tag; more shared tags rank first; ties keep catalog order. The Python matcher should apply the same rule to the same CSV, or return `resource_id`s and let the page look the rows up.
2. Add a confidence threshold in `applyTags` if the agent returns one.

Other replacements keep the same shapes:

- Assistant replies: replace `reply()` in `src/assistant.js` with a model call.
- Keep representatives in the loop: suggestions should never reach the member message without being selected and sent.
