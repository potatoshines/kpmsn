// Member Success Navigator: workspace, profile and the one-way member follow-up message.
// Two ways to run a call:
//  - Public (default): the one Recording button replays a RECORDED run of the real agent
//    (src/data/recorded/<member>[--<variant>].json, see recorded.js), picked from the Transcript list.
//    Nothing is sent to the agent, so it is free.
//  - Admin (server-checked code, see admin.js): live agent calls on any transcript, plus saving a clean
//    live run as a new recorded run. Live calls cost credits.
// If the agent cannot be reached the keyword rules in data/tag-rules.js answer instead. Resources
// come from data/kp_resource_opportunity_catalog.csv.
import { M, SC } from "./data/members.js";
import { loadCatalog, emptyCatalog, matchTags, normTag, humanTag } from "./data/catalog.js";
import { RULES, tagProfile, tagText, recordContext, conflicts } from "./data/tag-rules.js";
import { esc, escAttr, nameOf, isFlagged, cardParts, linkProblem } from "./card.js";
import { createAgent, isFiller } from "./agent-client.js";
import { createAdmin } from "./admin.js";
import { createStats } from "./stats.js";
import { loadRun, loadIndex, runsFor, runItems, buildRun, fileFor } from "./recorded.js";
import { canWriteFolder, saveToFolder } from "./run-store.js";

