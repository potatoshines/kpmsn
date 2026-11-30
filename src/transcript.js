// Transcript helpers for live recordings and uploaded files: reading a transcript in any language,
// guessing its language, highlighting concern keywords, and writing the downloadable .txt file.
// No DOM here, so node --test covers all of it (tests/transcript.test.js).
//
// A transcript is a list of lines: [speaker, text, seconds?], where speaker is "Rep" or "Member" and
// seconds (optional) is when the line was said, counted from the start of the call.
import { esc, escAttr } from "./card.js";
import { RULES } from "./data/tag-rules.js";
import { humanTag } from "./data/catalog.js";

export const MAX_FILE_BYTES = 1_000_000,
  MAX_LINES = 2000;

// Languages offered for live speech recognition (BCP-47 codes the Web Speech API understands).
export const SPEECH_LANGS = [
  ["en-US", "English"],
  ["es-US", "Spanish (Español)"],
  ["zh-CN", "Mandarin, simplified (普通话)"],
  ["zh-TW", "Mandarin, traditional (國語)"],
  ["yue-Hant-HK", "Cantonese (粵語)"],
  ["vi-VN", "Vietnamese (Tiếng Việt)"],
  ["fil-PH", "Tagalog (Filipino)"],
  ["ko-KR", "Korean (한국어)"],
  ["ru-RU", "Russian (Русский)"],
  ["ja-JP", "Japanese (日本語)"],
];
export const LANG_NAMES = {
  en: "English",
  es: "Spanish",
  zh: "Chinese",
  vi: "Vietnamese",
  tl: "Tagalog",
  ko: "Korean",
  ja: "Japanese",
  ru: "Russian",
  ar: "Arabic",
  hi: "Hindi",
};
// Languages the keyword rules in tag-rules.js understand.
export const RULE_LANGS = new Set(["en", "es", "zh", "vi", "tl", "ko"]);

// "es-US" -> "es", "fil-PH" -> "tl", "yue-Hant-HK" -> "zh".
export function langOfSpeech(code) {
  const b = String(code || "")
    .toLowerCase()
    .split("-")[0];
  return b === "fil" ? "tl" : b === "yue" || b === "cmn" ? "zh" : b;
}

// The member record says e.g. "Spanish / English": start recognition in the first language listed.
export function speechLangFor(memberLang) {
  const first = String(memberLang || "")
    .split(/[/,]/)[0]
    .trim()
    .toLowerCase();
  const map = {
    spanish: "es-US",
    mandarin: "zh-CN",
    chinese: "zh-CN",
    cantonese: "yue-Hant-HK",
    vietnamese: "vi-VN",
    tagalog: "fil-PH",
    filipino: "fil-PH",
    korean: "ko-KR",
    russian: "ru-RU",
    japanese: "ja-JP",
  };
  return map[first] || "en-US";
}

// ---------- Language detection (a rough guess from scripts and common words) ----------
const COMMON = {
  en: "the and to is you my it that have for with this was are not can what",
  es: "el la los las que de y en por para con una es estoy tengo mi muy pero usted gracias puedo",
  tl: "ang ng mga sa po ako ko na hindi ba namin kayo opo ito niyo",
};
const COMMON_SETS = Object.fromEntries(
  Object.entries(COMMON).map(([k, v]) => [k, new Set(v.split(" "))]),
);
const VI_CHARS =
  /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/giu;

