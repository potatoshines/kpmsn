// Keyword tagger. It stands in for the tagging agent when none is configured (src/config.js) and is the
// fallback when the agent cannot be reached. It also tags live recordings and uploaded transcripts on the
// public site, and it decides which words are highlighted in the transcript. The profile tags
// (tagProfile) always come from here: they read structured fields, so they need no model.
//
// It does what the agent will do: read a member line or the member record and return tags, each one
// with the evidence it came from. Everything after that (matching tags to catalog rows, cards,
// follow-up) works on these items and does not care who produced them:
//
//   { tag: "payment_difficulty", source: "transcript", turn: 2, evidence: "the member's words" }
//   { tag: "outstanding_balance", source: "profile", evidence: "Balance on record: $412.60 ..." }
//
// Tags must come from the catalog's matching_tags vocabulary (tests/tag-rules.test.js checks this).
//
// Each rule lists keywords per language: English, Spanish, Chinese (simplified and traditional),
// Vietnamese, Tagalog and Korean. Other languages still transcribe and upload, but these rules will not
// find their concerns (the live agent can). Do not use \b next to non-ASCII letters: in JavaScript \b
// only knows ASCII letters, so it never matches beside "đ", "ñ" or a Chinese character.

const rule = (tags, words) => ({
  tags,
  re: new RegExp(Object.values(words).flat().join("|"), "iu"),
});

export const RULES = [
  rule(["payment_difficulty"], {
    en: ["afford", "can.t pay", "cannot pay", "struggl", "\\bowe[sd]?\\b"],
    es: [
      "no (?:puedo|podemos|me alcanza para) pagar",
      "no me alcanza",
      "no tengo (?:el )?dinero",
      "me cuesta (?:mucho )?pagar",
      "dificultad(?:es)? (?:para|con) (?:pagar|el pago)",
      "debo dinero",
    ],
    zh: ["付不起", "负担不起", "負擔不起", "交不起", "没钱", "沒錢", "没有钱", "沒有錢", "欠款"],
    vi: ["không đủ tiền", "không trả nổi", "không có tiền", "khó khăn (?:về )?tài chính", "nợ tiền"],
    tl: ["hindi ko (?:kayang|kaya) (?:bayaran|magbayad)", "walang pambayad", "kulang (?:ang )?pera"],
    ko: ["낼 수 없", "낼 돈이 없", "돈이 없", "감당하기 어렵", "형편이 어렵", "지불할 수 없"],
  }),
  rule(["medical_bills"], {
    en: ["bill"],
    es: ["factura", "cobro", "cuenta (?:médica|del hospital)", "estado de cuenta"],
    zh: ["账单", "帳單", "医疗费", "醫療費"],
    vi: ["hóa đơn", "viện phí"],
    tl: ["bayarin", "singil"],
    ko: ["청구서", "고지서", "병원비", "의료비"],
  }),
  rule(["payment_plans", "installment_payments"], {
    en: ["payment plan", "monthly", "installment", "over time"],
    es: ["plan de pagos?", "pagos? mensual(?:es)?", "mensualidad", "a plazos", "en cuotas"],
    zh: ["分期", "付款计划", "付款計劃", "每月付", "按月"],
    vi: ["trả góp", "kế hoạch thanh toán", "trả dần", "hàng tháng"],
    tl: ["hulugan", "buwanang bayad", "buwan-buwan"],
    ko: ["분할", "할부", "매달", "매월", "나눠서"],
  }),
  rule(["rent_assistance", "housing_insecurity"], {
    en: ["\\brent\\b", "housing", "evict", "landlord"],
    es: ["\\brenta\\b", "alquiler", "desalojo", "desalojar", "vivienda", "casero", "arrendador"],
    zh: ["房租", "租金", "住房", "驱逐", "驅逐", "房东", "房東", "赶出去", "趕出去"],
    vi: ["tiền nhà", "tiền thuê nhà", "nhà ở", "chủ nhà", "đuổi (?:ra|khỏi)"],
    tl: ["\\bupa\\b", "pabahay", "pinapaalis", "palalayasin", "may-ari ng bahay"],
    ko: ["월세", "집세", "임대료", "집주인", "퇴거", "쫓겨나", "주거"],
  }),
  rule(["food_assistance", "food_insecurity", "grocery_access"], {
    en: ["food", "groceries", "hungry", "pantry"],
    es: ["comida", "alimentos?", "despensa", "hambre", "mandado", "supermercado"],
    zh: ["食物", "食品", "吃不饱", "吃不飽", "买菜", "買菜", "挨饿", "挨餓"],
    vi: ["thức ăn", "thực phẩm", "đồ ăn", "đói", "đi chợ"],
    tl: ["pagkain", "gutom", "grocery", "pamimili"],
    ko: ["음식", "식료품", "식품", "굶", "배고프", "장보", "장을 보"],
  }),
  rule(["utility_assistance", "utility_bills"], {
    en: ["electric", "utilit", "heating"],
    es: [
      "electricidad",
      "recibo de (?:la )?(?:luz|gas|agua)",
      "(?:pagar|cortar|cortaron|corten) la luz",
      "servicios (?:públicos|básicos)",
      "calefacci[oó]n",
    ],
    zh: ["电费", "電費", "水电", "水電", "煤气", "煤氣", "燃气", "燃氣", "暖气", "暖氣"],
    vi: ["tiền điện", "điện nước", "hóa đơn điện", "sưởi"],
    tl: ["kuryente", "bayad sa tubig"],
    ko: ["전기세", "전기 ?요금", "공과금", "난방", "가스비", "수도세"],
  }),
  rule(["childcare_assistance", "childcare_access"], {
    en: ["childcare", "daycare"],
    es: ["guardería", "cuidado (?:de|para) (?:los |mis )?(?:niños|hijos)", "niñera"],
    zh: ["托儿", "托兒", "日托", "托育", "保姆", "带孩子", "帶孩子"],
    vi: ["giữ trẻ", "nhà trẻ", "trông con", "người trông trẻ"],
    tl: ["\\byaya\\b", "bantay ng (?:bata|anak)"],
    ko: ["어린이집", "보육", "아이 돌봄", "아이를 맡길", "베이비시터"],
  }),
  rule(["prescription_refills", "prescription_delivery"], {
    en: ["refill", "pharmacy", "prescription", "delivery"],
    es: ["receta", "farmacia", "medicamentos?", "medicinas?", "resurtir", "entrega a domicilio"],
    zh: ["处方", "處方", "药房", "藥房", "配药", "配藥", "续药", "續藥", "送药", "送藥", "拿药", "拿藥"],
    vi: ["đơn thuốc", "nhà thuốc", "tiệm thuốc", "lấy thuốc", "mua thuốc", "giao thuốc"],
    tl: ["reseta", "botika", "gamot"],
    ko: ["처방", "약국", "리필", "약 배송", "약을 받"],
  }),
  rule(["diabetes_education", "diabetes_support"], {
    en: ["diabet", "blood sugar"],
    es: ["diab[eé]t", "az[uú]car en la sangre", "glucosa"],
    zh: ["糖尿病", "血糖"],
    vi: ["tiểu đường", "đái tháo đường", "đường huyết"],
    tl: ["asukal sa dugo"],
    ko: ["당뇨", "혈당"],
  }),
  rule(["tobacco_cessation", "quit_smoking"], {
    en: ["smok", "vaping", "tobacco", "nicotine"],
    es: ["fumar", "\\bfumo\\b", "cigarr", "tabaco", "vapear", "nicotina"],
    zh: ["吸烟", "吸煙", "抽烟", "抽煙", "戒烟", "戒煙", "香烟", "香煙", "电子烟", "電子煙", "尼古丁"],
    vi: ["hút thuốc", "thuốc lá", "cai thuốc"],
    tl: ["paninigarilyo", "naninigarilyo", "sigarilyo", "\\byosi\\b", "\\bvape\\b"],
    ko: ["담배", "흡연", "금연", "니코틴"],
  }),
  rule(["pregnancy_support"], {
    en: ["pregnan", "prenatal"],
    es: ["embaraz", "dar a luz"],
    zh: ["怀孕", "懷孕", "孕妇", "孕婦", "产检", "產檢", "产前", "產前"],
    vi: ["mang thai", "có thai", "có bầu", "khám thai"],
    tl: ["buntis", "nagdadalang-tao"],
    ko: ["임신", "임산부", "산전"],
  }),
  rule(["caregiver_support"], {
    en: ["caregiver", "caring for my"],
    es: ["cuidador", "cuido a mi", "cuidando a mi"],
    zh: [
      "照顾(?:我的)?(?:妈妈|爸爸|母亲|父亲|老人|家人|丈夫|妻子)",
      "照顧(?:我的)?(?:媽媽|爸爸|母親|父親|老人|家人|丈夫|妻子)",
      "看护",
      "看護",
    ],
    vi: ["người chăm sóc", "chăm sóc (?:mẹ|bố|ba|cha|chồng|vợ|ông|bà)"],
    tl: ["nag-aalaga (?:ako )?(?:sa|kay)"],
    ko: ["간병", "돌보고 있", "부모님을 돌"],
  }),
];