let adminCode = "";
// Usage counters (demo): made-up starting numbers from the catalog plus this session's calls.
const stats = createStats();
let counted = new Set(); // resources already counted as suggested in this call
// The tiny number on a card: times suggested (and dismissed, if any), explained on hover.
function statHtml(k) {
  const r = catalog.get(k);
  if (!r) return "";
  const v = stats.get(r),
    tip = `Suggested ${v.suggested}× and dismissed ${v.dismissed}×`;
  return `<span class="stat" title="${escAttr(tip)}" aria-label="${escAttr(tip)}">${v.suggested}${v.dismissed ? ` · ${v.dismissed}` : ""}</span>`;
}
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
// Eval-case fixtures (src/data/fixtures.json), keyed by run name such as "KP-100234--expired-link".
// While that run or .txt is loaded, its link results are layered on the catalog (case 6 marks the
// real FIN-01 link as expired); everything else uses the catalog as it is.
const baseCatalog = catalog;
let fixtures = {};
try {
  const r = await fetch(new URL("./data/fixtures.json", import.meta.url), { cache: "no-cache" });
  if (r.ok) fixtures = await r.json();
} catch {
  /* no fixtures: every run uses the plain catalog */
}
function applyFixture(key) {
  const fx = fixtures[key];
  catalog =
    fx?.links && baseCatalog.withLinkStatus ? baseCatalog.withLinkStatus(fx.links) : baseCatalog;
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
// The recorded runs per member (src/data/recorded/index.json). null = the list could not be loaded,
// and each member falls back to its main run file.
let runIndex = (await loadIndex()).runs;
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
  rec = recP = null;
  setUpl(null);
  runFile = "";
  o.textContent = "Member found (fictional record).";
  rst();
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
  document.dispatchEvent(new CustomEvent("kp:member-changed")); // the AI Assistant starts a fresh chat
  fillRuns();
  pickRun($("#samp").value);
}
// The Transcript list: this member's recorded runs (main run first, then named variants). Members with
// no recorded run get the built-in transcript, which an admin can run live and save as the first run.
const runs = () => (m ? runsFor({ runs: runIndex }, m.id) : []);
const UPL = "__loaded_file__";
function fillRuns(keep) {
  const s = $("#samp"),
    list = runs();
  s.innerHTML =
    (upl ? `<option value="${UPL}">Loaded file</option>` : "") +
    (list.length
      ? list.map((x) => `<option value="${escAttr(x.file)}">${esc(x.name)}</option>`).join("")
      : `<option value="">Built-in transcript (not recorded yet)</option>`);
  if (upl) s.value = UPL;
  else if (keep && list.some((x) => x.file === keep)) s.value = keep;
  s.disabled = !m;
}
const runName = (file) => runs().find((x) => x.file === file)?.name || file;
// Loads the chosen run. Its transcript becomes the call for both modes: Recorded replay plays its saved
// tags, Live agent sends the same lines to the agent again (and costs credits).
function loadRec(file) {
  const mm = m;
  return loadRun(m.id, file).then((r) => {
    if (m !== mm || runFile !== file) return;
    if (!r.ok) {
      recP = null; // the next Play tries again
      $("#ferr").textContent = r.error;
      return;
    }
    rec = r.run;
  });
}
// The note under the transcript: what is loaded right now, a .txt or a saved run.
function showLoaded() {
  applyFixture(upl ? upl.name.replace(/\.txt$/i, "") : runFile.replace(/\.json$/i, ""));
  const t = upl
    ? `Loaded ${upl.name} (${upl.lines.length} lines)`
    : m
      ? `Loaded “${runFile ? runName(runFile) : "Built-in transcript"}”`
      : "";
  $("#uplnote").hidden = !t;
  $("#uplnote").textContent = t;
}
function pickRun(file) {
  if (file === UPL) return; // the loaded file is already the current transcript
  if (upl) {
    setUpl(null); // choosing a saved run replaces the loaded file
    fillRuns(file);
  }
  runFile = file;
  rec = recTxt = null;
  showLoaded();
  $("#asavename").value = file && file.includes("--") ? runName(file) : "";
  if (!file) {
    recP = null;
    rst();
    $("#tr").innerHTML = '<span class="mut">Ready. Press Play or Step.</span>';
    return;
  }
  recP = loadRec(file).then(() => {
    if (rec?.file !== file) return;
    rst();
    $("#tr").innerHTML = `<span class="mut">Ready. Press ${live() ? "Play" : "Recording"}.</span>`;
  });
}
function hl(s) {
  let o = esc(s);
  RULES.forEach((r) => {
    o = o.replace(new RegExp(r.re.source, "gi"), (x) => `<mark>${x}</mark>`);
  });
  return o;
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
  $("#tr").insertAdjacentHTML("beforeend", `<p class="ln"><b>${w}:</b> ${hl(t)}</p>`);
  $("#tr").scrollTop = 1e5;
  if (w == "Member") {
    if (live()) {
      if (agent.enabled && isFiller(t)) {
        // Small talk ("Okay, thanks!"): no agent call, nothing to tag.
        tagLog[i] = { tags: [], via: "skipped: small talk" };
        runLog[i] = [];
      } else {
        tagLog[i] = null; // waiting for the agent
        batch.push(i);
      }
    } else if (rec) {
      tagLog[i] = { tags: rec.tags[i] || [] };
      applyTags(runItems(rec, i));
      draw();
    }
    drawTags();
  }
  // Member lines go to the agent in batches of agent.batchLines; whatever is left goes when the call ends.
  if (batch.length && (batch.length >= agent.batchLines || i >= txt.length)) queueTagging();
  if (i >= txt.length) {
    updateSave();
    draw(); // the call is over: shows the "no approved resource" note when nothing matched
  }
}
// The whole transcript has played and every agent answer is in.
const callDone = () => !!m && txt.length > 0 && i >= txt.length && !pending && !batch.length;
// Live or recorded? Live needs the unlocked admin console with "Live agent" selected.
const live = () => !!admin && admin.unlocked && admin.mode === "live";
let rec = null, // the recorded run being replayed (or whose transcript is being run live)
  recP = null, // its pending load
  runFile = "", // the file picked in the Transcript list ("" = built-in transcript)
  upl = null, // a .txt loaded from disk (admin, live): { name, lines }. Wins over runFile while set.
  // Sets or clears the loaded file. While set, the file box keeps its name; clearing empties it.
  setUpl = (v) => {
    upl = v;
    if (!v) $("#file").value = "";
    showLoaded();
  },
  recTxt = null,
  tagLog = {}, // line number -> { tags, via } for "Tags from this run"; null while the agent answers
  loadingRec = false,
  runLog = {}, // live run: line number -> tags the agent returned
  runPrio = {}, // live run: tag -> the highest priority the agent gave it
  runClean = true, // false as soon as one line was tagged by the fallback rules
  batch = [], // live run: Member turns collected for the next agent call
  pending = 0;
