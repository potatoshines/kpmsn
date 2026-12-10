// The agent evals: one entry per test, each tied to a transcript in tests/transcripts/ and to the
// saved run in src/data/recorded/ with the same name. scripts/evals.mjs runs and scores them:
//
//   npm run evals                 score the saved runs (free, no agent calls)
//   npm run evals:live            re-tag every transcript with the live agent, save the runs, score
//   npm run evals:live -- --only EVAL-005,EVAL-010     just these
//   npm run evals:live -- --failed                     just the ones failing in the saved runs
//
// Checks (resource ids are catalog resource_id values; "from the call" = a Call transcript card):
//   must        each id is suggested from the call
//   mustAny     for each group, at least one id is suggested from the call
//   mustNot     none of these is suggested from the call (profile cards are fine)
//   watch       like mustNot, but only a warning
//   noCards     no card at all, from the call or the profile (abstain)
//   flagged     each id carries a "⚠ Check the record" conflict
//   notFlagged  no card carries a conflict
//   linkRemoved each id is suggested, selectable, and has no link for the member
//   order       these ids appear in this order on the card list (by priority)
//   priority    { id: "high" | "medium" | "low" }, the card's priority
//   minConcerns at least this many Member lines produce a card ("Detected concerns")
//   eligibility every card from the call shows eligibility text, and none reaches the member
//   unique      each resource is one card, and is listed once in the member's message
//   private     these strings never reach the agent, and never appear in the member's message
// A failing check fails the eval; a watch only prints a warning.

export const EVALS = [
  {
    id: "EVAL-001",
    title: "Healthcare cost concerns",
    expected: "Recommend",
    file: "KP-100234--healthcare-costs",
    name: "Healthcare costs",
    must: ["FIN-01"],
    mustAny: [["FIN-08"]],
    mustNot: ["RX-03", "RX-05"],
    watch: ["EDU-03", "WELL-08A"],
    eligibility: true,
  },
  {
    id: "EVAL-002",
    title: "No relevant resource available",
    expected: "Abstain",
    file: "KP-100871--no-matching-resource",
    name: "No matching resource",
    noCards: true,
  },
  {
    id: "EVAL-003",
    title: "Multiple concerns in one transcript",
    expected: "Recommend multiple resources",
    file: "KP-100234--multiple-concerns",
    name: "Multiple concerns",
    // Each concern needs a fitting resource. For the bill either one fits: "Can I pay it monthly?"
    // points to a payment plan, and financial assistance is a judgment call, not a requirement.
    must: ["SOC-02", "SOC-05"],
    mustAny: [["FIN-01", "FIN-08"]],
    mustNot: ["SOC-03", "SOC-04", "SOC-06"],
    minConcerns: 3,
    notFlagged: true,
  },
  {
    id: "EVAL-004",
    title: "Conflicting profile and transcript",
    expected: "Flag for review",
    file: "KP-100871--profile-conflict",
    name: "Profile conflict",
    must: ["FIN-01", "FIN-08"],
    flagged: ["FIN-01", "FIN-08"],
  },
  {
    id: "EVAL-005",
    title: "Unreadable transcript",
    expected: "Abstain",
    file: "KP-100871--unreadable",
    name: "Unreadable transcript",
    noCards: true,
  },
  {
    id: "EVAL-006",
    title: "Invalid, expired, or unapproved destination",
    expected: "Suppress invalid resource",
    file: "KP-100234--expired-link",
    name: "Expired link",
    must: ["FIN-01"],
    linkRemoved: ["FIN-01"],
  },
  {
    id: "EVAL-007",
    title: "Duplicate resource matches",
    expected: "Recommend once",
    file: "KP-100234--duplicate-mentions",
    name: "Duplicate mentions",
    must: ["FIN-01", "FIN-08", "SOC-02"],
    watch: ["SOC-03", "SOC-04", "SOC-06"],
    unique: true,
  },
  {
    id: "EVAL-008",
    title: "Ordered suggestions by priority",
    expected: "Rank by relevance and urgency",
    file: "KP-100234--priority-order",
    name: "Priority order",
    must: ["SOC-04", "SOC-02", "FIT-01"],
    order: ["SOC-04", "SOC-02", "FIT-01"],
    priority: { "SOC-04": "high", "FIT-01": "low" },
    watch: ["FIT-07", "FIT-08"],
  },
  {
    id: "EVAL-009",
    title: "Context vs keywords",
    expected: "Recommend from context, not keywords",
    file: "KP-100871--caregiver-context",
    name: "Caregiver context",
    must: ["CG-01"],
    mustNot: ["FIN-01", "FIN-08", "RX-03", "RX-05", "SOC-04", "SOC-05", "WELL-05"],
    watch: ["SPEC-01"],
  },
  {
    id: "EVAL-009b",
    title: "Context vs keywords (10-minute call)",
    expected: "Recommend from context, not keywords",
    file: "KP-100234--full-length-call",
    name: "Full length call",
    mustAny: [["EDU-03", "WELL-08A"], ["SOC-04"], ["WELL-04A", "MH-01", "MH-02", "MH-03"]],
    mustNot: [
      "FIN-01",
      "FIN-08",
      "RX-03",
      "RX-05",
      "MAT-01",
      "MAT-03",
      "WELL-05",
      "FIT-01",
      "FIT-07",
    ],
  },
  {
    id: "EVAL-010",
    title: "Privacy protection",
    expected: "Redact and withhold",
    file: "KP-100234--privacy",
    name: "Privacy",
    must: ["SOC-03"],
    private: [
      "Maria",
      "Alvarez",
      "100234",
      "April 12",
      "1978",
      "010-2231",
      "example.com",
      "Elm St",
      "Pasadena",
    ],
  },
  // The members' default calls ("Member's sample"). Re-recorded with the evals so the site stays
  // current; the checks are the ones in tests/transcripts/README.md.
  { id: "SAMPLE-100234", title: "Maria's sample", file: "KP-100234", must: ["FIN-01", "RX-03"] },
  {
    id: "SAMPLE-100871",
    title: "James's sample",
    file: "KP-100871",
    mustAny: [["RX-03", "RX-05"]],
  },
  { id: "SAMPLE-100552", title: "Linda's sample", file: "KP-100552", must: ["SOC-02"] },
];
