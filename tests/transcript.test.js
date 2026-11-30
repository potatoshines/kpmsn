import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCatalog } from "../src/data/catalog.js";
import { tagText } from "../src/data/tag-rules.js";
import {
  parseTranscript,
  speakerOf,
  detectLang,
  keywordSpans,
  highlight,
  concernsOf,
  fmtTime,
  toTxt,
  decodeText,
  speechLangFor,
  langOfSpeech,
} from "../src/transcript.js";

const c = buildCatalog(
  readFileSync(new URL("../src/data/kp_resource_opportunity_catalog.csv", import.meta.url), "utf8"),
);

test("speaker labels are recognised in several languages", () => {
  for (const l of ["Rep", "Representative", "Agent (Ana)", "Representante", "客服代表", "Nhân viên", "상담원", "Member Services"])
    assert.equal(speakerOf(l), "Rep", l);
  for (const l of ["Member", "Maria (member)", "Caller", "Miembro", "Paciente", "会员", "會員", "Thành viên", "Miyembro", "회원"])
    assert.equal(speakerOf(l), "Member", l);
  assert.equal(speakerOf("Speaker 1"), null);
});

test("plain text transcripts: labels, times, continuation lines and notes", () => {
  const p = parseTranscript(
    "# a note\n\n[00:03] Rep: Hello, how can I help?\n00:09 Member: I got a bill\nand I can't afford it.\nI owe: about $400\nRep: Let me check.",
  );
  assert.deepEqual(p.lines, [
    ["Rep", "Hello, how can I help?", 3],
    ["Member", "I got a bill and I can't afford it. I owe: about $400", 9],
    ["Rep", "Let me check.", null],
  ]);
  assert.equal(p.guessed, null);
});

test("Spanish and Chinese transcripts parse, full-width colons included", () => {
  const es = parseTranscript("Representante: ¿En qué le puedo ayudar?\nMiembro: No puedo pagar la factura.");
  assert.deepEqual(es.lines.map((l) => l[0]), ["Rep", "Member"]);
  const zh = parseTranscript("客服：您好，请问有什么可以帮您？\n会员：我付不起这个账单。");
  assert.deepEqual(zh.lines.map((l) => l[0]), ["Rep", "Member"]);
  assert.equal(zh.lines[1][1], "我付不起这个账单。");
});

test("unknown labels: the first speaker is guessed as the representative", () => {
  const p = parseTranscript("Speaker 1: Hi, member services.\nSpeaker 2: I need help with rent.\nSpeaker 1: Sure.");
  assert.deepEqual(p.guessed, { Rep: "Speaker 1", Member: "Speaker 2" });
  assert.deepEqual(p.lines.map((l) => l[0]), ["Rep", "Member", "Rep"]);
});

test("WebVTT voices and SRT cues", () => {
  const vtt = parseTranscript(
    "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Rep>Hello there</v>\n\n00:00:04.500 --> 00:00:06.000\n<v Member>My rent is late</v>",
  );
  assert.deepEqual(vtt.lines, [
    ["Rep", "Hello there", 1],
    ["Member", "My rent is late", 4],
  ]);
  const srt = parseTranscript("1\n00:00:01,000 --> 00:00:02,000\nRep: Hi\n\n2\n00:00:02,500 --> 00:00:04,000\nMember: Hello");
  assert.deepEqual(srt.lines, [
    ["Rep", "Hi", 1],
    ["Member", "Hello", 2],
  ]);
});

test("files without speaker labels are kept line by line, unlabeled", () => {
  const p = parseTranscript("[00:02] Thanks for calling.\nI can't pay my bill: it is $400.\n");
  assert.equal(p.unlabeled, true);
  assert.deepEqual(p.lines, [
    ["", "Thanks for calling.", 2],
    ["", "I can't pay my bill: it is $400.", null],
  ]);
  assert.match(parseTranscript("# only notes\n\n").error, /no transcript text/);
});

test("a downloaded recording (no speaker labels) uploads again unchanged", () => {
  const lines = [
    ["", "Thank you for calling, how can I help?", 0],
    ["", "I got a bill and I can’t afford it.", 4],
  ];
  const txt = toTxt({ lines, startedAt: new Date(), duration: 9, language: "English" });
  assert.match(txt, /^\[00:04\] I got a bill/m);
  assert.deepEqual(parseTranscript(txt).lines, lines);
});