export function detectLang(text) {
  const s = String(text || "");
  const n = (re) => (s.match(re) || []).length;
  const c = {
    ko: n(/[가-힯]/g),
    ja: n(/[぀-ヿ]/g),
    zh: n(/[一-鿿]/g),
    ru: n(/[Ѐ-ӿ]/g),
    ar: n(/[؀-ۿ]/g),
    hi: n(/[ऀ-ॿ]/g),
  };
  const latin = n(/[a-z]/gi);
  const [top, count] = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
  // One CJK character carries about as much as a short word, so a few of them outweigh many letters.
  if (count && count * 3 >= latin) return c.ja && c.ja >= c.zh * 0.15 ? "ja" : top;
  const words = s.toLowerCase().match(/[\p{L}']+/gu) || [];
  if (!words.length) return "en";
  if (n(VI_CHARS) >= Math.max(2, words.length * 0.15)) return "vi";
  const score = { en: 0, es: n(/[ñ¿¡]/g) * 3, tl: 0 };
  for (const w of words) for (const k in COMMON_SETS) if (COMMON_SETS[k].has(w)) score[k]++;
  return Object.entries(score).sort((a, b) => b[1] - a[1] || (a[0] === "en" ? -1 : 1))[0][0];
}
export const langName = (code) => LANG_NAMES[code] || "Other";

// ---------- Speaker labels in several languages ----------
const REP_WORDS = [
  "rep",
  "representative",
  "agent",
  "advisor",
  "adviser",
  "operator",
  "csr",
  "staff",
  "representante",
  "agente",
  "asesor",
  "asesora",
  "operador",
  "operadora",
  "代表",
  "客服",
  "专员",
  "專員",
  "接线员",
  "接線員",
  "đại diện",
  "nhân viên",
  "tư vấn viên",
  "kinatawan",
  "ahente",
  "상담원",
  "상담사",
  "직원",
  "담당자",
  "представитель",
  "оператор",
  "агент",
  "担当者",
  "オペレーター",
];
const MEMBER_WORDS = [
  "member",
  "caller",
  "customer",
  "patient",
  "client",
  "miembro",
  "socio",
  "socia",
  "afiliado",
  "afiliada",
  "paciente",
  "cliente",
  "llamante",
  "会员",
  "會員",
  "会員",
  "成员",
  "成員",
  "病人",
  "患者",
  "客户",
  "客戶",
  "来电者",
  "來電者",
  "thành viên",
  "hội viên",
  "bệnh nhân",
  "khách hàng",
  "người gọi",
  "miyembro",
  "pasyente",
  "kliyente",
  "tumatawag",
  "회원",
  "가입자",
  "환자",
  "고객",
  "участник",
  "пациент",
  "клиент",
];
const CJK = /[぀-ヿ一-鿿가-힯]/;

// "Rep (Ana)" -> "Rep", "Miembro" -> "Member", "客服代表" -> "Rep", "Speaker 1" -> null.
export function speakerOf(label) {
  const n = String(label || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
  if (!n) return null;
  const padded = ` ${n} `;
  const has = (w) => (CJK.test(w) ? n.includes(w) : padded.includes(` ${w} `));
  if (n.includes("member services") || REP_WORDS.some(has)) return "Rep";
  if (MEMBER_WORDS.some(has)) return "Member";
  return null;
}

// "01:02" -> 62, "1:02:03" -> 3723.
export const toSec = (t) => String(t).split(":").reduce((a, x) => a * 60 + Number(x), 0);
const TS = /^[[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})(?:[.,]\d{1,3})?[\])]?\s*[-–—]?\s*/;
const CUE = /^((?:\d{1,2}:)?\d{1,2}:\d{2})(?:[.,]\d+)?\s*-->/;
const LABEL = /^([^:：]{1,40}?)\s*[:：]\s*(.*)$/;

// Reads a transcript file: plain text ("Rep: ..." / "Member: ..." in any of the languages above, with
// optional [mm:ss] times), WebVTT (<v Name> voices) or SRT. Lines without a label continue the line
// before. If no label is recognised but there are two or more labels (e.g. "Speaker 1:" and
// "Speaker 2:"), the first one to speak is taken as the representative and the next as the member,
// and `guessed` says so. With no labels at all, each line is kept unlabeled and `unlabeled` is true.
// Returns { lines, guessed, unlabeled } or { error }.
export function parseTranscript(raw) {
  const rows = String(raw ?? "")
    .replace(/^﻿/, "")
    .split(/\r\n|\r|\n/);
  const out = [];
  let cueTs = null,
    heldLabel = null;
  for (const row of rows) {
    let s = row.trim();
    if (!s || s.startsWith("#") || /^WEBVTT/i.test(s) || /^NOTE\b/.test(s) || /^\d+$/.test(s))
      continue;
    const cue = s.match(CUE);
    if (cue) {
      cueTs = toSec(cue[1]);
      continue;
    }
    let ts = cueTs;
    cueTs = null;
    const t = s.match(TS);
    if (t && t[0].length < s.length) {
      ts = toSec(t[1]);
      s = s.slice(t[0].length);
    }
    let label = null,
      text = s;
    const v = s.match(/^<v(?:\.[^\s>]+)?\s+([^>]+)>(.*)$/i);
    if (v) [label, text] = [v[1].trim(), v[2]];
    else {
      const l = s.match(LABEL);
      if (l && !/^\d+$/.test(l[1].trim())) {
        if (!l[2].trim()) {
          heldLabel = l[1].trim(); // "Member:" alone on a line, words on the next one
          continue;
        }
        [label, text] = [l[1].trim(), l[2]];
      }
    }
    if (!label && heldLabel) label = heldLabel;
    heldLabel = null;
    text = text.replace(/<[^>]+>/g, "").trim();
    if (text) out.push({ label, who: label ? speakerOf(label) : null, text, ts });
  }
  let guessed = null;
  if (!out.some((o) => o.who)) {
    const order = [];
    for (const o of out)
      if (o.label && o.label.split(/\s+/).length <= 4 && !order.includes(o.label))
        order.push(o.label);
    if (order.length >= 2) {
      guessed = { Rep: order[0], Member: order[1] };
      for (const o of out) o.who = o.label === order[0] ? "Rep" : o.label === order[1] ? "Member" : null;
    }
  }
  // No speaker labels at all (a recording downloaded from this page, or plain notes): every line is
  // kept as its own unlabeled line, speaker "".
  const unlabeled = !guessed && !out.some((o) => o.who);
  const lines = [];
  for (const o of out) {
    const text = (o.label ? `${o.label}: ` : "") + o.text;
    if (unlabeled) lines.push(["", text, o.ts]);
    else if (o.who) lines.push([o.who, o.text, o.ts]);
    else if (lines.length) lines[lines.length - 1][1] += " " + text;
  }
  if (!lines.length) return { error: "The file has no transcript text." };
  if (lines.length > MAX_LINES) return { error: `The transcript has more than ${MAX_LINES} lines.` };
  return { lines, guessed, unlabeled };
}

// ---------- Keyword highlighting ----------
const SPACED = /[\p{L}\p{M}]/u;
// Where the keyword rules match in a line, merged where they overlap. A match inside a word is widened
// to the whole word ("struggl" -> "struggling"), except in Chinese and Japanese, which have no spaces.
export function keywordSpans(text, rules = RULES) {
  const s = String(text ?? ""),
    spans = [];
  for (const r of rules) {
    const re = new RegExp(r.re.source, r.re.flags.replace("g", "") + "g");
    for (const mt of s.matchAll(re)) {
      if (!mt[0]) continue;
      let a = mt.index,
        b = a + mt[0].length;
      const word = (ch) => ch && SPACED.test(ch) && !/[぀-ヿ一-鿿]/.test(ch);
      while (word(s[a - 1]) && word(s[a])) a--;
      while (word(s[b]) && word(s[b - 1])) b++;
      spans.push({ start: a, end: b, tags: [r.tags[0]] });
    }
  }
  spans.sort((x, y) => x.start - y.start || y.end - x.end);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp.start < last.end) {
      last.end = Math.max(last.end, sp.end);
      if (!last.tags.includes(sp.tags[0])) last.tags.push(sp.tags[0]);
    } else merged.push({ ...sp, tags: [...sp.tags] });
  }
  return merged;
}