export const tagText = (text) => [
  ...new Set(RULES.filter((r) => r.re.test(text)).flatMap((r) => r.tags)),
];

export const tagLine = (text, turn) =>
  tagText(text).map((tag) => ({ tag, source: "transcript", turn, evidence: text }));

export function tagProfile(m) {
  const out = [],
    add = (tags, evidence) => tags.forEach((tag) => out.push({ tag, source: "profile", evidence }));
  if (m.due > 0)
    add(["outstanding_balance"], `Balance on record: $${m.due.toFixed(2)} due ${m.dd}`);
  if (m.sn) {
    const why = `Social-needs screening on record: ${m.sn}`;
    if (/food/i.test(m.sn)) add(["food_insecurity"], why);
    else if (/hous|rent|shelter/i.test(m.sn)) add(["housing_insecurity"], why);
    else if (/utilit|electric/i.test(m.sn)) add(["utility_assistance"], why);
    else add(["community_resource_navigation"], why);
  }
  if (/diabet/i.test(m.cond || ""))
    add(["type_2_diabetes", "living_with_diabetes"], `Condition on record: ${m.cond}`);
  return out;
}

// One line of context from the member record to show under a detected concern. The app adds this
// itself from the record; the agent does not need to return it.
export function recordContext(tags, m) {
  const has = (re) => tags.some((t) => re.test(t));
  if (has(/bill|payment|balance|installment|cost/))
    return m.due ? `On record: $${m.due.toFixed(2)} due ${m.dd}` : "On record: no amount due";
  if (has(/prescription|refill|medication|pharmacy|delivery/)) return `On record: ${m.meds}`;
  if (has(/diabet/)) return `On record: ${m.cond}`;
  return `On record: ${m.plan}`;
}