function setPlay(on) {
  const b = $("#play");
  b.textContent = live() ? (on ? "❚❚ Pause" : "▶ Play (live agent)") : "● Recording";
  b.classList.toggle("rec", !live());
  b.classList.toggle("on", !!on && !live());
  b.setAttribute("aria-pressed", String(!!on));
  const sb = $("#simb");
  sb.className = "simb" + (on ? " on" : "");
  sb.textContent = live()
    ? "Live agent · agent calls cost credits"
    : on
      ? "Simulating a call · replaying a recorded agent run"
      : "Press Recording to simulate a call.";
}
function updateSave() {
  if (!admin) return;
  const members = txt.map((l, k) => (l[0] === "Member" ? k + 1 : 0)).filter(Boolean);
  let why = "";
  if (!live()) why = "Switch to Live agent to record a run.";
  else if (!m) why = "Look up a member first.";
  else if (!txt.length || i < txt.length || pending || batch.length)
    why = "Play the whole call to the end first.";
  else if (!runClean)
    why =
      "Some lines used the fallback rules, so this is not a pure agent run. Reset and run again.";
  else if (!members.every((n) => runLog[n])) why = "Some Member lines have no agent result yet.";
  let ok = "";
  if (!why) {
    const f = fileFor(m.id, $("#asavename").value),
      exists = runs().some((x) => x.file === f);
    ok = `Ready: ${exists ? "replaces" : "saves"} ${f}${canWriteFolder() ? "" : " (downloads)"}.`;
  }
  admin.setSave(!why, why || ok);
}
$("#asavename").oninput = updateSave;
// "Tags from this run": what the agent (or the recording) tagged on each Member line, as it plays.
function drawTags() {
  const ks = Object.keys(tagLog)
    .map(Number)
    .sort((a, b) => a - b);
  $("#tagl").innerHTML = ks.length
    ? ks
        .map((n) => {
          const e = tagLog[n],
            q = txt[n - 1]?.[1] || "",
            quote = q.length > 70 ? q.slice(0, 67) + "…" : q;
          const tags = !e
            ? '<span class="mut">waiting for the agent…</span>'
            : e.tags.length
              ? e.tags.map((t) => `<code>${esc(t)}</code>`).join(" ")
              : '<span class="mut">no tags</span>';
          return `<li><span class="tl-n">Line ${n}</span><span class="tl-q">“${esc(quote)}”</span><span class="tl-t">${tags}${e?.via ? ` <span class="tag v">${esc(e.via)}</span>` : ""}</span></li>`;
        })
        .join("")
    : '<li class="mut">Tags appear here as Member lines play.</li>';
}
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// Batches of Member lines go to the agent in order, so cards keep the first line that produced them.
// `gen` changes on every reset, so a slow answer for an old transcript is dropped.
let gen = 0,
  chain = Promise.resolve();
