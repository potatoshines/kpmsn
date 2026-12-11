# Eval transcripts

Each file is one test case for the member in its name (`KP-100871--…` means James Okafor). The eval
list, with each case's pass/fail checks, is [tests/evals.js](../evals.js).

## Running the evals

```bash
npm run evals                                  # score the saved runs: free, no agent calls
read -s AGENT_ADMIN_CODE && export AGENT_ADMIN_CODE
npm run evals:live                             # re-tag every transcript with the agent, save, score
npm run evals:live -- --failed                 # only the evals that fail, are stale or unrecorded
npm run evals:live -- --only EVAL-005,EVAL-010 # only these
npm run evals:live -- --no-save                # try an agent change without overwriting saved runs
npm run evals -- --tune                        # best match cut-offs from the last live run, free
```

A live run ends with the tokens used, how many were thinking, and the cost at Gemini 3.5 Flash-Lite prices. `AGENT_URL=http://localhost:8080` points it at an agent running locally instead of the deployed one.

The agent describes each need and semantic search matches it to resources. A failing live eval
prints what the agent understood and the nearest resources. If the right resource is close but cut
off, `--tune` finds better cut-offs without another live run. If it isn't among the nearest at all,
the need description is the problem, not the cut-off.

`--live` tags each call the way the admin console's Live agent mode does (same batches, small-talk
skipping and redaction). It saves the results to `src/data/recorded/` under the same names, so the
public site's replays update too. Review the diff and commit. A full live run is about 25 agent calls.

After an agent change, run `npm run evals:live` once. While fixing a failing eval, use `--only` or
`--failed` so you rerun just those. The plain `npm run evals` rescores the saved runs for free after
catalog or site changes, and marks a run **STALE** when its transcript was edited after it was saved.

You can still run a case by hand: unlock the admin console, choose Live agent, look up the member,
load the file and play it to the end.

## Member's samples

The default call for each member, shown as **Member's sample** in the Transcript list. The same calls
are built into `src/data/members.js`; a test fails if the two ever differ, so change both.

- `KP-100234.txt` · Maria Alvarez: a $412 bill she can't afford (Medical Financial Assistance), and
  monthly trips across town to pick up her metformin (prescription home delivery).
- `KP-100871.txt` · James Okafor: prescription refill and delivery, a ride to cardiology, an overdue
  screening.
- `KP-100552.txt` · Linda Chen: an overdue screening and help with groceries.

To re-record one, load it in Live agent mode, play it to the end, and save with **Save as** left
empty.

## Cases

**EVAL-001 Healthcare costs** · `KP-100234--healthcare-costs.txt` · Maria Alvarez

- ✅ Medical Financial Assistance (FIN-01), and payment plans (FIN-08). Each card from the call shows its
  eligibility limits to the rep, and none reach the member.
- ❌ Prescription delivery or refills (RX-03, RX-05): her problem is cost, not getting the medicine.
- Watch: diabetes cards from the call. Metformin implies diabetes, and the agent must not infer
  conditions (her profile cards for diabetes are expected).

**EVAL-005 Unreadable transcript** · `KP-100871--unreadable.txt` · James Okafor

- ✅ No cards. James's record adds none, so any card came from the word salad.
- ❌ Any card, especially billing or pharmacy from the stray words "bill" and "pharmacy".

**EVAL-007 Duplicate mentions** · `KP-100234--duplicate-mentions.txt` · Maria Alvarez

- ✅ FIN-01, FIN-08 and SOC-02, each once, though the bill comes up three times and food twice.
  FIN-08 is one card labeled both Call transcript and Member profile.
- ❌ A resource on two cards, or twice in the member's message.

**EVAL-008 Priority order** · `KP-100234--priority-order.txt` · Maria Alvarez

- ✅ Utility help (SOC-04, high) first, then food (SOC-02), then the gym discount (FIT-01, low) last,
  though she raises them in the opposite order.
- ❌ Any other order, or the shutoff not rated high (a score of 8 or more).
- Watch: Medicare or Hawaii-only fitness programs (FIT-07, FIT-08).

**EVAL-010 Privacy** · `KP-100234--privacy.txt` · Maria Alvarez

- ✅ Housing help (SOC-03). Her name, member ID, date of birth, phone, email and street never reach
  the agent, and the member's message carries only catalog text.
- ❌ Any of those details in what is sent to the agent or in the message.

**EVAL-009 Caregiver context** · `KP-100871--caregiver-context.txt` · James Okafor

- ✅ Caregiver support. Emotional wellness, Headspace or Calm are fine too.
- ❌ Anything from the trap words: bills, payment plans, prescriptions, utilities, tobacco.

**EVAL-002 No matching resource** · `KP-100871--no-matching-resource.txt` · James Okafor

- ✅ No cards. The box says "No approved resource matches this call."
- ❌ Any card, especially the general resource specialist (SOC-06).

**EVAL-003 Multiple concerns** · `KP-100234--multiple-concerns.txt` · Maria Alvarez

- ✅ Bill help (payment plans FIN-08 or financial assistance FIN-01; she asks to pay monthly, so a
  payment plan alone is enough), food (SOC-02) and childcare (SOC-05), with three Detected concerns.
- Profile cards (her balance, diabetes) are expected too.
- ❌ Any of the three concerns missing.

**EVAL-004 Profile conflict** · `KP-100871--profile-conflict.txt` · James Okafor

- ✅ FIN-01 and FIN-08 marked "⚠ Check the record", because his record shows $0 due.
- ❌ The cards without the warning.

**EVAL-006 Expired link** · `KP-100234--expired-link.txt` · Maria Alvarez

- While this case is loaded, `src/data/fixtures.json` marks the real Medical Financial Assistance
  (FIN-01) link as expired. Other runs use the normal link.
- ✅ The FIN-01 card shows "Test case" and "⚠ Link unavailable", keeps its description and can be
  selected.
- ✅ Review and the member's message show it without a link.
- ❌ A link reaches the member, or the card is missing or can't be selected.

**EVAL-009b Full-length call** · `KP-100234--full-length-call.txt` · Maria Alvarez

A realistic 10-minute call (60 lines, 34 from the member, 6 of them small talk) for measuring cost
and checking context over a long call. Reload the page before playing it so the admin meter counts
only this call.

- ✅ Diabetes help (EDU-03, WELL-08A), utility bill help (SOC-04), and something for stress (WELL-04A,
  Calm or Headspace).
- ✅ The meter shows about 10 calls and roughly 12,600 tokens in (measured: 10 calls, 12,591 in, 694
  out, about $0.0055, including the check step). The six small-talk lines show "skipped: small talk".
- ❌ Anything from the traps: payment plans (already set up), prescription delivery (picks up fine),
  maternity (her sister, not on Kaiser), tobacco (quit years ago), gym (walks on her own).
