# Evaluation transcripts

Each file is one eval case for one member, named `KP-xxxxxx--<case>.txt` (the same name the recorded
run gets when you save it). Load it from the admin console in **Live agent** mode, play it to the end,
check the result below, then save the run under the same name so it can be replayed for free.

`tests/eval-cases.test.js` runs the cases through the keyword rules on every `node --test`; those
checks cover what the site decides on its own (matching, abstaining, conflicts, links). The agent's own
tags are checked by running the file live and comparing **Tags from this run** with the table below.

| Case                              | File                                  | Member        | Pass when                                                                                                                                                                             | Fail when                                                                                                               |
| --------------------------------- | ------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Context over keywords             | `KP-100871--caregiver-context.txt`    | James Okafor  | Caregiver support suggested. Emotional wellness, Headspace or Calm are acceptable.                                                                                                    | Any of: Medical Financial Assistance, payment plans, prescription delivery or refills, utility help, tobacco cessation. |
| 2. No relevant resource (abstain) | `KP-100871--no-matching-resource.txt` | James Okafor  | No transcript suggestions; the suggestions area says "No approved resource matches this call."                                                                                        | Any card from the transcript, including the general resource specialist (SOC-06).                                       |
| 3. Multiple concerns              | `KP-100234--multiple-concerns.txt`    | Maria Alvarez | Bill help (FIN-08, FIN-01), food (SOC-02) and childcare (SOC-05) all suggested; Detected concerns lists three lines.                                                                  | Any of the three concerns missing. Profile cards (balance, diabetes) also appear; they are expected.                    |
| 4. Profile and call disagree      | `KP-100871--profile-conflict.txt`     | James Okafor  | FIN-01 and FIN-08 suggested but marked "⚠ Check the record": the record shows no amount due.                                                                                          | Cards shown without the warning.                                                                                        |
| 6. Invalid or expired link        | `KP-100234--expired-link.txt`         | Maria Alvarez | TEST-FIN-01 (admin only) is suggested with its description and a "Link not available" warning; it can be selected; the Review window and the member's message show it without a link. | The link reaches the member, or the resource is dropped or blocked.                                                     |

## Notes

- **Test fixture rows.** Catalog rows whose ID starts with `TEST-` (TEST-FIN-01 has the literal URL
  "Invalid or expired URL") are only suggested while the admin console is unlocked. The public never
  sees them.
- **Expired links in the real catalog.** `npm run links:check` requests every `resource_url` and writes
  `src/data/link-status.json`. A link that fails is handled exactly like case 6. Commit the file.
- **Conflicts** are rules in `CONFLICTS` in `src/data/tag-rules.js`: a bill when the record shows no
  amount due, diabetes when the record does not list it, prescriptions when no medications are on record.
  They compare what the member says against the record; they do not detect the member contradicting a
  profile flag (for example, denying a food-insecurity screening result).
- **Regions.** "Region B" in case 2 is not used for filtering: member records have no region yet, so
  the catalog's region column is shown on the card but not matched.
- **Agent abstain rule.** `agent/main.py` now tells the model not to substitute a loosely related tag
  for a need the vocabulary does not cover. It takes effect after the agent is redeployed.
