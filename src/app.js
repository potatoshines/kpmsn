// Member Service Navigator: workspace, profile and the one-way member follow-up message.
// Ways to fill the call transcript:
//  - Live recording (public): Start recording listens to the microphone through the browser's speech
//    recognition (Web Speech API). The representative marks who is speaking; every Member line is
//    tagged as it arrives, so concerns and suggestions update during the call. Done recording finishes
//    it and lets the transcript be downloaded as a .txt file.
//  - Uploaded transcripts (public): .txt, .vtt or .srt in any language, processed line by line with a
//    progress bar. Several can be uploaded; pick one to see its results, or delete it.
//  - Sample replay (public): replays a RECORDED run of the real agent (src/data/recorded/<member>.json,
//    see recorded.js). Nothing is sent to the agent, so it is free.
//  - Admin (server-checked code, see admin.js): live agent calls, plus saving a clean live run as a
//    new recorded run. Live calls cost credits; in Live agent mode recordings and uploads use the agent too.
// Without the live agent, the keyword rules in data/tag-rules.js tag Member lines in the browser.
// Resources come from data/kp_resource_opportunity_catalog.csv.
import { M, SC } from "./data/members.js";
import { loadCatalog, emptyCatalog, matchTags, normTag, humanTag } from "./data/catalog.js";
import { tagLine, tagProfile, tagText, recordContext } from "./data/tag-rules.js";
import { esc, escAttr, nameOf, isFlagged, cardParts } from "./card.js";
import { createAgent } from "./agent-client.js";
import { createAdmin } from "./admin.js";
import { loadRun, runItems, buildRun } from "./recorded.js";
import {
  parseTranscript,
  detectLang,
  langName,
  langOfSpeech,
  speechLangFor,
  highlight,
  concernsOf,
  fmtTime,
  fileStamp,
  toTxt,
  decodeText,
  SPEECH_LANGS,
  RULE_LANGS,
  MAX_FILE_BYTES,
} from "./transcript.js";

let adminCode = "";
const agent = createAgent({ getCode: () => adminCode });
let admin; // created at the end of this file
let m = null,
  i = 0,
  tm = null,
  txt = [],
  sug = {},
  sel = new Set(),
  dr = null,
  flt = "all";
const $ = (s) => document.querySelector(s);
// The resource catalog (src/data/kp_resource_opportunity_catalog.csv). If it cannot be loaded the rest
// of the app still works and the suggestions area says what went wrong.
let catalog = emptyCatalog(),
  catalogError = "";
try {
  catalog = await loadCatalog();
  if (catalog.problems.length) console.warn("Resource catalog:\n" + catalog.problems.join("\n"));
} catch (e) {
  catalogError = e.message;
}
function show(v) {
  document.querySelectorAll("nav button").forEach((x) => {
    if (x.dataset.v == v) x.setAttribute("aria-current", "page");
    else x.removeAttribute("aria-current");
  });
  ["ws", "pf", "mb"].forEach((id) => $("#" + id).classList.toggle("hide", id != v));
  if (v == "pf") prof();
}
document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => show(b.dataset.v)));
// Any element with data-go switches page; data-at names the element to scroll to and focus.
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]");
  if (!b) return;
  show(b.dataset.go);
  const el = $("#" + (b.dataset.at || b.dataset.go));
  if (!el) return;
  const calm = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
});
$("#samp").innerHTML =
  `<option value="">Member’s sample</option><option value="x">Sample: unrelated call</option>`;
$("#slang").innerHTML = SPEECH_LANGS.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join(
  "",
);
function find() {
  const id = $("#qid").value.trim().toUpperCase(),
    n = $("#qn").value.trim().toLowerCase(),
    d = $("#qd").value,
    o = $("#lmsg");
  if (!id && !n && !d) {
    o.textContent = "Enter a member ID, name, or date of birth.";
    return;
  }
  const r = M.find(
    (x) => (!id || x.id == id) && (!n || x.name.toLowerCase().includes(n)) && (!d || x.dob == d),
  );
  if (!r) {
    o.textContent = "No fictional member matches. Check the entry, or try KP-100234 or KP-100871.";
    return;
  }
  m = r;
  o.textContent = "Member found (fictional record).";
  // A recording or an uploaded transcript stays on screen; only the member's profile suggestions change.
  const keep = !!(rs || active);
  if (!keep) rst();
  $("#sum").dataset.i = r.name
    .split(" ")
    .map((w) => w[0])
    .join("");
  $("#sum").classList.remove("hide");
  $("#sum").innerHTML =
    `<h2>${r.name} <span class="tag g">Recorded</span></h2><div class="row mut"><span>ID ${r.id}</span><span>Plan: ${r.plan}</span><span>PCP: ${r.pcp}</span><span>Language: ${r.lang}</span>${r.due ? `<span class="tag v">⚠ Amount due $${r.due.toFixed(2)} by ${r.dd}</span>` : ""}</div><div class="more" role="group" aria-label="More member details"><button class="sm" data-go="pf">More details</button><span class="mut">Jump to</span><button class="ghost" data-go="pf" data-at="pf-cover">Coverage</button><button class="ghost" data-go="pf" data-at="pf-appt">Appointments</button><button class="ghost" data-go="pf" data-at="pf-bill">Billing</button><button class="ghost" data-go="pf" data-at="pf-hist">Past interactions</button></div>`;
  $("#hist").innerHTML = r.hist
    .map((h) => {
      const t = h.slice(11),
        rel = matchTags(catalog, tagText(t)).map((x) => nameOf(catalog.get(x.id)));
      return `<div class="ent"><div class="d">${h.slice(0, 10)}</div><div><b>${t}</b><p>Recorded interaction${rel.length ? " · Related: " + rel.map(esc).join(", ") : ""}</p><p>Status: Closed</p></div></div>`;
    })
    .join("");
  if (keep) {
    rebuild();
    status();
  } else {
    txt = r.tr.slice();
    $("#tr").innerHTML =
      '<span class="mut ph">Member found. Press Start recording for a live call, upload a transcript, or replay the sample call.</span>';
  }
  if (!rs) $("#slang").value = speechLangFor(r.lang);
  presets();
}

