# Eval transcripts

Each file is one test case for the member in its name (`KP-100871--…` means James Okafor).

**To run one:** unlock the admin console, choose Live agent, look up the member, load the file, and play
it to the end. Check the result below, then save it under the same name (for example, "Profile
conflict") so anyone can replay it for free.

`tests/eval-cases.test.js` also checks every case with the keyword rules on each `node --test` run.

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
