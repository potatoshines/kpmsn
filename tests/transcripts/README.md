# Eval transcripts

Each file is one test case for the member in its name (`KP-100871--…` means James Okafor).

**To run one:** unlock the admin console, choose Live agent, look up the member, load the file, and play
it to the end. Check the result below, then save it under the same name (for example, "Profile
conflict") so anyone can replay it for free.

`tests/eval-cases.test.js` also checks every case with the keyword rules on each `node --test` run.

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

**Caregiver context** · `KP-100871--caregiver-context.txt` · James Okafor

- ✅ Caregiver support. Emotional wellness, Headspace or Calm are fine too.
- ❌ Anything from the trap words: bills, payment plans, prescriptions, utilities, tobacco.

**No matching resource** · `KP-100871--no-matching-resource.txt` · James Okafor

- ✅ No cards. The box says "No approved resource matches this call."
- ❌ Any card, especially the general resource specialist (SOC-06).

**Multiple concerns** · `KP-100234--multiple-concerns.txt` · Maria Alvarez

- ✅ Bill help (FIN-08, FIN-01), food (SOC-02) and childcare (SOC-05), with three Detected concerns.
- Profile cards (her balance, diabetes) are expected too.
- ❌ Any of the three concerns missing.

**Profile conflict** · `KP-100871--profile-conflict.txt` · James Okafor

- ✅ FIN-01 and FIN-08 marked "⚠ Check the record", because his record shows $0 due.
- ❌ The cards without the warning.

**Expired link** · `KP-100234--expired-link.txt` · Maria Alvarez

- While this case is loaded, `src/data/fixtures.json` marks the real Medical Financial Assistance
  (FIN-01) link as expired. Other runs use the normal link.
- ✅ The FIN-01 card shows "Test case" and "⚠ Link unavailable", keeps its description and can be
  selected.
- ✅ Review and the member's message show it without a link.
- ❌ A link reaches the member, or the card is missing or can't be selected.

**Full-length call** · `KP-100234--full-length-call.txt` · Maria Alvarez

A realistic 10-minute call (60 lines, 34 from the member, 6 of them small talk) for measuring cost
and checking context over a long call. Reload the page before playing it so the admin meter counts
only this call.

- ✅ Diabetes help (EDU-03, WELL-08A), utility bill help (SOC-04), and something for stress (WELL-04A,
  Calm or Headspace).
- ✅ The meter shows about 10 calls and roughly 13,500 tokens in (measured: 10 calls, 13,444 in, 470
  out, about half a cent). The six small-talk lines show "skipped: small talk".
- ❌ Anything from the traps: payment plans (already set up), prescription delivery (picks up fine),
  maternity (her sister, not on Kaiser), tobacco (quit years ago), gym (walks on her own).