// ---------- Transcript lines ----------
const SPK = { Rep: ["rep", "Representative"], Member: ["mem", "Member"] };
// One transcript line. Lines from live recordings have no speaker ("") because the browser's speech
// recognition cannot tell voices apart; they get no label and, like Member lines, are checked for
// concerns. With `edit`, a speaker label is a button that switches the line to the other speaker
// (for uploaded files whose labels were guessed or wrong).
const taggable = (w) => w !== "Rep";
function lineHtml(k, [w, t, ts], edit) {
  const [c, lab] = SPK[w] || ["un", ""];
  const who = !lab
    ? ""
    : edit
      ? `<button class="spk ${c}" data-flip="${k}" title="Wrong speaker? Select to switch" aria-label="${lab}, line ${k}. Select to switch speaker">${lab}</button>`
      : `<span class="spk ${c}">${lab}</span>`;
  return `<p class="ln ${c}" data-k="${k}">${typeof ts === "number" ? `<span class="ts">${fmtTime(ts)}</span>` : ""}${who}<span class="tx">${taggable(w) ? highlight(t) : esc(t)}</span></p>`;
}
function line() {
  if (!m || i >= txt.length) {
    clearInterval(tm);
    tm = null;
    setPlay(false);
    updateSave();
    return;
  }
  const [w, t] = txt[i++];
  if (i == 1) $("#tr").innerHTML = "";
  $("#tr").insertAdjacentHTML("beforeend", lineHtml(i, [w, t], false));
  $("#tr").scrollTop = 1e5;
  if (w == "Member") {
    if (live()) queueTagging(t);
    else if (rec) {
      applyTags(runItems(rec, i));
      draw();
    }
  }
  if (i >= txt.length) updateSave();
}
// Live or recorded? Live needs the unlocked admin console with "Live agent" selected.
const live = () => !!admin && admin.unlocked && admin.mode === "live";
let rec = null, // the recorded run being replayed
  recTxt = null,
  loadingRec = false,
  runLog = {}, // live run: line number -> tags the agent returned
  runClean = true, // false as soon as one line was tagged by the fallback rules
  pending = 0;
function setPlay(on) {
  const b = $("#play");
  b.textContent = live()
    ? on
      ? "❚❚ Pause"
      : "▶ Play sample (live agent)"
    : on
      ? "❚❚ Pause replay"
      : "▶ Replay sample call";
  b.setAttribute("aria-pressed", String(!!on));
  status();
}
const stopReplay = () => {
  clearInterval(tm);
  tm = null;
  setPlay(false);
};
function updateSave() {
  if (!admin) return;
  const members = txt.map((l, k) => (l[0] === "Member" ? k + 1 : 0)).filter(Boolean);
  let why = "";
  if (!live()) why = "Switch to Live agent to record a run.";
  else if (rs || active)
    why = "Saving works on the member’s sample call, not on recordings or uploads.";
  else if (!m) why = "Look up a member first.";
  else if (!txt.length || i < txt.length || pending) why = "Play the whole call to the end first.";
  else if (!runClean)
    why =
      "Some lines used the fallback rules, so this is not a pure agent run. Reset and run again.";
  else if (!members.every((n) => runLog[n])) why = "Some Member lines have no agent result yet.";
  admin.setSave(!why, why || `Ready: downloads ${m.id}.json for src/data/recorded/.`);
}
function download(name, text, type = "application/json") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// Member lines go to the agent one at a time, in order, so cards keep the first line that produced
// them. `gen` changes on every reset, so a slow answer for an old transcript is dropped.
let gen = 0,
  chain = Promise.resolve();