// The line as HTML, with each concern keyword in a <mark> that names the concern.
export function highlight(text, rules = RULES) {
  const s = String(text ?? "");
  let o = "",
    at = 0;
  for (const sp of keywordSpans(s, rules)) {
    const name = "Concern: " + sp.tags.map(humanTag).join(", ");
    o += `${esc(s.slice(at, sp.start))}<mark title="${escAttr(name)}">${esc(s.slice(sp.start, sp.end))}</mark>`;
    at = sp.end;
  }
  return o + esc(s.slice(at));
}

// The concerns (human-readable tag names) that matched at least one catalog resource.
export const concernsOf = (catalog, items) => [
  ...new Set(items.filter((x) => catalog.idsForTag(x.tag).length).map((x) => humanTag(x.tag))),
];

// ---------- Times and the .txt download ----------
const p2 = (n) => String(n).padStart(2, "0");
export function fmtTime(sec) {
  const t = Math.max(0, Math.floor(Number(sec) || 0)),
    h = Math.floor(t / 3600),
    m = Math.floor((t % 3600) / 60);
  return (h ? `${h}:${p2(m)}` : p2(m)) + ":" + p2(t % 60);
}
export const localStamp = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())} ${p2(x.getHours())}:${p2(x.getMinutes())}`;
};
export const fileStamp = (d) => localStamp(d).replace(" ", "-").replace(":", "");

// The downloadable transcript. Lines starting with "#" are notes that parseTranscript skips, so a
// downloaded file can be uploaded again as it is.
export function toTxt({ lines, startedAt, duration, member, language, concerns = [] }) {
  const head = [
    "# Call transcript · Member Service Navigator (prototype, fictional data)",
    startedAt ? `# Recorded: ${localStamp(startedAt)}` : "",
    duration != null ? `# Length: ${fmtTime(duration)}` : "",
    `# Member: ${member || "not looked up"}`,
    language ? `# Spoken language: ${language}` : "",
    `# Detected concerns: ${concerns.length ? concerns.join(", ") : "none"}`,
    "#",
  ].filter(Boolean);
  const body = lines.map(
    ([w, t, ts]) =>
      `${typeof ts === "number" ? `[${fmtTime(ts)}] ` : ""}${w === "Rep" ? "Representative: " : w === "Member" ? "Member: " : ""}${t}`,
  );
  return head.concat(body).join("\n") + "\n";
}

// File bytes to text: UTF-8 (with or without BOM), UTF-16 with a BOM (Windows "Unicode" exports), and
// Windows-1252 for older Spanish or Tagalog files that are not valid UTF-8.
export function decodeText(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(b);
  }
}
