# Architecture

## Data flow

1. **Lookup** (`find`) selects a member from `M`, loads that member's transcript, and calls `clr`, which tags the member record (`tagProfile`) and applies the result. If a recording or uploaded transcript is on screen it stays, and `rebuild` recomputes the suggestions with the new member's profile.
2. **Transcript.** Lines reach the page in one of three ways, all ending in the same `applyTags` call for each Member line:
   - **Live recording** (`startRecording` and the functions after it): the browser's speech recognition turns microphone audio into lines; each final phrase becomes an unlabeled line (speaker `""`), and every such line is tagged.
   - **Uploaded files** (`addFiles`, `processSession`): `parseTranscript` reads the file, `detectLang` names its language, and the lines are tagged one by one behind a progress bar.
   - **Sample replay** (`line`): reveals the member's sample call one line at a time, with tags from a recorded agent run (or the live agent in admin mode).
3. **Applying tags** (`applyTags`) matches tags to catalog rows (`matchTags`) and records them on `sug`, keyed by `resource_id`. This is the seam: it accepts exactly what the real agent will return (see below).
4. **Rendering** (`draw`) turns `sug` into suggestion cards (`cardParts` in `src/card.js`), detected concerns (one per member line that first produced a suggestion, linked to its line) and the pending list. Each card is tagged by source. Member lines in the transcript are rendered with `highlight` (`src/transcript.js`), which marks the words the keyword rules matched.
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
| `sessions` | Recordings and uploaded transcripts in this page (see below)                                             |
| `active`   | The session shown in the transcript panel, or `null` for the member's sample call                        |
| `rs`       | The recording in progress: speech recognizer, paused or running, elapsed time                            |
| `speaker`  | Who is speaking now during a recording: `"Rep"` or `"Member"`                                            |

## Recordings and uploaded transcripts

Each recording or uploaded file is a **session**:

```js
{ id, kind: "file" | "recording", name, lang, langName,
  lines: [["Rep" | "Member" | "", text, seconds?]],   // "" = speaker unknown (recordings); seconds from the start of the call
  items: [{ tag, source: "transcript", turn, evidence }],   // what tagging returned, per Member line
  status: "queued" | "processing" | "recording" | "done", done, total, notes: [] }
```

Showing a session (`showSession`) clears the suggestions and re-applies the profile tags and the session's `items`, so switching between files is instant and needs no new tagging. Deleting the session on screen leaves only the profile suggestions. `tagFor` tags one Member or unlabeled line (unlabeled lines go to the agent as the member's): the keyword rules (`tagLine`) on the public site, or the agent in Live agent mode (in the same one-at-a-time queue as the sample call). Switching a labelled line's speaker (`flip`, for uploads whose labels were guessed or wrong) drops that line's items, tags it again if it is now a Member line, and `rebuild` recomputes the suggestions while keeping the representative's selections.

**Live recording** uses the Web Speech API (`SpeechRecognition`, `webkitSpeechRecognition` in Chrome and Safari) with `continuous` and `interimResults` on. Words still being recognised show in grey (hidden from screen readers); each final result becomes an unlabeled line, timestamped with the elapsed time when the phrase started. The status line shows when the microphone has started and when speech is heard, and a hint appears if the microphone has not started after four seconds. Browsers end recognition after silence or about a minute; the end handler restarts it unless the recording is paused, finishing, or failed (a blocked microphone, no microphone, no network, unsupported language, or more than five restarts within a second each). **Done recording** stops the recognizer, keeps any last final phrase, and marks the session done, which shows the download button. A recording with no lines is dropped.

**Uploads** go through `decodeText` (UTF-8, UTF-16 with a BOM, else Windows-1252) and `parseTranscript`, which reads speaker labels in several languages, `[mm:ss]` times, WebVTT voices and SRT cues, joins unlabelled lines to the line before, and skips `#` notes. When no label is recognised but at least two labels appear (such as "Speaker 1" and "Speaker 2"), the first is taken as the representative and a note says so. A file with no labels at all keeps each line as an unlabeled line. Files are processed one after another (`queueProcess`); a short pause per line on the public site lets the transcript and the progress bar fill in visibly.