const STATUS = {
  agent: "Tagging: Gemini agent",
  rules: "Tagging: keyword rules in this browser",
  fallback: "Tagging: keyword rules (agent unavailable for some lines)",
  unauthorized: "Tagging: keyword rules (the server refused the admin code)",
  limit: "Tagging: keyword rules (agent call limit reached)",
};
function noteMode(mode, reason) {
  const st = $("#agentst");
  if (st && (mode === "fallback" || !st.dataset.mode || st.dataset.mode !== "fallback"))
    ((st.dataset.mode = mode),
      (st.textContent = (mode === "fallback" && STATUS[reason]) || STATUS[mode]));
}
function afterAgent(mode, reason) {
  noteMode(mode, reason);
  admin.refreshMeter();
  if (reason === "unauthorized") admin.lock("The server no longer accepts the admin code. Unlock again.");
}
function queueTagging(t) {
  const g = gen,
    mm = m,
    turn = i,
    lines = txt.slice(0, i);
  pending++;
  chain = chain
    .then(() => agent.tagMemberLine(lines, turn, mm))
    .then(({ items, mode, reason }) => {
      if (g !== gen) return;
      pending--;
      if (mode === "agent") runLog[turn] = items.map((x) => x.tag);
      else runClean = false;
      applyTags(items);
      draw();
      updateSave();
      afterAgent(mode, reason);
    })
    .catch((e) => {
      console.warn("Tagging failed:", e);
      if (g === gen) {
        pending = Math.max(0, pending - 1);
        runClean = false;
      }
    });
}
// Tags for one Member line of a recording or upload: the agent in Live agent mode, otherwise the
// keyword rules. Always resolves to agent-style items.
function agentTag(lines, turn) {
  const mm = m;
  const p = chain
    .then(() => agent.tagMemberLine(lines, turn, mm))
    .then(
      ({ items, mode, reason }) => {
        afterAgent(mode, reason);
        return items;
      },
      (e) => {
        console.warn("Tagging failed:", e);
        return tagLine(lines[turn - 1][1], turn);
      },
    );
  chain = p.catch(() => {});
  return p;
}
function tagFor(s, turn) {
  const [w, t] = s.lines[turn - 1];
  if (!taggable(w)) return Promise.resolve([]);
  if (!live()) return Promise.resolve(tagLine(t, turn));
  // The agent only tags member words, so unlabeled recorded lines are sent as the member's.
  return agentTag(
    s.lines.slice(0, turn).map((l) => [l[0] || "Member", l[1]]),
    turn,
  );
}
// The seam for the tagging agent. `items` is what the agent returns:
//   [{ tag, source: "transcript" | "profile", turn?, evidence }]
// Tags are matched to catalog rows (matchTags). A card keeps the first transcript line that produced
// it (`tr` quote, `at` line number, `tt` that line's tags) and its profile evidence (`pf`).
function applyTags(items) {
  const groups = new Map();
  for (const it of items) {
    const key = it.source == "profile" ? "pf" : "tr" + it.turn;
    (groups.get(key) || groups.set(key, []).get(key)).push(it);
  }
  for (const [key, g] of groups)
    for (const hit of matchTags(
      catalog,
      g.map((x) => x.tag),
    )) {
      const why = g.find((x) => hit.tags.includes(normTag(x.tag))),
        s = sug[hit.id] || (sug[hit.id] = {});
      if (key == "pf") {
        if (!s.pf) s.pf = why.evidence;
      } else if (!s.tr) Object.assign(s, { tr: why.evidence, at: why.turn, tt: hit.tags });
    }
}
function draw() {
  const ks = Object.keys(sug),
    tk = ks.filter((k) => sug[k].tr),
    np = ks.filter((k) => sug[k].pf).length;
  const cnt = { all: ks.length, tr: tk.length, pf: np };
  document.querySelectorAll("#sgf button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.flt == flt));
    b.querySelector(".n").textContent = cnt[b.dataset.flt];
  });
  const shown = ks.filter((k) => flt == "all" || sug[k][flt]);
  $("#sugs").innerHTML = catalogError
    ? `<p class="err">${esc(catalogError)} Resource suggestions are unavailable. If you opened index.html directly, run npm start instead.</p>`
    : shown.length
      ? shown
          .map((k) => {
            const s = sug[k],
              on = sel.has(k),
              { title, body, flagged } = cardParts(catalog.get(k));
            return `<div class="card sug ${on ? "sel" : ""}">${title}<div class="tags">${s.tr ? '<span class="tag">Call transcript</span>' : ""}${s.pf ? '<span class="tag pf">Member profile</span>' : ""}<span class="tag ${flagged ? "v" : ""}">${flagged ? "⚠ Incomplete catalog data" : on ? "✔ Selected for follow-up" : "● Potentially relevant"}</span></div>${body}<div class="row"><button data-s="${escAttr(k)}" aria-pressed="${on}"${flagged ? " disabled" : ""}>${on ? "Remove from follow-up" : "Select for follow-up"}</button><button data-x="${escAttr(k)}">Dismiss</button></div></div>`;
          })
          .join("")
      : `<p class="mut">${ks.length ? "No suggestions from the " + (flt == "tr" ? "call transcript" : "member profile") + " yet." : "No relevant resource found yet. Keep listening or ask the assistant."}</p>`;
  // One concern per member line that produced a suggestion, in call order.
  const lines = new Map();
  tk.forEach((k) => {
    const s = sug[k],
      g = lines.get(s.at) || lines.set(s.at, { quote: s.tr, tags: new Set(), ids: [] }).get(s.at);
    s.tt.forEach((t) => g.tags.add(t));
    g.ids.push(k);
  });
  $("#conc").innerHTML = lines.size
    ? [...lines]
        .sort((a, b) => a[0] - b[0])
        .map(([at, g], n) => {
          const tags = [...g.tags],
            ts = active?.lines[at - 1]?.[2],
            ctx = m ? recordContext(tags, m) : "";
          return `<div class="ent"><div class="d"><span class="tag ${n ? "v" : ""}">${n ? "Also raised" : "Main concern"}</span><button class="ghost cl" data-line="${at}" title="Show this line in the transcript">Line ${at}${typeof ts === "number" ? " · " + fmtTime(ts) : ""}</button></div><div><b>${esc(tags.slice(0, 5).map(humanTag).join(" · ") + (tags.length > 5 ? ` · +${tags.length - 5} more` : ""))}</b><p>“${esc(g.quote)}”</p>${ctx ? `<p>${esc(ctx)}</p>` : ""}<p>Related resources: ${g.ids.map((k) => esc(nameOf(catalog.get(k)))).join("; ")}</p></div></div>`;
        })
        .join("")
    : "None yet.";
  $("#pend").innerHTML = sel.size
    ? "<ul>" + [...sel].map((k) => `<li>${esc(nameOf(catalog.get(k)))}</li>`).join("") + "</ul>"
    : "Nothing selected.";
  $("#prev").disabled = $("#rv").disabled = $("#send").disabled = !sel.size;
}
$("#sgf").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  flt = b.dataset.flt;
  draw();
};
$("#sugs").onclick = (e) => {
  const s = e.target.dataset.s,
    x = e.target.dataset.x;
  if (s && !isFlagged(catalog.get(s))) sel.has(s) ? sel.delete(s) : sel.add(s);
  if (x) {
    delete sug[x];
    sel.delete(x);
  }
  draw();
  if (!$("#rev").classList.contains("hide")) sel.size ? review("sync") : closeRev();
};
// A detected concern's "Line n" button scrolls the transcript to that line and flashes it.
$("#conc").onclick = (e) => {
  const b = e.target.closest("[data-line]");
  const el = b && $(`#tr [data-k="${b.dataset.line}"]`);
  if (!el) return;
  const tr = $("#tr");
  tr.scrollTop += el.getBoundingClientRect().top - tr.getBoundingClientRect().top - 8;
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
};
// Start over for the current transcript: profile-based suggestions come back, call-based ones clear.
function clr() {
  gen++;
  i = 0;
  runLog = {};
  runClean = true;
  pending = 0;
  const st = $("#agentst");
  if (st) ((st.dataset.mode = ""), (st.textContent = live() && !agent.enabled ? STATUS.rules : ""));
  sug = {};
  sel = new Set();
  dr = null;
  closeRev();
  if (!m) return;
  applyTags(tagProfile(m));
}
// Recompute every suggestion from the member profile and the transcript on screen, keeping what the
// representative already selected (used after a speaker switch or a member lookup mid-call).
function rebuild() {
  const keep = sel;
  sug = {};
  if (m) applyTags(tagProfile(m));
  if (active) applyTags(sortedItems(active));
  sel = new Set([...keep].filter((k) => sug[k]));
  draw();
  if (!$("#rev").classList.contains("hide")) sel.size ? review("sync") : closeRev();
}
function rst() {
  clearInterval(tm);
  tm = null;
  if (rs) return; // never wipe a live recording
  active = null;
  setPlay(false);
  $("#ferr").textContent = "";
  $("#prevbox").textContent = "";
  if (m) txt = m.tr.slice();
  clr();
  draw();
  $("#tr").innerHTML = '<span class="mut ph">Transcript reset.</span>';
  renderSessions();
  paintProc();
  paintRec();
  updateSave();
}
$("#find").onclick = find;
$("#mock").innerHTML =
  '<span class="mut sm">Try a sample:</span> ' +
  M.map(
    (x) => `<button class="ghost" data-u="${x.id}" title="${SC[x.id]}">${x.name}</button>`,
  ).join(" ");
$("#mock").onclick = (e) => {
  const u = e.target.dataset.u;
  if (u) {
    const x = M.find((y) => y.id == u);
    $("#qid").value = x.id;
    $("#qn").value = x.name;
    $("#qd").value = x.dob;
    find();
  }
};
$("#rst").onclick = rst;
$("#step").onclick = () => {
  if (!live() || rs) return;
  if (active) {
    $("#ferr").textContent = "Step plays the member’s sample call. Press Reset first.";
    return;
  }
  m ? line() : ($("#ferr").textContent = "Look up a member first.");
};
$("#play").onclick = async () => {
  if (rs) return;
  if (!m) {
    $("#ferr").textContent = "Look up a member first.";
    return;
  }
  if (tm) {
    stopReplay();
    return;
  }
  const leaving = !!active;
  if (leaving) {
    active = null;
    renderSessions();
    paintProc();
    paintRec();
  }
  if (!live()) {
    if (loadingRec) return;
    if (!rec || rec.member !== m.id) {
      loadingRec = true;
      const r = await loadRun(m.id);
      loadingRec = false;
      if (!r.ok) {
        rec = null;
        $("#ferr").textContent =
          r.error + (r.missing ? " An admin needs to record one from the admin console." : "");
        return;
      }
      rec = r.run;
    }
    $("#ferr").textContent = "";
    if (txt !== recTxt || i === 0 || i >= txt.length) {
      txt = recTxt = rec.transcript.map((l) => [...l]);
      clr();
      draw();
      $("#tr").innerHTML = "";
      const st = $("#agentst");
      st.dataset.mode = "recorded";
      st.textContent = `Tagging: recorded agent run${rec.model ? " (" + rec.model + ")" : ""}, ${rec.recordedAt.slice(0, 10)}`;
    }
  } else if (leaving || i >= txt.length) {
    txt = m.tr.slice();
    clr();
    draw();
    $("#tr").innerHTML = "";
  }
  tm = setInterval(line, 1600);
  setPlay(true);
};
$("#samp").onchange = (e) => {
  if (rs) return;
  if (!live()) {
    $("#ferr").textContent =
      "Switch to Live agent mode in the admin console to use another transcript.";
    return;
  }
  if (!m) {
    $("#ferr").textContent = "Look up a member first.";
    return;
  }
  active = null;
  renderSessions();
  paintProc();
  clr();
  txt =
    e.target.value == "x"
      ? [
          ["Rep", "How can I help?"],
          ["Member", "I just want to update my phone number."],
        ]
      : m.tr.slice();
  draw();
  $("#tr").innerHTML = '<span class="mut ph">Sample loaded. Press Play.</span>';
};

