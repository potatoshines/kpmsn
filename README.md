# KP Member Success Navigator

A UC Berkeley Fung Fellowship Project | Fall 2026

Developed by _The A Team_: Shin Aung, Aditya Sudarshan, Ash Htet, and Ayumi Hermosillo.

Industry Partner: Kaiser Permanente

A prototype dashboard for health-plan customer-service representatives. A rep looks up a member, follows the call transcript, reviews suggested resources, and sends the member a one-way follow-up with only the items they approve.

> **Prototype.** All members, records and transcripts are fictional. Call analysis uses an AI agent on Cloud Run: Gemini describes each need, and semantic search plus a short check match it to the resource catalog. The public site only replays saved agent runs, so it costs nothing; live agent calls need an admin code. Not affiliated with or connected to Kaiser Permanente.

## What it does

**For everyone (public site)**

- Look up one of three fictional members, pick a saved call in **Transcript**, and press **Recording** to replay it. Nothing is sent anywhere.
- Suggested resources come from the catalog, each marked **Call transcript** or **Member profile**.
- Cards warn the rep when something needs a second look:
  - **⚠ Check the record**: the member says something the record contradicts (for example, a bill when the record shows $0 due).
  - **⚠ Link unavailable**: the resource can still be shared, but the member's message leaves the link out.
  - **No approved resource matches this call**: nothing from the call matched, so nothing is suggested.
- **Review** opens the follow-up exactly as the member will see it. Edit the text in place, then **Save**, **Restore draft** or **Send now**. **Send** sends without reviewing.
- Each card has a tiny usage number: how many times that resource has been suggested and dismissed (demo numbers). Hover it for details.
- The member view shows the message: name, description and link for each approved item. Members can't reply.

**For admins** (the lock icon, top right; the server checks the code)

- **Live agent** mode sends Member lines to the agent in batches of 3 (costs credits) and skips small talk like "Okay, thanks". **Recorded replay** stays free.
- Load a `.txt` transcript, **Step**, **Reset**, and an agent-call meter.
- **Priority:** the agent scores each need from 1 to 10 for urgency (8–10 high, 4–7 medium, 1–3 low). Cards sort by score, highest first, and show it: **High priority · 9/10** or **Priority 5/10**. Cards from the member profile have no score and sit after medium needs, before low ones. Saved runs keep the scores; runs saved before scores sort by their level (high, medium, low).
- **Tags from this run** (small, under the transcript) lists the tags for each Member line.
- **Save this run** turns a live run into a free replay for everyone (see below).
- Eval cases can mark a real catalog link as broken for that case only (`src/data/fixtures.json`).

## Run locally

No build step:

```bash
npm start            # serves http://localhost:5173 and refreshes the saved-run list
node --test tests/*.test.js
npm run format       # Prettier (after npm install)
```

Opening `index.html` straight from disk won't work; the catalog loads over HTTP. Agent tests: `pip install -r agent/requirements.txt pytest`, then `pytest agent`.

## Transcript files

One line per turn:

```txt
Rep: Thank you for calling Member Services. How can I help?
Member: I got a medical bill and I can't afford the full amount right now.
```

Lines not starting with `Rep:` or `Member:` are skipped. Keep each line under 600 characters and the call under 100 lines.

## Saving runs (how new calls reach the public site)