**Download** (`toTxt`) writes `#` header lines (date, length, member, language, detected concerns) and one `[mm:ss]` line per turn, with `Representative:` or `Member:` when the speaker is known, so the file can be uploaded again unchanged.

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

Member lines are tagged by the agent service in `agent/` (Cloud Run, Gemini) or by the keyword rules. The ways a call runs:

- **Public: keyword rules.** Recordings and uploads are tagged in the browser by `src/data/tag-rules.js`, whose rules list keywords in English, Spanish, Chinese, Vietnamese, Tagalog and Korean. Nothing is sent to the agent.
- **Public: recorded replay.** `src/recorded.js` loads `src/data/recorded/<member>.json`, a saved real agent run, validates it, and `app.js` feeds each Member line's saved tags to `applyTags`. Nothing is sent to the agent. Cards are recomputed from the tags and the current catalog.
- **Admin: live agent.** `src/admin.js` unlocks only when `POST /auth` accepts the admin code (checked by the server; the code lives only in the tab's `sessionStorage`). Live mode sends each Member line (of the sample call, a recording or an upload) through `src/agent-client.js`, with the code in the `x-admin-code` header. A clean, complete live run of the sample call can be saved as a new recorded run.

Settings are in `src/config.js` (`url`, `timeoutMs`, `maxCalls`, `contextLines`); there is no secret. With `url` empty the keyword rules in `src/data/tag-rules.js` are used, so a fresh clone and the tests run with no cloud setup.

- **What is sent (live):** each new Member line plus up to `contextLines` earlier lines, as `{ turn, speaker, text }`, with the member's name, ID, phone, date of birth and address (and any phone number or email in the words) replaced by `[removed]` first. Representative lines are never tagged.
- **What comes back:** `{ items: [{ tag, source, turn, evidence }], remaining, limit, model }`. The client keeps only tags for the new line, normalizes them (`normTag`), and uses the real line as the evidence. The service drops any tag outside the catalog vocabulary.
- **Server gate:** every `/tag` and `/auth` call must carry the code (`ADMIN_CODE`, compared in constant time); no code configured means the service refuses everything; repeated wrong codes lock the client out; `DAILY_LIMIT` caps model calls per UTC day per instance (in memory, so it resets on restart).
- **Profile tags** (`tagProfile`) always come from local rules: they read structured fields, so they need no model and no member data leaves the browser.
- **Failure handling (live):** a network error, bad reply, timeout, refused code or reached limit falls back to the keyword rules for that line, and the status line says why. A run with any fallback line cannot be saved as a recorded run. If the server stops accepting the code the console locks itself.
- **Order:** live calls run one at a time so cards keep the first line that produced them; answers for a transcript that has since been reset are dropped.

Tags use this shape either way:

```js
{ tag: "payment_difficulty", source: "transcript", turn: 2, evidence: "the member's words" }
{ tag: "outstanding_balance", source: "profile", evidence: "Balance on record: ..." }
```

Tags must come from the catalog's `matching_tags` vocabulary (`catalog.vocabulary`; `agent/make_vocab.py` writes it to `agent/vocabulary.json` for the service, so rerun it and redeploy when the CSV's tags change). The service cannot take the full list as a schema enum (the API rejects 143 values), so it lists the tags in the prompt and filters the reply.

1. The matching rule is `matchTags`: a resource is selected when it shares at least one tag; more shared tags rank first; ties keep catalog order. The Python matcher should apply the same rule to the same CSV, or return `resource_id`s and let the page look the rows up.
2. Add a confidence threshold in `applyTags` if the agent returns one.

Other replacements keep the same shapes:

- Speech-to-text with speaker labels: the browser's recognizer cannot tell voices apart. A cloud service with speaker diarization (Google Cloud Speech-to-Text, AWS Transcribe, Deepgram, AssemblyAI) behind a small server that holds its key could replace the recognizer in `spawn()`; push `["Rep" | "Member", text, seconds]` lines instead of unlabeled ones and only Member lines will be tagged.
- Assistant replies: replace `ans()` (representative) with a model call.
- Keep representatives in the loop: suggestions should never reach the member message without being selected and sent.