const STATUS = {
  agent: "Tagging: Gemini agent",
  rules: "Tagging: simulated keyword rules",
  fallback: "Tagging: keyword rules (agent unavailable for some lines)",
  unauthorized: "Tagging: keyword rules (the server refused the admin code)",
  limit: "Tagging: keyword rules (agent call limit reached)",
};
function queueTagging() {
  const g = gen,
    mm = m,
    turns = batch,
    lines = txt.slice(0, Math.max(...turns));
  batch = [];
  pending++;
  chain = chain
    .then(() => agent.tagTurns(lines, turns, mm))
    .then(({ items, mode, reason }) => {
      if (g !== gen) return;
      pending--;
      for (const turn of turns) {
        const tags = items.filter((x) => x.turn === turn).map((x) => x.tag);
        if (mode === "agent") runLog[turn] = tags;
        for (const x of items)
          if (mode === "agent" && x.turn === turn && x.priority)
            runPrio[x.tag] = higher(runPrio[x.tag], x.priority);
        tagLog[turn] = { tags, via: mode === "agent" ? "" : "keyword rules" };
      }
      if (mode !== "agent") runClean = false;
      drawTags();
      applyTags(items.sort((a, b) => a.turn - b.turn));
      const st = $("#agentst");
      if (st && (mode === "fallback" || !st.dataset.mode || st.dataset.mode === "agent"))
        ((st.dataset.mode = mode),
          (st.textContent = (mode === "fallback" && STATUS[reason]) || STATUS[mode]));
      draw();
      admin.refreshMeter();
      updateSave();
      if (reason === "unauthorized")
        admin.lock("The server no longer accepts the admin code. Unlock again.");
    })
    .catch((e) => {
      console.warn("Tagging failed:", e);
      if (g === gen) {
        pending = Math.max(0, pending - 1);
        runClean = false;
      }
    });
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
      } else {
        if (!s.tr) Object.assign(s, { tr: why.evidence, at: why.turn, tt: hit.tags });
        for (const x of g) if (hit.tags.includes(normTag(x.tag))) s.pri = higher(s.pri, x.priority);
      }
    }
}
// Priority: the agent rates each need high, medium or low. Cards sort high first; unrated cards
// (profile-only, keyword rules, older recordings) go after medium and before low. Ties keep call order.
const RANK = { high: 0, medium: 1, "": 2, low: 3 };
const higher = (a = "", b = "") => (!b ? a : !a || RANK[b] < RANK[a] ? b : a);
const byPriority = (a, b) => (RANK[sug[a].pri || ""] ?? 2) - (RANK[sug[b].pri || ""] ?? 2);
function draw() {
  const ks = Object.keys(sug),
    tk = ks.filter((k) => sug[k].tr),
    np = ks.filter((k) => sug[k].pf).length;
  const cnt = { all: ks.length, tr: tk.length, pf: np };
  document.querySelectorAll("#sgf button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.flt == flt));
    b.querySelector(".n").textContent = cnt[b.dataset.flt];
  });
  // Usage counters: once a call is playing, each resource counts once as suggested.
  if (i > 0)
    for (const k of ks)
      if (!counted.has(k)) {
        counted.add(k);
        stats.hit(k, "suggested");
      }
  const shown = ks.filter((k) => flt == "all" || sug[k][flt]).sort(byPriority);
  $("#sugs").innerHTML = catalogError
    ? `<p class="err">${esc(catalogError)} Resource suggestions are unavailable. If you opened index.html directly, run npm start instead.</p>`
    : shown.length
      ? shown
          .map((k) => {
            const s = sug[k],
              on = sel.has(k),
              r = catalog.get(k),
              { title, body, flagged, noLink } = cardParts(r),
              clash = s.tr ? conflicts(s.tt, m) : [];
            const state = flagged
              ? "⚠ Incomplete catalog data"
              : on
                ? "✔ Selected for follow-up"
                : clash.length
                  ? "⚠ Check the record"
                  : noLink
                    ? "⚠ Link unavailable"
                    : "● Potentially relevant";
            return `<div class="card sug ${on ? "sel" : ""}">${title}${statHtml(k)}<div class="tags">${s.pri === "high" ? '<span class="tag v">High priority</span>' : ""}${r.linkFixture ? '<span class="tag pf">Test case</span>' : ""}${s.tr ? '<span class="tag">Call transcript</span>' : ""}${s.pf ? '<span class="tag pf">Member profile</span>' : ""}<span class="tag ${flagged || clash.length || (noLink && !on) ? "v" : ""}">${state}</span></div>${clash.map((c) => `<p class="flag">⚠ ${esc(c)}</p>`).join("")}${body}<div class="row"><button data-s="${escAttr(k)}" aria-pressed="${on}"${flagged ? " disabled" : ""}>${on ? "Remove from follow-up" : "Select for follow-up"}</button><button data-x="${escAttr(k)}">Dismiss</button></div></div>`;
          })
          .join("")
      : `<p class="mut">${ks.length ? "No suggestions from the " + (flt == "tr" ? "call transcript" : "member profile") + " yet." : callDone() ? "" : "No relevant resource found yet. Keep listening or ask the assistant."}</p>`;
  // Abstain: the whole call played and nothing the member said matched an approved resource.
  if (!catalogError && callDone() && !tk.length && flt != "pf")
    $("#sugs").insertAdjacentHTML(
      "afterbegin",
      `<p class="abst" role="status"><b>No approved resource matches this call.</b> Nothing is suggested from the transcript. Tell the member no matching program was found in the approved directory; do not refer them to a program from memory.</p>`,
    );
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
        .map(([, g], n) => {
          const tags = [...g.tags],
            clash = conflicts(tags, m);
          return `<div class="ent"><div class="d"><span class="tag ${n ? "v" : ""}">${n ? "Also raised" : "Main concern"}</span></div><div><b>${esc(tags.slice(0, 3).map(humanTag).join(" · "))}</b><p>“${esc(g.quote)}”</p><p>${esc(recordContext(tags, m))}</p>${clash.map((c) => `<p class="flag">⚠ Profile and call disagree: ${esc(c)}</p>`).join("")}<p>Related resources: ${g.ids.map((k) => esc(nameOf(catalog.get(k)))).join("; ")}</p></div></div>`;
        })
        .join("")
    : "None yet.";
  $("#pend").innerHTML = sel.size
    ? "<ul>" +
      [...sel]
        .map((k) => {
          const r = catalog.get(k);
          return `<li>${esc(nameOf(r))}${linkProblem(r) ? ' <span class="flag">(sent without a link)</span>' : ""}</li>`;
        })
        .join("") +
      "</ul>"
    : "Nothing selected.";
  $("#rv").disabled = $("#send").disabled = !sel.size;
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
    // Dismissals count only for suggestions counted in this call, so dismissed never exceeds suggested.
    if (counted.has(x)) stats.hit(x, "dismissed");
  }
  draw();
};
// Start over for the current transcript: profile-based suggestions come back, call-based ones clear.
function clr() {
  gen++;
  i = 0;
  runLog = {};
  runPrio = {};
  runClean = true;
  pending = 0;
  batch = [];
  tagLog = {};
  drawTags();
  const st = $("#agentst");
  if (st) ((st.dataset.mode = ""), (st.textContent = live() && !agent.enabled ? STATUS.rules : ""));
  sug = {};
  sel = new Set();
  counted = new Set();
  dr = null;
  if ($("#rvd").open) $("#rvd").close();
  if (!m) return;
  applyTags(tagProfile(m));
}
function rst() {
  clearInterval(tm);
  tm = null;
  setPlay(false);
  $("#ferr").textContent = "";
  $("#prevbox").textContent = "";
  if (m) txt = (upl ? upl.lines : rec ? rec.transcript : m.tr).map((l) => [...l]);
  clr();
  draw();
  $("#tr").innerHTML = '<span class="mut">Transcript reset.</span>';
  updateSave();
}
$("#find").onclick = find;
$("#mock").innerHTML =
  '<p class="mut" style="margin:12px 0 4px">Sample members (fictional) — select Use to fill the lookup</p><table><tr><th>ID</th><th>Name</th><th>DOB</th><th>Plan</th><th>Call scenario</th><th></th></tr>' +
  M.map(
    (x) =>
      `<tr><td>${x.id}</td><td>${x.name}</td><td>${x.dob}</td><td>${x.plan}</td><td>${SC[x.id]}</td><td><button data-u="${x.id}" aria-label="Use ${x.name}">Use</button></td></tr>`,
  ).join("") +
  "</table>";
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
  if (!live()) return;
  m ? line() : ($("#ferr").textContent = "Look up a member first.");
};
$("#play").onclick = async () => {
  if (!m) {
    $("#ferr").textContent = "Look up a member first.";
    return;
  }
  if (tm) {
    clearInterval(tm);
    tm = null;
    setPlay(false);
    return;
  }
  if (!live()) {
    if (!runFile) {
      $("#ferr").textContent =
        "No recorded run exists for this member yet. An admin needs to record one from the admin console.";
      return;
    }
    if (loadingRec) return;
    if (!rec || rec.file !== runFile) {
      loadingRec = true;
      await (recP ||= loadRec(runFile));
      loadingRec = false;
      if (!rec || rec.file !== runFile) return;
    }
    $("#ferr").textContent = "";
    if (txt !== recTxt || i === 0 || i >= txt.length) {
      txt = recTxt = rec.transcript.map((l) => [...l]);
      clr();
      draw();
      $("#tr").innerHTML = "";
      const st = $("#agentst");
      st.dataset.mode = "recorded";
      st.textContent = `Tagging: recorded agent run “${runName(rec.file)}”${rec.model ? " (" + rec.model + ")" : ""}, ${rec.recordedAt.slice(0, 10)}`;
    }
  }
  setPlay(true);
  tm = setInterval(line, lineDelay());
};
// Time between lines. Short calls play at a readable 1.6 s per line; a recorded replay of a long call
// speeds up so the whole call takes about 30 s (never faster than 0.4 s per line). Live runs keep
// 1.6 s, since each batch waits on the agent anyway.
function lineDelay() {
  if (live()) return 1600;
  return Math.round(Math.min(1600, Math.max(400, 30000 / Math.max(1, txt.length))));
}
$("#samp").onchange = (e) => m && pickRun(e.target.value);
// Loading a .txt makes it the current transcript (the Transcript list shows "Loaded file") until a
// saved run is picked, another member is looked up, or the mode switches to replay. Reset replays it
// from the start. The file box keeps the file's name while it is loaded.
$("#file").onchange = async (e) => {
  const f = e.target.files[0];
  $("#ferr").textContent = "";
  if (!f) return setUpl(null); // the file choice was cleared
  // On any problem the box is emptied again; a file loaded earlier stays loaded (see the note).
  const fail = (msg) => {
    e.target.value = "";
    $("#ferr").textContent = msg;
  };
  if (!live()) return fail("Switch to Live agent mode in the admin console to load a transcript.");
  if (!m) return fail("Look up a member first.");
  if (!/\.txt$/i.test(f.name)) return fail("Unsupported file type. Please use a .txt sample file.");
  const ls = (await f.text())
    .split(/\r?\n/)
    .map((l) => l.match(/^(Rep|Member):\s*(.+)$/i))
    .filter(Boolean);
  if (!ls.length) return fail("No “Rep:” or “Member:” lines found. Check the file format.");
  setUpl({
    name: f.name,
    lines: ls.map((x) => [x[1][0].toUpperCase() == "R" ? "Rep" : "Member", x[2]]),
  });
  fillRuns();
  rst();
  // "KP-100871--profile-conflict.txt" -> Save as "Profile conflict"; warn if it names another member.
  const x = /^([A-Za-z0-9-]+?)--(.+)\.txt$/i.exec(f.name);
  // A file named only by the member ID ("KP-100234.txt") is the Member's sample: leave the name empty.
  const base = f.name.replace(/\.txt$/i, ""),
    nm = (x ? x[2] : /^KP-\d+$/i.test(base) ? "" : base).replace(/[-_]+/g, " ").trim();
  $("#asavename").value = nm ? nm[0].toUpperCase() + nm.slice(1) : "";
  updateSave();
  if (x && x[1].toUpperCase() !== m.id)
    $("#ferr").textContent =
      `This file is named for ${x[1].toUpperCase()}, but ${m.name} (${m.id}) is looked up. Look up ${x[1].toUpperCase()} first if that is the intended member.`;
  $("#tr").innerHTML = '<span class="mut">Ready. Press Play.</span>';
};
// Read-only view of the call for the AI Assistant (src/assistant.js), which lives in its own file and
// never changes anything here. The call works the same with or without it.
window.kpAssistantContext = () => ({
  member: m,
  suggestions: Object.keys(sug)
    .map((k) => catalog.get(k))
    .filter(Boolean),
  callInProgress: !!tm || (i > 0 && i < txt.length),
});
const nl = (t) => esc(t).replace(/\n/g, "<br>");
// The assistant's draft of the follow-up. Representative edits live here until the message is sent.
function mkDraft() {
  const old = dr;
  dr = {
    intro: old
      ? old.intro
      : `Hi ${m.name.split(" ")[0]}, here is a follow-up from your call today. These are options your representative reviewed with you. None is a guarantee of approval or coverage.`,
    // The member's message carries only each resource's description and link. Eligibility is shown
    // on the representative's cards and nowhere on the member side.
    items: Object.fromEntries(
      [...sel].map((k) => [k, (old && old.items[k]) || { d: catalog.get(k).description }]),
    ),
    note: old
      ? old.note
      : m.ap
        ? `Reminder: your record lists “${m.ap}”. Nothing was booked on this call.`
        : "",
  };
}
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
// Review: the member's message, rendered as it will be delivered, with the text editable in place.
// Edits go straight into the draft, so closing and reopening keeps them until Send or Restore draft.
const rvd = $("#rvd");
const ed = (f, v, ph, lab, k) =>
  `<div class="ed" contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="${escAttr(lab)}" data-ph="${escAttr(ph)}" data-f="${f}"${k ? ` data-k="${k}"` : ""}>${esc(v)}</div>`;