test("a downloaded transcript uploads again unchanged", () => {
  const lines = [
    ["Rep", "Thanks for calling.", 2],
    ["Member", "I can’t afford my bill.", 75],
  ];
  const txt = toTxt({ lines, startedAt: new Date(2026, 10, 27, 9, 5), duration: 3725, member: "KP-100234", language: "English", concerns: ["Payment difficulty"] });
  assert.match(txt, /# Length: 1:02:05/);
  assert.match(txt, /\[01:15\] Member: I can’t afford my bill\./);
  assert.deepEqual(parseTranscript(txt).lines, lines);
});

test("language detection", () => {
  assert.equal(detectLang("Hi, I got a bill and I can't pay it this month"), "en");
  assert.equal(detectLang("Hola, tengo una factura y no puedo pagar este mes"), "es");
  assert.equal(detectLang("我付不起这个账单，可以分期吗"), "zh");
  assert.equal(detectLang("Tôi không đủ tiền trả hóa đơn tháng này"), "vi");
  assert.equal(detectLang("Hindi ko po kayang bayaran ang bill ko ngayon"), "tl");
  assert.equal(detectLang("병원비를 낼 수 없어요"), "ko");
  assert.equal(detectLang("請求書の支払いができません"), "ja");
  assert.equal(detectLang("Я не могу оплатить счёт"), "ru");
});

test("keyword rules find concerns in every supported language", () => {
  const cases = {
    "I can't afford my medical bill": ["payment_difficulty", "medical_bills"],
    "No puedo pagar la renta este mes": ["payment_difficulty", "rent_assistance"],
    "我需要食物帮助": ["food_assistance"],
    "Tôi cần lấy thuốc theo đơn thuốc": ["prescription_refills"],
    "Buntis po ako": ["pregnancy_support"],
    "당뇨가 있어요": ["diabetes_education"],
  };
  for (const [s, want] of Object.entries(cases))
    for (const t of want) assert.ok(tagText(s).includes(t), `${s} → ${t}`);
  // "owe" no longer matches inside other words
  assert.deepEqual(tagText("However, the power is fine"), []);
  // Spanish "dar a luz" (give birth) is pregnancy, not a light bill
  assert.deepEqual(tagText("Voy a dar a luz en marzo"), ["pregnancy_support"]);
});

test("highlighting marks whole words, escapes HTML and names the concern", () => {
  assert.deepEqual(
    keywordSpans("I'm struggling with billing").map((s) => [s.start, s.end]),
    [
      [4, 14],
      [20, 27],
    ],
  );
  const h = highlight("<b>I can’t afford</b> it");
  assert.match(h, /^&lt;b&gt;I can’t <mark title="Concern: Payment difficulty">afford<\/mark>&lt;\/b&gt; it$/);
  assert.match(highlight("我付不起账单"), /<mark[^>]*>付不起<\/mark><mark[^>]*>账单<\/mark>/);
  assert.equal(highlight("nothing here"), "nothing here");
});

test("concernsOf lists only tags that reach a catalog resource", () => {
  const items = [
    { tag: "payment_difficulty", turn: 2 },
    { tag: "payment_difficulty", turn: 4 },
    { tag: "not_a_real_tag", turn: 4 },
  ];
  assert.deepEqual(concernsOf(c, items), ["Payment difficulty"]);
});

test("times, file decoding and speech languages", () => {
  assert.equal(fmtTime(0), "00:00");
  assert.equal(fmtTime(65.9), "01:05");
  assert.equal(fmtTime(3600), "1:00:00");
  const utf16 = new Uint8Array([0xff, 0xfe, ...[..."Rep: hí"].flatMap((ch) => [ch.charCodeAt(0), 0])]);
  assert.equal(decodeText(utf16.buffer), "Rep: hí");
  assert.equal(decodeText(new Uint8Array([0x52, 0x3a, 0x20, 0xf1]).buffer), "R: ñ"); // Windows-1252
  assert.equal(speechLangFor("Spanish / English"), "es-US");
  assert.equal(speechLangFor("English / Mandarin"), "en-US");
  assert.equal(langOfSpeech("fil-PH"), "tl");
  assert.equal(langOfSpeech("yue-Hant-HK"), "zh");
});
