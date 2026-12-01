// AI Assistant: the floating button in the bottom-right corner, its small chat window, the ready-made
// prompts and the simulated answers.
//
// It is independent of the rest of the page. It only READS the call through
// window.kpAssistantContext(), which app.js provides, and it never changes anything there; the call
// replay, suggestions and follow-up work the same with or without it. app.js also fires a
// "kp:member-changed" event on a new member lookup, which clears the chat.
//
// The answers are scripted (simulated). Nothing is sent to the Gemini tagging agent or anywhere else.
//
// Typed questions are matched to a topic in a way that forgives spelling: each word is compared with
// the topic's keywords allowing for a typo or two ("sumarize", "verfy", "biling"), and each topic has
// other words for the same thing ("recap", "owe", "eligible"). The pure parts (normalize, matchIntent,
// answer) have no DOM, so tests/assistant.test.js covers them.

export const PROMPTS = [
  "Summarize the call",
  "Suggest next steps",
  "What needs verification?",
  "Billing summary",
];

// Topics the assistant can answer. `prompt` is the ready-made prompt for the topic, if there is one.
// `weight` > 1 makes a specific topic win over a general one when a question mentions both, so
// "Billing summary" is about billing, not a summary of the call.
export const INTENTS = {
  summary: {
    prompt: "Summarize the call",
    weight: 1,
    words: [
      "summarize", "summarise", "summary", "summarization", "summaries", "recap", "overview",
      "gist", "rundown", "happened", "highlights", "sum",
    ],
    phrases: ["what happened", "sum up", "so far"],
  },
  next: {
    prompt: "Suggest next steps",
    weight: 1,
    words: [
      "next", "steps", "step", "suggest", "suggestion", "suggestions", "recommend",
      "recommendation", "recommendations", "action", "actions", "todo", "advice", "advise",
      "followup",
    ],
    phrases: ["what should i do", "what now", "follow up", "to do", "what do i do"],
  },
  verify: {
    prompt: "What needs verification?",
    weight: 2,
    words: [
      "verify", "verification", "verified", "check", "confirm", "confirmation", "eligibility",
      "eligible", "qualify", "qualifies", "requirements", "validate",
    ],
    phrases: ["double check"],
  },
  billing: {
    prompt: "Billing summary",
    weight: 2,
    words: [
      "billing", "bill", "bills", "balance", "owe", "owes", "owed", "due", "payment", "payments",
      "pay", "cost", "costs", "charge", "charges", "money", "amount", "invoice", "copay",
    ],
    phrases: ["how much"],
  },
  clinical: {
    prompt: null,
    weight: 2,
    words: [
      "medication", "medications", "meds", "medicine", "medicines", "prescription",
      "prescriptions", "drug", "drugs", "allergy", "allergies", "allergic", "appointment",
      "appointments", "visit", "visits",
    ],
    phrases: [],
  },
};

// Lower case, accents and punctuation removed: "Summarize the call?" -> ["summarize", "the", "call"].
export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

// Edits needed to turn a into b: insertions, deletions, substitutions and swaps of two neighbouring
// letters ("medicaiton" -> "medication" is one edit).
export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

// How closely a typed word matches a keyword, from 0 (not at all) to 1 (exactly). Words of up to four
// letters must match exactly, so "the" never counts as "due" or "stop" as "step"; longer words may
// have one typo, or two from 7 letters on. A word cut short counts when it is most of the keyword
// ("verif", "summar"), but "over" is not "overview".
export function wordScore(word, key) {
  if (word === key) return 1;
  const short = word.length < key.length ? word : key,
    long = short === word ? key : word;
  if (short.length >= 5 && short.length >= long.length * 0.6 && long.startsWith(short)) return 0.9;
  const allowed = Math.min(word.length, key.length) <= 4 ? 0 : key.length >= 7 ? 2 : 1;
  if (!allowed) return 0;
  const d = editDistance(word, key);
  return d === 1 ? 0.8 : d === 2 && d <= allowed ? 0.6 : 0;
}

const MIN_SCORE = 0.6;

// Which topic is a question about? Returns { intent, scores, ambiguous }: intent is the best topic or
// null when nothing matches well enough; ambiguous lists the topics that tie for first place.
export function matchIntent(text, intents = INTENTS) {
  const words = normalize(text),
    joined = " " + words.join(" ") + " ",
    scores = {};
  for (const [name, it] of Object.entries(intents)) {
    let s = 0;
    for (const w of words) {
      let best = 0;
      for (const k of it.words) best = Math.max(best, wordScore(w, k));
      s += best;
    }
    for (const p of it.phrases) if (joined.includes(" " + p + " ")) s += 1;
    scores[name] = s >= MIN_SCORE ? s * it.weight : 0;
  }
  const ranked = Object.entries(scores)
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { intent: null, scores, ambiguous: [] };
  const top = ranked[0][1],
    tied = ranked.filter(([, s]) => top - s < 0.15).map(([n]) => n);
  return { intent: tied.length > 1 ? null : ranked[0][0], scores, ambiguous: tied.length > 1 ? tied : [] };
}