function reviewHtml() {
  return (
    `<div class="b">${ed("intro", dr.intro, "Add an opening message", "Opening message")}</div>` +
    [...sel]
      .map((k) => {
        const r = catalog.get(k),
          n = nameOf(r);
        return `${r.url ? "" : `<p class="rvw">⚠ Not shown to the member: the program link is unavailable (${esc(linkProblem(r))}). This resource is sent without a link.</p>`}<div class="b"><div class="bh"><b>${esc(n)}</b><button class="ghost rm" data-rm="${k}" aria-label="Remove ${escAttr(n)} from follow-up" title="Remove from follow-up">✕</button></div>${ed("d", dr.items[k].d, "Add a description", `Description for ${n}`, k)}${r.url ? `<a href="${escAttr(r.url)}" target="_blank" rel="noopener">Open program link</a>` : ""}</div>`;
      })
      .join("") +
    `<div class="b">${ed("note", dr.note, "Add a closing note (optional)", "Closing note")}</div>`
  );
}
function review() {
  mkDraft();
  const top = rvd.scrollTop;
  $("#rvc").innerHTML = reviewHtml();
  rvd.scrollTop = top;
}
const rvClose = () => (rvd.close ? rvd.close() : rvd.removeAttribute("open"));
// Edits are kept only when the representative clicks Save (or sends). Closing with ✕, Esc or a click
// outside goes back to the last saved draft. "Restore draft" always means the assistant's original.
let savedDr = null;
const rvDiscard = () => {
  if (savedDr) dr = savedDr;
  savedDr = null;
  rvClose();
};
$("#rv").onclick = () => {
  if (!sel.size) return;
  review();
  savedDr = structuredClone(dr);
  if (rvd.showModal) rvd.showModal();
  else rvd.setAttribute("open", "");
};
$("#rvc").oninput = (e) => {
  const t = e.target.closest(".ed");
  if (!t || !dr) return;
  const v = t.innerText.replace(/\n$/, "");
  if (!v.trim()) t.innerHTML = ""; // keeps the placeholder visible once a field is cleared
  if (t.dataset.k) dr.items[t.dataset.k].d = v;
  else dr[t.dataset.f] = v;
};
$("#rvc").onclick = (e) => {
  const b = e.target.closest("[data-rm]");
  if (!b) return;
  sel.delete(b.dataset.rm);
  draw();
  sel.size ? review() : rvClose();
};
$("#rvr").onclick = () => {
  dr = null;
  review();
};
$("#rvv").onclick = () => {
  savedDr = null;
  rvClose();
  $("#prevbox").textContent = "Draft saved. Not sent yet.";
};
$("#rvs").onclick = () => {
  savedDr = null;
  rvClose();
  sendFollowUp();
};
$("#rvx").onclick = rvDiscard;
rvd.onclick = (e) => e.target == rvd && rvDiscard();
rvd.oncancel = (e) => {
  e.preventDefault();
  rvDiscard();
};
$("#send").onclick = () => sel.size && sendFollowUp();
function sendFollowUp() {
  if (!sel.size) return;
  mkDraft();
  const f = final();
  $("#mc").innerHTML = fuHtml(f);
  dr = null;
  $("#prevbox").textContent = "Sent (simulated) as a one-way message to the member.";
  show("mb");
}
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
    if (upl && !live()) {
      setUpl(null); // a loaded file has no saved tags, so it cannot be replayed
      fillRuns(runFile);
    }
    if (m) rst();
    else setPlay(false);
    updateSave();
  },
});
// Save this run: written straight into src/data/recorded/ where the browser allows it (Chrome, Edge),
// otherwise downloaded. Either way the Transcript list picks it up (see recorded.js).
admin.onSave(async () => {
  const r = buildRun({
    member: m.id,
    name: $("#asavename").value,
    transcript: txt.map((l) => [...l]),
    tagsByTurn: runLog,
    priority: runPrio,
    model: agent.budget?.model,
  });
  if (!r.ok) return admin.setSave(false, "Could not save: " + r.error);
  let note = "";
  const ask = (f) =>
    window.confirm(
      `${f} already exists.

Replace it with this run? The saved run is overwritten (git history keeps the old one).`,
    );
  if (canWriteFolder()) {
    admin.setSave(false, "Saving…");
    const s = await saveToFolder(r.file, r.json, ask);
    if (s.ok) {
      runIndex = (await loadIndex()).runs;
      setUpl(null); // the loaded file is now a saved run: select it
      fillRuns(r.file);
      runFile = r.file;
      showLoaded();
      rec = recP = null; // loaded again on the next replay
      const bad = s.problems.length ? ` Skipped invalid files: ${s.problems.join("; ")}` : "";
      return admin.setSave(
        true,
        `${s.replaced ? "Replaced" : "Saved"} ${r.file} in src/data/recorded/ and updated the list. Commit and push it to publish.${bad}`,
      );
    }
    if (s.cancelled) return admin.setSave(true, "Save cancelled. Nothing was written.");
    note = s.error + " ";
  }
  if (runs().some((x) => x.file === r.file) && !ask(r.file))
    return admin.setSave(true, "Save cancelled. Nothing was written.");
  download(r.file, r.json);
  admin.setSave(
    true,
    `${note}Downloaded ${r.file}. Put it in src/data/recorded/; it is listed after the next npm start or push.`,
  );
});
setPlay(false);