1. Unlock the admin console and choose **Live agent**.
2. Look up the member, pick a transcript or load a `.txt`, and play it to the end. Every Member line must be tagged by the agent; if one shows **keyword rules**, reset and run it again.
3. Type a name in **Save as** (empty = the member's main run) and click **Save this run**. If a run with that name exists, you're asked before it's replaced.
   - **Chrome / Edge:** the first save asks for `src/data/recorded/`; after that it writes there directly.
   - **Other browsers:** the file downloads; move it into `src/data/recorded/`.
4. Commit and push. It appears in everyone's Transcript list.

Files are named `KP-100234.json` (main run, "Member's sample") or `KP-100234--profile-conflict.json` (named variant). `src/data/recorded/index.json` is the list the dropdown reads. It's rebuilt by `npm start`, by deploys and by direct saves, so don't edit it.

Replaying a saved run is free. Re-running it live costs credits, so do that only to check whether an agent change alters the result.

## Evaluation cases

Test transcripts and their pass/fail criteria are in [tests/transcripts/](tests/transcripts/README.md), and the checks themselves in [tests/evals.js](tests/evals.js). `npm run evals` scores the saved agent runs for free; `npm run evals:live` re-tags every transcript with the agent, saves the runs and scores them in one go (add `-- --failed` to rerun only what fails). `tests/eval-cases.test.js` also checks the site's part of each case with the keyword rules on every test run.

`npm run links:check` requests every catalog link and writes `src/data/link-status.json`. Failed links get the **Link unavailable** treatment. Commit the file.

## Usage counters (demo)

Each card shows a tiny number: how many times the resource has been **suggested** (once per call) and **dismissed**. Hover it for details.

- The starting numbers are made up, for the demo. They're in the catalog CSV's `times_suggested` and `times_dismissed` columns.
- Calls in your browser tab add to them, so the numbers grow while you try the site. They go back to the made-up values in a new session.
- Nothing is sent anywhere. Real shared counts would need a server (planned).

## Project structure

```
index.html                 Page markup: workspace, member profile, member view
src/app.js                 State, rendering, events
src/card.js                Suggestion cards (fields, warnings, escaping)
src/admin.js               Admin console: unlock, run mode, call meter
src/agent-client.js        Calls the agent; redacts identifiers; falls back to keyword rules
src/recorded.js            Saved-run format, naming, validation, loading
src/run-store.js           Writes saved runs straight into the project folder (Chrome/Edge)
src/assistant.js           AI Assistant floating window (scripted replies)
src/stats.js               Suggested/dismissed counters (demo numbers + this session)
src/suggest.js             Tags to suggestion cards and priority order (shared with the evals)
src/data/
  kp_resource_opportunity_catalog.csv   The resource catalog (source of truth)
  catalog.js               Loads the catalog, applies link status, matches tags
  tag-rules.js             Keyword fallback, profile tags, record-conflict rules
  members.js               Fictional members and their built-in transcripts
  recorded/                Saved agent runs and index.json
  link-status.json         Link check results (not part of the catalog)
  fixtures.json            Per-eval-case overrides (e.g. an expired link for case 6)
scripts/                   index-runs.mjs (saved-run list), check-links.mjs, evals.mjs (agent evals)
agent/                     Agent service (FastAPI on Cloud Run): needs, semantic search, check
tests/                     Node tests; transcripts/ holds the eval cases
docs/ARCHITECTURE.md       Data flow and extension points
```

## Changing things

- **Resources:** edit the catalog CSV. Columns: `resource_id`, `resource_name`, `description`, `matching_tags`, `eligibility_description`, `resource_url`, `region`, plus `times_suggested` and `times_dismissed` (made-up demo usage numbers). A row without a name can't be shared. A row with a missing or bad link can, without the link. After any catalog change (names, descriptions or tags), run `python3 agent/make_vocab.py` and redeploy the agent. Every resource needs one tag no other row has; the script stops with an error if one doesn't.
- **Members:** add to `M` in `src/data/members.js` (`tr` transcript, `cg` care gaps, `sn` social needs) and a one-line scenario in `SC`.
- **Record conflicts:** add a rule to `CONFLICTS` in `src/data/tag-rules.js`.
- **Assistant replies:** `reply()` in `src/assistant.js` is still scripted.

## Deploying

**Website:** push to `main`. GitHub Actions publishes it to Pages (Settings, Pages, Source: GitHub Actions).

**Agent:** in Cloud Shell, from the `agent/` folder. First set the project with `gcloud config set project YOUR_PROJECT`. After the first deploy, `gcloud run deploy tag-agent --source . --region us-central1` updates the code and keeps your settings. First deploy:

```bash
gcloud run deploy tag-agent --source . --region us-central1 \
  --service-account tag-agent@YOUR_PROJECT.iam.gserviceaccount.com \
  --min-instances 0 --max-instances 1 --concurrency 4 --timeout 60 --allow-unauthenticated \
  --set-env-vars GOOGLE_GENAI_USE_ENTERPRISE=true,GOOGLE_CLOUD_PROJECT=YOUR_PROJECT,GOOGLE_CLOUD_LOCATION=global,MODEL=gemini-3.5-flash-lite,ADMIN_CODE=YOUR_CODE,DAILY_LIMIT=300,ALLOWED_ORIGINS=https://potatoshines.github.io
```

- Make a code with `openssl rand -hex 24` (no commas). Change it later with `gcloud run services update tag-agent --region us-central1 --update-env-vars ADMIN_CODE=NEW_CODE`.
- To use the agent from localhost, add `http://localhost:5173` to `ALLOWED_ORIGINS` (for a comma list: `'^@^ALLOWED_ORIGINS=a,b'`).
- Check it: `curl <service URL>/health`.
- Matching (optional, defaults shown): `MATCH_FLOOR=0.58` decides which nearest resources (up to `CHECK_OPTIONS=4`) reach the check step, which keeps only those that directly help. `CHECK=0` turns the check off and uses `MATCH_MIN=0.62`, `MATCH_MARGIN=0.06`, `MATCH_TOP=3` instead (also the fallback if a check call fails). `EMBED_MODEL=gemini-embedding-001`, `EMBED_LOCATION` (defaults to `GOOGLE_CLOUD_LOCATION`). `npm run evals -- --tune` suggests values from the last live eval run; change them with `gcloud run services update tag-agent --region us-central1 --update-env-vars MATCH_FLOOR=...` (no redeploy).
- After a catalog change: `python3 agent/make_vocab.py`, then redeploy. With a large catalog, also run `python main.py embed` in `agent/` first.

## Cost and safety

- Only live agent calls cost money: about $0.00055 per call (measured on the 10-minute test call: 12,591 tokens in and 694 out over 10 calls, including the check step; embeddings add a fraction of a cent). `npm run evals:live` prints the tokens, how many were thinking, and the cost of each run.
- Live calls need the admin code, which the service checks on every request. It's not in this repo. With no `ADMIN_CODE` set, the service refuses everything.
- Limits, strongest first:
  - Cloud Run max instances and your Google Cloud budget and quotas
  - lockout after repeated wrong codes
  - `DAILY_LIMIT` calls per day per instance (resets when the instance restarts)
  - a per-page-load cap in the browser

  Budget alerts only send email; they don't stop spending.

- Before any text leaves the browser, the member's name, ID, phone, date of birth and address are removed, including as people say them ("April 12, 1978", "22 Elm Street"), plus any phone number or email. Only Member lines are sent; profile data never is.
- **Fictional data only.** Real member data would need private endpoints, real authentication and a compliance review.

### Cost at scale

The agent runs on **Gemini 3.5 Flash-Lite** ($0.30 in / $2.50 out per 1M tokens), set by `MODEL` on the Cloud Run service.

Each agent call makes two short model requests: one reads the new Member lines and describes the needs (a fixed prompt of about 500 tokens, which no longer lists the catalog's tags), and one checks each need's few nearest resources. A tiny embedding request finds those resources. None of this grows with the catalog: 35 resources or 5,000 cost the same per call.

The full-length test call (`tests/transcripts/KP-100234--full-length-call.txt`: 10 minutes, 60 lines, 34 from the member) makes 10 agent calls. At Kaiser's reported **~12 million calls a year**, assuming a 10-minute average call:

| Setup                                                                                  | Agent calls | Per 10-min call | Per year (12M calls) |
| -------------------------------------------------------------------------------------- | ----------- | --------------- | -------------------- |
| One agent call per Member line (the original design, estimated)                        | ~34         | ~$0.018         | ~$216K               |
| Tag list in the prompt, batches of 3 (previous design, measured: 13,444 in, 470 out)   | 10          | ~$0.005         | ~$62K                |
| **Now:** needs, semantic search and check, batches of 3 (measured: 12,591 in, 694 out) | 10          | **~$0.0055**    | **~$66K**            |
| Same, on Gemini 3.1 Flash-Lite ($0.25 / $1.50, estimated)                              | 10          | ~$0.0042        | ~$50K                |
| One agent call after the call ends, batch pricing (no live suggestions, estimated)     | 1           | ~$0.001         | ~$12K                |

The current design costs about 6% more per call than the previous one, in output tokens (the need descriptions and the check), which cost about 8× input. The agent is sent the needs it already found in the call, so it does not describe them again. In exchange, the agent reads needs from context instead of matching words to tag names (all 14 evals pass), and cost no longer grows with the catalog.

That is about 33,000 calls and 330,000 agent calls a day (each up to three requests: read, embed, check) (≈4 per second on average, more at peak), well within what Cloud Run handles; Google's request quotas would need raising.

The number of calls drives cost: raise `batchLines` in `src/config.js` for fewer, later suggestions. Gemini's discounted caching needs a prompt of about 4,096 tokens, so it doesn't apply at this size. Speech-to-text, compliance and integration are not included and would likely cost more than the tagging.

## Known limitations

- The admin console only hides controls in the page; the real gate is the server checking the code.
- Record conflicts catch the member contradicting the record, not the member denying something on it (for example, "we're fine on food now").
- Members have no region, so the catalog's region is shown but not used for matching.
- An unreadable call shows the same "No approved resource matches this call" note as a real no-match; the representative is not told the transcript could not be understood.
- A partial date of birth ("born in 1978") is not redacted; removing every year would also remove dates the agent needs.
- Live agent results vary slightly from run to run (for example, extra stress-support cards next to caregiver support), so eval results can differ between runs.
- `app.js` is one large module, and `theme.css` overrides `base.css`; both are due for a split or merge.
- No automated browser tests; tests cover the catalog, cards, tag rules, saved runs and eval cases.

## License

MIT