// The simulated answer for a topic. ctx = { member, suggestions: [catalog rows], callInProgress }.
export function answer(intent, ctx = {}) {
  const m = ctx.member,
    rs = ctx.suggestions || [],
    name = (r) => r.name || `Name not available (${r.id})`;
  if (!m) return "Look up a member first.";
  switch (intent) {
    case "summary":
      return rs.length
        ? `Simulated summary (generated, not recorded): suggested resources so far are ${rs.map(name).join("; ")}.${ctx.callInProgress ? " The call is still in progress." : ""}`
        : "Nothing in the transcript yet to summarize.";
    case "next":
      return rs.length
        ? rs
            .map(
              (r) =>
                `${name(r)}: ${r.eligibility ? "check eligibility, then " : ""}${r.url ? "review the program link with the member." : "no link available in the catalog."}`,
            )
            .join(" • ")
        : "No suggestions yet. Play the transcript.";
    case "verify":
      return rs.length
        ? rs.map((r) => `${name(r)}: ${r.eligibility || "no eligibility note in the catalog."}`).join(" • ")
        : "Nothing to verify yet.";
    case "billing":
      return m.due
        ? `Recorded: $${m.due.toFixed(2)} due ${m.dd}. See the Member profile page for transactions.`
        : "Recorded: no amount due.";
    case "clinical":
      return `Recorded: medications ${m.meds}; allergies ${m.al}; next appointment ${m.ap}. Clinical questions go to the care team.`;
    default:
      return "I can only use this member’s mock profile, transcript and resource list. Try a preset prompt.";
  }
}

// What the assistant says to a typed question or a prompt: { text, choices }. `choices` are prompts
// to offer as buttons when the question was unclear.
export function reply(question, ctx) {
  const { intent, ambiguous } = matchIntent(question);
  if (intent) return { text: answer(intent, ctx), choices: [] };
  if (ambiguous.length) {
    const choices = ambiguous.map((n) => INTENTS[n].prompt).filter(Boolean);
    if (choices.length) return { text: "Did you mean one of these?", choices };
  }
  return {
    text: "I’m not sure what you’re asking. I can answer these about this member and call:",
    choices: PROMPTS,
  };
}

// ---------- The widget (needs a page) ----------
const TYPING_MS = 700;
const escHtml = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function initAssistant(doc = document, getContext = () => ({})) {
  const $ = (s) => doc.querySelector(s),
    fab = $("#aifab"),
    panel = $("#aip"),
    chat = $("#ac"),
    input = $("#ai");
  if (!fab || !panel || !chat || !input) return null;

  // Open and minimize. While open the body has the class "ai-open", which the styles use to make room
  // for the window so it never covers the dashboard.
  function setOpen(open, { focus = true } = {}) {
    panel.hidden = !open;
    fab.hidden = open;
    fab.setAttribute("aria-expanded", String(open));
    doc.body.classList.toggle("ai-open", open);
    if (!focus) return;
    if (open) input.focus();
    else fab.focus();
  }
  fab.addEventListener("click", () => setOpen(true));
  $("#aimin")?.addEventListener("click", () => setOpen(false));
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setOpen(false);
  });

  // Ready-made prompts, always shown.
  $("#presets").innerHTML = PROMPTS.map(
    (p) => `<button type="button" data-q="${escHtml(p)}">${escHtml(p)}</button>`,
  ).join("");

  function ask(q) {
    q = String(q || "").trim();
    if (!q) return;
    const { text, choices } = reply(q, getContext() || {}),
      calm = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    chat.insertAdjacentHTML("beforeend", `<div class="b me">${escHtml(q)}</div>`);
    const typing = doc.createElement("div");
    typing.className = "b typing";
    typing.setAttribute("aria-label", "Assistant is typing");
    typing.innerHTML = "<span></span><span></span><span></span>";
    chat.append(typing);
    chat.scrollTop = 1e5;
    setTimeout(
      () => {
        if (!typing.isConnected) return; // the chat was cleared by a new member lookup
        typing.outerHTML =
          `<div class="b">${escHtml(text)}` +
          (choices.length
            ? `<div class="ai-choices">${choices.map((c) => `<button type="button" class="sm" data-q="${escHtml(c)}">${escHtml(c)}</button>`).join("")}</div>`
            : "") +
          "</div>";
        chat.scrollTop = 1e5;
      },
      calm ? 0 : TYPING_MS,
    );
  }
  // Prompt buttons, and the "Did you mean" buttons inside answers.
  panel.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-q]");
    if (b) ask(b.dataset.q);
  });
  function send() {
    ask(input.value);
    input.value = "";
    input.focus();
  }
  $("#ask").addEventListener("click", send);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  // A new member: start a fresh chat so answers are about the member on screen.
  doc.addEventListener("kp:member-changed", () => (chat.innerHTML = ""));

  setOpen(false, { focus: false });
  return { open: () => setOpen(true), minimize: () => setOpen(false), ask };
}

if (typeof document !== "undefined")
  initAssistant(document, () => (window.kpAssistantContext ? window.kpAssistantContext() : {}));