// ---------- Recordings and uploaded transcripts ("sessions") ----------
// A session is one transcript the representative can switch to: an uploaded file or a recording.
//   { id, kind: "file" | "recording", name, lang, langName,
//     lines: [[speaker, text, seconds?]] (speaker "Rep", "Member", or "" when unknown, as in recordings),
//     items: agent-style tag items, status: "queued" | "processing" | "recording" | "done",
//     done, total (lines processed so far), notes: [], startedAt?, duration?, member? }
let sessions = [],
  active = null, // the session in the transcript panel, or null for the member's sample call
  sid = 0;
const sortedItems = (s) => [...s.items].sort((a, b) => a.turn - b.turn);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (s) => s.status === "queued" || s.status === "processing";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
// Counted the way the Detected concerns panel counts: a Member line is a concern when it is the first
// line to bring up at least one resource.
function summaryOf(s) {
  const byTurn = new Map(),
    seen = new Set(),
    turns = new Set();
  for (const x of sortedItems(s)) (byTurn.get(x.turn) || byTurn.set(x.turn, []).get(x.turn)).push(x.tag);
  for (const [turn, tags] of byTurn)
    for (const h of matchTags(catalog, tags))
      if (!seen.has(h.id)) {
        seen.add(h.id);
        turns.add(turn);
      }
  return `${plural(s.lines.length, "line")} · ${plural(turns.size, "concern")} · ${plural(seen.size, "resource")}`;
}
function renderTranscript() {
  const s = active;
  if (!s) return;
  const ls = busy(s) ? s.lines.slice(0, s.done) : s.lines;
  $("#tr").innerHTML = ls.length
    ? ls.map((l, n) => lineHtml(n + 1, l, !busy(s))).join("")
    : `<span class="mut ph">${s.status === "recording" ? "Listening… start speaking." : s.status === "queued" ? "Waiting to process…" : "Processing…"}</span>`;
  setInterim();
  $("#tr").scrollTop = 1e5;
}
function appendLine(s, k) {
  const tr = $("#tr");
  tr.querySelector(".ph")?.remove();
  const html = lineHtml(k, s.lines[k - 1], !busy(s)),
    im = tr.querySelector("#interim");
  im ? im.insertAdjacentHTML("beforebegin", html) : tr.insertAdjacentHTML("beforeend", html);
  tr.scrollTop = tr.scrollHeight;
}
function renderSessions() {
  const box = $("#files");
  box.innerHTML = sessions.length
    ? `<p class="mut">Transcripts in this session. Select one to see its concerns and suggestions.</p>` +
      sessions
        .map((s) => {
          const on = s === active,
            pct = s.total ? Math.round((100 * s.done) / s.total) : 0,
            st =
              s.status === "recording"
                ? "Recording…"
                : s.status === "queued"
                  ? "Waiting…"
                  : s.status === "processing"
                    ? `Processing… ${pct}%`
                    : summaryOf(s);
          return `<div class="fi${on ? " on" : ""}" data-sid="${s.id}" role="listitem"><button class="fi-n" data-view="${s.id}" aria-pressed="${on}"${rs ? " disabled" : ""}><span aria-hidden="true">${s.kind === "recording" ? "🎙" : "📄"}</span> ${esc(s.name)}</button><span class="tag">${esc(s.langName)}</span>${s.duration != null ? `<span class="mut">${fmtTime(s.duration)}</span>` : ""}<span class="mut fi-s">${st}</span>${s.status === "processing" || s.status === "queued" ? `<progress max="100" value="${pct}" aria-label="Processing ${escAttr(s.name)}"></progress>` : ""}<span class="fi-a"><button class="sm" data-dl="${s.id}"${s.status !== "done" ? " disabled" : ""} aria-label="Download ${escAttr(s.name)} as .txt">⬇ .txt</button><button class="sm" data-del="${s.id}"${s.status === "recording" ? " disabled" : ""} aria-label="Delete ${escAttr(s.name)}">✕ Delete</button></span></div>`;
        })
        .join("")
    : "";
}
function paintProgress(s) {
  const el = $(`.fi[data-sid="${s.id}"]`);
  if (!el) return;
  const pct = s.total ? Math.round((100 * s.done) / s.total) : 0,
    p = el.querySelector("progress");
  if (p) p.value = pct;
  el.querySelector(".fi-s").textContent = `Processing… ${pct}%`;
}
// The processing bar above the transcript, for the session on screen.
function paintProc() {
  const s = active,
    on = !!s && busy(s);
  $("#proc").classList.toggle("hide", !on);
  if (!on) return;
  const pct = s.total ? Math.round((100 * s.done) / s.total) : 0;
  $("#procbar").value = pct;
  $("#procp").textContent = pct + "%";
  $("#proct").textContent =
    s.status === "queued"
      ? `Waiting to process ${s.name}…`
      : `Processing ${s.name} (${s.langName}) · line ${s.done} of ${s.total}`;
}
function showSession(s) {
  if (rs && s !== rs.s) return;
  stopReplay();
  $("#ferr").textContent = "";
  if (active !== s) {
    active = s;
    clr();
    applyTags(sortedItems(s));
    draw();
  }
  txt = s.lines;
  i = s.lines.length;
  if (!live()) noteMode("rules");
  renderTranscript();
  renderSessions();
  paintProc();
  paintRec();
  updateSave();
}
function removeSession(s) {
  if (s.status === "recording") return;
  s.deleted = true;
  sessions = sessions.filter((x) => x !== s);
  if (active === s) {
    active = null;
    txt = m ? m.tr.slice() : [];
    clr();
    draw();
    $("#tr").innerHTML =
      '<span class="mut ph">Transcript deleted. Upload another file, record a call, or select one from the list.</span>';
  }
  renderSessions();
  paintProc();
  paintRec();
  updateSave();
}
function downloadSession(s) {
  if (!s || s.status !== "done") return;
  const text = toTxt({
    lines: s.lines,
    startedAt: s.startedAt,
    duration: s.duration,
    member: m?.id || s.member,
    language: s.langName,
    concerns: concernsOf(catalog, s.items),
  });
  const base =
    s.kind === "recording"
      ? `call-transcript-${fileStamp(s.startedAt)}`
      : s.name.replace(/\.[^.]+$/, "") + "-processed";
  download(base + ".txt", text, "text/plain;charset=utf-8");
}
// Wrong speaker on a line: switch it, then tag (or untag) that line again.
async function flip(k) {
  const s = active;
  if (!s || busy(s)) return;
  const l = s.lines[k - 1];
  if (!l || !l[0]) return;
  l[0] = l[0] === "Member" ? "Rep" : "Member";
  s.items = s.items.filter((x) => x.turn !== k);
  const refresh = () => {
    if (active !== s) return;
    rebuild();
    renderTranscript();
    renderSessions();
    $(`#tr [data-flip="${k}"]`)?.focus();
  };
  refresh();
  if (l[0] !== "Member") return;
  const items = await tagFor(s, k);
  if (s.deleted || l[0] !== "Member" || s.items.some((x) => x.turn === k)) return;
  s.items.push(...items);
  refresh();
}
// Upload queue: files are processed one after another, each line tagged in order.
let procQ = Promise.resolve();
function queueProcess(s) {
  procQ = procQ
    .then(() => processSession(s))
    .catch((e) => {
      console.error("Processing failed:", e);
      s.status = "done";
      s.notes.push("Processing stopped early because of an error.");
      renderSessions();
    });
}
async function processSession(s) {
  if (s.deleted) return;
  s.status = "processing";
  s.done = 0;
  s.items = [];
  renderSessions();
  if (active === s) {
    renderTranscript();
    paintProc();
    status();
  }
  // The keyword rules are instant; a short pause per line lets the transcript visibly fill in.
  const pace = live() ? 0 : Math.min(60, Math.max(8, 1600 / s.total));
  for (let k = 1; k <= s.total; k++) {
    const items = await tagFor(s, k);
    if (s.deleted) return;
    s.items.push(...items);
    s.done = k;
    if (active === s) {
      appendLine(s, k);
      if (items.length) {
        applyTags(items);
        draw();
      }
      paintProc();
    }
    paintProgress(s);
    if (pace) await sleep(pace);
  }
  s.status = "done";
  renderSessions();
  if (active === s) {
    renderTranscript();
    paintProc();
    paintRec();
  }
}
async function addFiles(files) {
  $("#ferr").textContent = "";
  if (rs) {
    $("#ferr").textContent = "Finish the recording before uploading a transcript.";
    return;
  }
  const errs = [];
  let first = null;
  for (const f of files) {
    if (!/\.(txt|vtt|srt)$/i.test(f.name) && f.type !== "text/plain") {
      errs.push(`${f.name}: unsupported file type. Use a .txt, .vtt or .srt file.`);
      continue;
    }
    if (f.size > MAX_FILE_BYTES) {
      errs.push(`${f.name}: larger than 1 MB.`);
      continue;
    }
    let text;
    try {
      text = decodeText(await f.arrayBuffer());
    } catch {
      errs.push(`${f.name}: the file could not be read.`);
      continue;
    }
    const p = parseTranscript(text);
    if (p.error) {
      errs.push(`${f.name}: ${p.error}`);
      continue;
    }
    const lang = detectLang(p.lines.map((l) => l[1]).join(" ")),
      notes = [];
    if (p.guessed)
      notes.push(
        `Speakers were guessed: “${p.guessed.Rep}” as Representative and “${p.guessed.Member}” as Member. Select a label to switch it.`,
      );
    if (p.unlabeled)
      notes.push("The file has no speaker labels, so every line was checked for concerns.");
    else if (!p.lines.some((l) => l[0] === "Member"))
      notes.push("There are no Member lines, so there is nothing to tag.");
    if (!RULE_LANGS.has(lang) && !live())
      notes.push(
        `The keyword rules do not cover ${langName(lang)}, so concerns may be missed. They cover English, Spanish, Chinese, Vietnamese, Tagalog and Korean.`,
      );
    const s = {
      id: ++sid,
      kind: "file",
      name: f.name,
      lang,
      langName: langName(lang),
      lines: p.lines,
      items: [],
      status: "queued",
      done: 0,
      total: p.lines.length,
      notes,
    };
    sessions.push(s);
    queueProcess(s);
    first = first || s;
  }
  if (first) showSession(first);
  renderSessions();
  if (errs.length) $("#ferr").textContent = errs.join(" ");
}
$("#file").onchange = (e) => {
  addFiles([...e.target.files]);
  e.target.value = ""; // so the same file can be chosen again after deleting it
};
const drop = $("#drop");
drop.addEventListener("dragover", (e) => {
  if (rs) return;
  e.preventDefault();
  drop.classList.add("drag");
});
drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("drag");
  if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
});
$("#files").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const s = sessions.find((x) => String(x.id) === (b.dataset.view || b.dataset.dl || b.dataset.del));
  if (!s) return;
  if (b.dataset.view) showSession(s);
  else if (b.dataset.dl) downloadSession(s);
  else if (b.dataset.del) removeSession(s);
};
$("#tr").onclick = (e) => {
  const b = e.target.closest("[data-flip]");
  if (b) flip(Number(b.dataset.flip));
};

// ---------- Live recording (Web Speech API) ----------
// The browser turns speech into text but cannot tell who is speaking, so recorded lines have no speaker
// label and every line is checked for concerns. (Telling voices apart needs a cloud speech service with
// speaker diarization; see docs/ARCHITECTURE.md.) Chrome and Edge send the audio to their speech service.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rs = null; // the recording in progress: { s, r, on, acc, t0, interim, fails, ending, fatal, timer }
const now = () => performance.now() / 1000;
const elapsed = () => (rs ? rs.acc + (rs.on ? now() - rs.t0 : 0) : 0);
function startRecording() {
  $("#ferr").textContent = "";
  if (!SR) {
    $("#ferr").textContent =
      "This browser cannot turn speech into text. Use Chrome, Edge or Safari, or upload a transcript file instead.";
    return;
  }
  if (!window.isSecureContext) {
    $("#ferr").textContent =
      "The microphone only works on a secure page (https or localhost). Open the site that way, or upload a transcript file.";
    return;
  }
  stopReplay();
  const code = $("#slang").value,
    lang = langOfSpeech(code),
    at = new Date();
  const s = {
    id: ++sid,
    kind: "recording",
    name: `Recording ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`,
    lang,
    langName: $("#slang").selectedOptions[0]?.textContent || langName(lang),
    speechLang: code,
    lines: [],
    items: [],
    status: "recording",
    done: 0,
    total: 0,
    notes: [],
    startedAt: at,
    member: m?.id || "",
  };
  if (!RULE_LANGS.has(lang) && !live())
    s.notes.push(
      `The keyword rules do not cover ${langName(lang)}, so concerns may be missed.`,
    );
  rs = { s, r: null, on: false, acc: 0, t0: 0, interim: "", fails: 0, ending: false };
  rs.timer = setInterval(paintTime, 250);
  sessions.push(s);
  active = s;
  clr();
  draw();
  txt = s.lines;
  i = 0;
  if (!live()) noteMode("rules");
  renderTranscript();
  renderSessions();
  paintProc();
  resume();
}
function resume() {
  rs.on = true;
  rs.t0 = now();
  // If the previous listener is still closing (after a pause), its end handler starts the next one.
  if (!rs.r || rs.r._ended) spawn();
  paintRec();
}
function pause() {
  rs.acc += now() - rs.t0;
  rs.on = false;
  try {
    rs.r?.stop();
  } catch {
    /* already stopped */
  }
  paintRec();
}
function spawn() {
  const r = new SR();
  r.lang = rs.s.speechLang;
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 1;
  r._meta = [];
  r._started = now();
  r.onresult = (e) => onResult(r, e);
  r.onerror = (e) => onRecError(r, e);
  r.onend = () => onRecEnd(r);
  // Feedback that the microphone really is on, and a hint if it never starts (a permission prompt
  // still waiting, the browser blocked from the microphone by the computer, or no input device).
  r.onaudiostart = () => {
    if (rs?.r !== r) return;
    rs.mic = true;
    clearTimeout(rs.micWait);
    if ($("#ferr").dataset.mic) $("#ferr").textContent = $("#ferr").dataset.mic = "";
    status();
  };
  r.onspeechstart = () => rs?.r === r && ((rs.heard = true), status());
  r.onspeechend = () => rs?.r === r && ((rs.heard = false), status());
  if (!rs.mic) {
    clearTimeout(rs.micWait);
    rs.micWait = setTimeout(() => {
      if (!rs || rs.mic || !rs.on) return;
      $("#ferr").dataset.mic = "1";
      $("#ferr").textContent =
        "The microphone hasn’t started yet. Look for a permission prompt by the address bar and choose Allow. If there is none, check that your computer lets the browser use the microphone (macOS: System Settings › Privacy & Security › Microphone; Windows: Settings › Privacy › Microphone), then press Done recording and start again.";
    }, 4000);
  }
  rs.r = r;
  try {
    r.start();
  } catch (e) {
    rs.fatal = "The microphone could not be started. " + (e.message || "");
    endRecording();
  }
}
function onResult(r, e) {
  if (!rs || rs.r !== r) return;
  let interim = "";
  for (let k = e.resultIndex; k < e.results.length; k++) {
    const res = e.results[k],
      meta = r._meta[k] || (r._meta[k] = { at: elapsed() });
    if (res.isFinal) {
      if (meta.done) continue;
      meta.done = true;
      const t = res[0].transcript.trim();
      if (t) addLine(t.charAt(0).toUpperCase() + t.slice(1), meta.at);
    } else {
      interim += res[0].transcript;
    }
  }
  rs.interim = interim.trim();
  setInterim();
}
// Words still being recognised, shown in grey under the transcript. Hidden from screen readers so they
// only hear each finished line.
function setInterim() {
  const tr = $("#tr");
  let el = tr.querySelector("#interim");
  const text = rs && active === rs.s ? rs.interim : "";
  if (!text) return el?.remove();
  if (!el) {
    tr.querySelector(".ph")?.remove();
    tr.insertAdjacentHTML("beforeend", '<p class="ln interim" id="interim" aria-hidden="true"></p>');
    el = tr.querySelector("#interim");
  }
  el.innerHTML = `<span class="ts">${fmtTime(elapsed())}</span><span class="tx">${esc(text)}…</span>`;
  tr.scrollTop = tr.scrollHeight;
}
function addLine(t, at) {
  const s = rs.s;
  s.lines.push(["", t, Math.floor(at)]);
  const k = s.lines.length;
  s.done = s.total = i = k;
  if (active === s) appendLine(s, k);
  tagFor(s, k).then((items) => {
    if (s.deleted || s.items.some((x) => x.turn === k)) return;
    s.items.push(...items);
    if (active === s && items.length) {
      applyTags(items);
      draw();
    }
    if (s.status === "done") renderSessions();
  });
}
const REC_ERRORS = {
  "not-allowed":
    "Microphone access is blocked. Allow the microphone for this site (the icon in the address bar), then press Start recording again.",
  "service-not-allowed":
    "This browser does not allow speech recognition here. Try Chrome or Edge, or upload a transcript file.",
  "audio-capture": "No microphone was found. Connect one and try again.",
  network: "The browser’s speech service could not be reached. Check the internet connection.",
  "language-not-supported": "This browser cannot recognise that language. Pick another spoken language.",
};
function onRecError(r, e) {
  if (!rs || rs.r !== r) return;
  // "no-speech" and "aborted" are harmless: the listener ends and the end handler starts a new one.
  if (REC_ERRORS[e.error]) rs.fatal = REC_ERRORS[e.error];
}
function onRecEnd(r) {
  r._ended = true;
  if (!rs || rs.r !== r) return;
  if (rs.fatal) return endRecording();
  if (rs.ending) return finalize();
  if (!rs.on) {
    rs.interim = "";
    setInterim();
    return;
  }
  // Browsers end recognition after a stretch of silence or about a minute; keep listening.
  rs.fails = now() - r._started < 1 ? rs.fails + 1 : 0;
  if (rs.fails > 5) {
    rs.fatal = "Speech recognition keeps stopping. Check the microphone and try again.";
    return endRecording();
  }
  spawn();
}
function finish() {
  if (!rs || rs.ending) return;
  if (rs.on) {
    rs.acc += now() - rs.t0;
    rs.on = false;
  }
  rs.ending = true;
  paintRec();
  const r = rs.r;
  if (!r || r._ended) return finalize();
  try {
    r.stop(); // the last words arrive as a final result, then onRecEnd calls finalize()
  } catch {
    return finalize();
  }
  setTimeout(() => rs && rs.r === r && rs.ending && finalize(), 2500);
}
function endRecording() {
  if (!rs) return;
  if (rs.on) {
    rs.acc += now() - rs.t0;
    rs.on = false;
  }
  try {
    rs.r?.abort();
  } catch {
    /* already ended */
  }
  finalize();
}
function finalize() {
  const { s, fatal, timer, acc, micWait } = rs;
  clearInterval(timer);
  clearTimeout(micWait);
  if ($("#ferr").dataset.mic) $("#ferr").textContent = $("#ferr").dataset.mic = "";
  rs = null;
  s.duration = Math.floor(acc);
  if (!s.lines.length) {
    sessions = sessions.filter((x) => x !== s);
    if (active === s) {
      active = null;
      txt = m ? m.tr.slice() : [];
      $("#tr").innerHTML =
        '<span class="mut ph">Nothing was transcribed. Check the microphone and the spoken language, then try again.</span>';
    }
  } else {
    s.status = "done";
    if (active === s) renderTranscript();
  }
  renderSessions();
  paintRec();
  updateSave();
  if (fatal) $("#ferr").textContent = fatal;
}
function paintTime() {
  const t = $("#rtime"),
    done = !rs && active?.kind === "recording" && active.duration != null;
  t.textContent = rs ? fmtTime(elapsed()) : done ? fmtTime(active.duration) : "00:00";
  t.title = done ? "Length of the recording" : "Recording length";
}
function paintRec() {
  const b = $("#rec"),
    st = !rs ? "idle" : rs.ending ? "ending" : rs.on ? "on" : "paused";
  b.textContent = {
    idle: "● Start recording",
    on: "❚❚ Pause",
    paused: "● Resume recording",
    ending: "Finishing…",
  }[st];
  b.classList.toggle("on", st === "on");
  b.setAttribute("aria-pressed", String(st === "on"));
  b.disabled = st === "ending";
  $("#done").disabled = !rs || st === "ending";
  $("#slang").disabled = !!rs;
  $("#play").disabled = !!rs;
  $("#file").disabled = !!rs;
  drop.classList.toggle("off", !!rs);
  const t = $("#rtime");
  t.classList.toggle("on", st === "on");
  t.classList.toggle("paused", st === "paused");
  paintTime();
  $("#dl").classList.toggle(
    "hide",
    !(active && active.kind === "recording" && active.status === "done"),
  );
  status();
}
// The one-line status under the recording controls.
function status() {
  const sb = $("#simb");
  let t = "",
    on = false;
  if (rs) {
    on = rs.on;
    t = rs.ending
      ? "Finishing the transcript…"
      : rs.on && !rs.mic
        ? "Starting the microphone… allow access if the browser asks."
        : rs.on
          ? `${rs.heard ? "Hearing speech" : "Microphone on, listening"} in ${rs.s.langName}.`
        : "Paused. Press Resume recording to continue, or Done recording to finish.";
  } else if (tm) {
    on = true;
    t = live()
      ? "Live agent · each Member line costs credits"
      : "Simulating a call · replaying a recorded agent run";
  } else if (active && active.status === "done")
    t = `${active.kind === "recording" ? "Recording finished" : "Processed"} · ${summaryOf(active)}.`;
  else if (live()) t = "Live agent · each Member line costs credits";
  else if (!active)
    t = "Press Start recording to capture a live call, upload a transcript, or replay the sample call.";
  if (active?.notes.length && !rs) t += " " + active.notes.join(" ");
  sb.className = "simb" + (on ? " on" : "");
  sb.textContent = t;
}
$("#rec").onclick = () => {
  if (!rs) startRecording();
  else if (rs.ending) return;
  else if (rs.on) pause();
  else resume();
};
$("#done").onclick = finish;
$("#dl").onclick = () => downloadSession(active);
window.addEventListener("beforeunload", (e) => {
  if (rs) e.preventDefault(); // warn before losing a recording in progress
});

function presets() {
  $("#presets").innerHTML = [
    "Summarize the call",
    "Suggest next steps",
    "What needs verification?",
    "Billing summary",
  ]
    .map((p) => `<button>${p}</button>`)
    .join("");
  $("#ac").innerHTML = "";
}
function ans(q) {
  q = q.toLowerCase();
  const ks = Object.keys(sug);
  if (/summar/.test(q))
    return ks.length
      ? `Simulated summary (generated, not recorded): suggested resources so far are ${ks.map((k) => nameOf(catalog.get(k))).join("; ")}. ${rs || i < txt.length ? "The call is still in progress." : ""}`
      : "Nothing in the transcript yet to summarize.";
  if (/next|step/.test(q))
    return ks.length
      ? ks
          .map((k) => {
            const r = catalog.get(k);
            return `${nameOf(r)}: ${r.eligibility ? "check eligibility, then " : ""}${r.url ? "review the program link with the member." : "no link available in the catalog."}`;
          })
          .join(" • ")
      : "No suggestions yet. Record, upload or replay a call.";
  if (/verif/.test(q))
    return ks.length
      ? ks
          .map(
            (k) =>
              `${nameOf(catalog.get(k))}: ${catalog.get(k).eligibility || "no eligibility note in the catalog."}`,
          )
          .join(" • ")
      : "Nothing to verify yet.";
  if (!m) return "Look up a member first.";
  if (/bill|due|balance/.test(q))
    return m.due
      ? `Recorded: $${m.due.toFixed(2)} due ${m.dd}. See the Member profile page for transactions.`
      : "Recorded: no amount due.";
  if (/medic|allerg|appoint/.test(q))
    return `Recorded: medications ${m.meds}; allergies ${m.al}; next appointment ${m.ap}. Clinical questions go to the care team.`;
  return "I can only use this member’s mock profile, transcript and resource list. Try a preset prompt.";
}
function ask(q) {
  if (!q) return;
  $("#ac").insertAdjacentHTML(
    "beforeend",
    `<div class="b me">${esc(q)}</div><div class="b">${esc(ans(q))}</div>`,
  );
  $("#ac").scrollTop = 1e5;
}
$("#presets").onclick = (e) => e.target.tagName == "BUTTON" && ask(e.target.textContent);
$("#ask").onclick = () => {
  ask($("#ai").value.trim());
  $("#ai").value = "";
};
const nl = (t) => esc(t).replace(/\n/g, "<br>");
// The assistant's draft of the follow-up. Representative edits live here until the message is sent.
function mkDraft() {
  const old = dr;
  dr = {
    intro: old
      ? old.intro
      : `Hi${m ? " " + m.name.split(" ")[0] : ""}, here is a follow-up from your call today. These are options your representative reviewed with you. None is a guarantee of approval or coverage.`,
    // The member's message carries only each resource's description and link. Eligibility is shown
    // on the representative's cards and nowhere on the member side.
    items: Object.fromEntries(
      [...sel].map((k) => [k, (old && old.items[k]) || { d: catalog.get(k).description }]),
    ),
    note: old
      ? old.note
      : m?.ap
        ? `Reminder: your record lists “${m.ap}”. Nothing was booked on this call.`
        : "",
  };
}
const hidden = (id) => $(id).classList.contains("hide");
function closeRev(back) {
  $("#rev").classList.add("hide");
  $("#rev").innerHTML = "";
  $("#rv").setAttribute("aria-expanded", "false");
  if (back) $("#rv").focus();
}
// Floating editor. mode: "open" focuses the first field, "sync" re-renders without moving focus,
// "stay" re-renders and keeps focus inside the panel.
function review(mode = "open") {
  mkDraft();
  const fld = (lab, f, v, rows, k) =>
    `<label>${lab}<textarea rows="${rows}" data-f="${f}"${k ? ` data-k="${k}"` : ""}>${esc(v)}</textarea></label>`;
  const top = hidden("#rev") ? 0 : $("#rev .rv-b").scrollTop;
  $("#rev").classList.remove("hide");
  $("#rv").setAttribute("aria-expanded", "true");
  $("#rev").innerHTML =
    `<div class="rv-h"><h3>Review and edit</h3><button class="ghost" data-act="close" aria-label="Close editor">Close ✕</button></div><div class="rv-b"><p class="mut">The assistant drafted this message. Edit any text; the member receives exactly what is shown here. Resource names and program links stay as approved.</p>` +
    fld("Opening message", "intro", dr.intro, 3) +
    [...sel]
      .map(
        (k) =>
          `<fieldset><legend>${esc(nameOf(catalog.get(k)))}</legend>${fld("Description", "d", dr.items[k].d, 3, k)}<button data-rm="${k}">Remove from follow-up</button></fieldset>`,
      )
      .join("") +
    fld("Closing note (optional)", "note", dr.note, 2) +
    `</div><div class="rv-f"><button data-act="reset">Restore assistant draft</button><button class="p" data-act="close">Done</button></div>`;
  $("#rev .rv-b").scrollTop = top;
  if (mode == "open") $("#rev textarea").focus();
  else if (mode == "stay") $("#rev").focus();
}
$("#rev").oninput = (e) => {
  const t = e.target,
    f = t.dataset.f;
  if (!dr || !f) return;
  if (t.dataset.k) dr.items[t.dataset.k][f] = t.value;
  else dr[f] = t.value;
};
$("#rev").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.rm) {
    sel.delete(b.dataset.rm);
    draw();
    sel.size ? review("stay") : closeRev(true);
  } else if (b.dataset.act == "reset") {
    dr = null;
    review("stay");
  } else if (b.dataset.act == "close") closeRev(true);
};
$("#rev").onkeydown = (e) => e.key == "Escape" && closeRev(true);
$("#rv").onclick = () => {
  if (!sel.size) return;
  hidden("#rev") ? review() : closeRev();
};
// The follow-up exactly as it will be delivered: edited text, trimmed, empty parts left out.
function final() {
  const t = (x) => x.trim();
  return {
    intro: t(dr.intro),
    items: [...sel].map((k) => {
      const r = catalog.get(k);
      return { k, n: r.name, u: r.url, d: t(dr.items[k].d) };
    }),
    note: t(dr.note),
  };
}
function fuHtml(f) {
  return (
    (f.intro ? `<div class="b">${nl(f.intro)}</div>` : "") +
    f.items
      .map(
        (x) =>
          `<div class="b"><b>${esc(x.n)}</b>${x.d ? "<br>" + nl(x.d) : ""}${x.u ? `<br><a href="${escAttr(x.u)}" target="_blank" rel="noopener">Open program link</a>` : ""}</div>`,
      )
      .join("") +
    (f.note ? `<div class="b">${nl(f.note)}</div>` : "")
  );
}
// Preview: a temporary window showing the member chat as it will look after sending.
const pv = $("#pvd");
const pvClose = () => (pv.close ? pv.close() : pv.removeAttribute("open"));
$("#prev").onclick = () => {
  if (!sel.size) return;
  mkDraft();
  $("#pvc").innerHTML = fuHtml(final());
  if (pv.showModal) pv.showModal();
  else pv.setAttribute("open", "");
};
$("#pvx").onclick = pvClose;
pv.onclick = (e) => e.target == pv && pvClose();
$("#send").onclick = () => sel.size && sendFollowUp();
function sendFollowUp() {
  if (!sel.size) return;
  mkDraft();
  const f = final();
  $("#mc").innerHTML = fuHtml(f);
  dr = null;
  closeRev();
  $("#prevbox").textContent = "Sent (simulated) as a one-way message to the member.";
  show("mb");
}
$("#ai").onkeydown = (e) => e.key == "Enter" && $("#ask").click();
function prof() {
  const p = $("#pf");
  if (!m) {
    p.innerHTML =
      '<div class="card"><h2>Member profile</h2><p class="mut">No member selected. Go to the workspace and look up a fictional member.</p></div>';
    return;
  }
  const t = (a, b, id) =>
    `<div class="card"${id ? ` id="${id}"` : ""}><h2>${a}</h2>${
      /<(table|ul)/.test(b)
        ? b
        : b
            .split("<br>")
            .map((l) => {
              const i = l.indexOf(": ");
              return i > 0 && i < 22
                ? `<div class="fl"><span>${l.slice(0, i)}</span>${l.slice(i + 2)}</div>`
                : `<div class="fl">${l}</div>`;
            })
            .join("")
    }</div>`;
  p.innerHTML =
    `<div class="row"><button class="ghost" data-go="ws">← Back to workspace</button></div><p class="eb">Records / Active member</p><div class="pt">Member profile</div><p class="ps">Recorded details used during the call.</p><div class="grid"><section class="ph"><i>${m.name
      .split(" ")
      .map((w) => w[0])
      .join("")}</i><div><b>${m.name}</b><span>${m.id} · ${m.plan}</span></div></section><div>` +
    t("Personal details", `${m.name}<br>DOB ${m.dob}<br>Language: ${m.lang}`, "pf-personal") +
    t(
      "Membership and coverage",
      `ID ${m.id}<br>Plan: ${m.plan}<br>${m.cov}<br>PCP: ${m.pcp}`,
      "pf-cover",
    ) +
    t("Appointments and procedures", `Next: ${m.ap}<br>Procedures: ${m.sx}`, "pf-appt") +
    t(
      "Care and support flags",
      `Care gaps: ${(m.cg || []).join("; ") || "None"}<br>Social needs: ${m.sn || "None flagged"}`,
      "pf-flags",
    ) +
    `</div><div>` +
    t(
      "Billing",
      m.due ? `Amount due: <b>$${m.due.toFixed(2)}</b> by ${m.dd}` : "No amount due.",
      "pf-bill",
    ) +
    t(
      "Transaction history",
      `<table><tr><th>Date</th><th>Item</th><th>Amount</th></tr>${m.tx.map((x) => `<tr><td>${x[0]}</td><td>${x[1]}</td><td>${x[2]}</td></tr>`).join("")}</table>`,
    ) +
    t("Past interactions", `<ul>${m.hist.map((h) => `<li>${h}</li>`).join("")}</ul>`, "pf-hist") +
    `</div></div>`;
}
prof();

// The admin console is created last so everything it calls back into already exists.
admin = createAdmin({
  agent,
  setCode: (c) => (adminCode = c),
  onChange: () => {
    rec = null;
    if (rs) status();
    else if (active) {
      rebuild();
      setPlay(false);
    } else if (m) rst();
    else setPlay(false);
    updateSave();
  },
});
admin.onSave(() => {
  const r = buildRun({
    member: m.id,
    transcript: txt.map((l) => [...l]),
    tagsByTurn: runLog,
    model: agent.budget?.model,
  });
  if (!r.ok) return admin.setSave(false, "Could not save: " + r.error);
  download(`${m.id}.json`, r.json);
  admin.setSave(true, `Downloaded ${m.id}.json. Put it in src/data/recorded/ and commit it.`);
});
paintRec();
setPlay(false);
draw();
