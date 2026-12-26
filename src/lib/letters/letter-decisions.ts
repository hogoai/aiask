// An answer to a letter may object, agree, refuse, terminate, promise to pay or admit something
// only if the user said so. The model sometimes adds such a declaration on its own, so the
// program looks for them in the finished draft and takes out what the request does not name.

export type Decision = "object" | "agree" | "refuse" | "end" | "pay" | "admit";
type Language = "en" | "zh" | "de";

const LABELS: Record<Decision, Record<Language, string>> = {
  object: { zh: "提出异议", de: "Einspruch oder Widerspruch einlegen", en: "lodging an objection" },
  agree: { zh: "表示同意或接受", de: "zustimmen oder akzeptieren", en: "agreeing or accepting" },
  refuse: { zh: "表示拒绝", de: "ablehnen", en: "refusing" },
  end: { zh: "解约或撤回", de: "kündigen oder widerrufen", en: "terminating or withdrawing" },
  pay: { zh: "承诺付款", de: "eine Zahlung zusagen", en: "promising to pay" },
  admit: { zh: "承认对方的指控", de: "einen Vorwurf einräumen", en: "admitting an accusation" },
};

const rule = (...parts: string[]) => new RegExp(parts.map(part => part.replace(/<(?!!)/g, "(?<!\\p{L})").replace(/>/g, "(?!\\p{L})")).join("|"), "iu");
const ME = "(?:本人|我们?|我方|特此|兹|现)";
const SAID: Array<[Decision, RegExp]> = [
  ["object", rule("(?<!sie\\s)<(?:lege|legen|erhebe|erheben)>(?!\\s+sie>).*<(?:einspruch|widerspruch)>", "<(?:einspruch|widerspruch)>.*<(?:lege|erhebe)n?\\s+(?:ich|wir)>",
    "<dass\\s+(?:ich|wir)>.*<(?:einspruch|widerspruch)\\s+(?:einlege|erhebe)n?>", "<widersprechen?\\s+(?:ich|wir)>", "<(?:ich|wir)\\s+(?:\\p{L}+\\s+){0,3}widersprechen?>",
    "<(?:hiermit|wird)>.*<(?:einspruch|widerspruch)\\s+(?:eingelegt|erhoben)>", "<begründung\\s+(?:meines|unseres|des)\\s+(?:einspruch|widerspruch)s>.*<(?:reichen?|folgt|werden?)>",
    "<(?:i|we)\\s+(?:\\p{L}+\\s+){0,3}(?:object|appeal|contest|dispute)>", "<(?:i|we)>.*<(?:lodge|file|submit|raise)>.*<(?:objection|appeal)>", ME + ".{0,40}(?:提出|提起)(?:书面|正式)?(?:异议|申诉|复议|反对)")],
  ["agree", rule("<stimmen?>(?!\\s+sie>).*<zu(?=\\s*(?:[,.;!]|$))", "<(?:bin|sind|erklären?)>.*<einverstanden>", "<(?:akzeptieren?|anerkennen?)\\s+(?:ich|wir)>", "<(?:ich|wir)\\s+(?:\\p{L}+\\s+){0,4}(?:akzeptieren?|anerkennen?)>",
    "<erkennen?\\s+(?:ich|wir)>.*<an(?=\\s*(?:[,.;!]|$))", "<(?:ich|wir)\\s+erkennen?>.*<an(?=\\s*(?:[,.;!]|$))", "<(?:erteilen?|geben?)>(?!\\s+sie>).*<(?:zustimmung|einwilligung)>",
    "<(?:i|we)\\s+(?:\\p{L}+\\s+){0,3}(?:agree|accept|consent)>", ME + ".{0,20}(?:同意|接受)")],
  ["refuse", rule("<lehnen?>(?!\\s+sie>).*<ab(?=\\s*(?:[,.;!]|$))", "<verweigern?e?\\s+(?:ich|wir)>", "<(?:ich|wir)\\s+(?:\\p{L}+\\s+){0,3}verweigern?e?>", "<(?:i|we)\\s+(?:\\p{L}+\\s+){0,3}(?:refuse|decline|reject)>", ME + ".{0,20}拒绝")],
  ["end", rule("<(?:kündigen?|widerrufen?)\\s+(?:ich|wir)>", "<(?:ich|wir)\\s+(?:\\p{L}+\\s+){0,5}(?:kündigen?|widerrufen?)>", "<treten?\\s+(?:ich|wir)>.*<zurück>", "<(?:ich|wir)\\s+treten?>.*<zurück>",
    "<(?:i|we)\\s+(?:\\p{L}+\\s+){0,3}(?:terminate|cancel|withdraw)>", ME + ".{0,20}(?:解除|终止|撤回|解约)")],
  ["pay", rule("<(?:be)?(?:zahlen?|überweisen?|begleichen?)\\s+(?:ich|wir)>", "<(?:ich|wir)\\s+(?:\\p{L}+\\s+){0,3}(?:be)?(?:zahlen?|überweisen?|begleichen?)>", "<werden?\\s+(?:ich|wir)>.*<(?:be)?(?:zahlen|überweisen|begleichen)>", "<(?:ich|wir)\\s+werden?>.*<(?:be)?(?:zahlen|überweisen|begleichen)>",
    "<(?:i|we)\\s+(?:will|shall)\\s+(?:\\p{L}+\\s+){0,2}(?:pay|transfer)>", ME + ".{0,16}(?:将|会)(?:按时|尽快)?(?:支付|缴纳|付款|转账)")],
  ["admit", rule("<räumen?\\s+(?:ich|wir)>.*<ein(?=\\s*(?:[,.;!]|$))", "<(?:ich|wir)\\s+räumen?>.*<ein(?=\\s*(?:[,.;!]|$))", "<(?:ich|wir)\\s+(?:gestehen?|geben?>.*<zu(?=\\s*(?:[,.;!]|$)))", "<(?:i|we)\\s+(?:\\p{L}+\\s+){0,2}admit>", ME + ".{0,12}承认")],
];
const NOT = rule("<(?:nicht|keine[nmrs]?|kein|not|cannot|don['’]t)>", "不(?:同意|接受|会|能)");
/** "Whether I object" or "before I object" declares nothing, unless the sentence does it anyway as a precaution. */
const OPEN = rule("<(?:ob|bevor|vorbehalten|vorbehaltlich|behalten?|gegebenenfalls|solle?n?|müssen?|muss|whether|if|before|may|might|reserve)>", "是否|可能|考虑|保留");
const FIRM = rule("<(?:hiermit|vorsorglich|fristwahrend|hereby)>", "特此");

/** The decisions one sentence or part of a sentence declares in the user's name. */
export function declared(sentence: string): Decision[] {
  const s = sentence.replace(/\*\*/g, "").trim();
  if (OPEN.test(s) && !FIRM.test(s)) return [];
  return [...new Set(SAID.filter(([, pattern]) => pattern.test(s)).flatMap(([kind, pattern]): Decision[] => {
    // "I accept the bill, but cannot pay at once" accepts it: only a negation next to the verb counts.
    const not = NOT.test(s.split(/[,;，；]|\s(?:aber|but)\s/u).find(part => pattern.test(part)) ?? s);
    return !not || kind === "object" || kind === "end" || kind === "refuse" ? [kind] : kind === "admit" ? [] : ["refuse"];
  }))];
}

const NAMED: Record<Decision, RegExp> = {
  object: /异议|申诉|复议|反对|不服|反驳|否认|不同意|不接受|einspr[uü]ch|widerspr[uüei]ch|anfecht|bestreit|nicht einverstanden|object|appeal|contest|dispute|challenge|disagree/giu,
  agree: /(?<!不)同意|(?<!不)接受|认可|确认|答应|可以|没问题|zustimm|stimmen? .{0,30}zu\b|(?<!nicht )einverstanden|akzept|annehm|genehmig|bestätig|\bagree|accept|consent|approv|confirm/giu,
  refuse: /拒绝|不同意|不接受|不付|不交|ablehn|lehnen? .{0,40}ab\b|verweiger|nicht (?:einverstanden|akzept|zahl|zustimm)|refus|declin|reject|disagree|not (?:agree|accept|pay)/giu,
  end: /解约|解除|终止|退租|退订|取消|撤回|撤销|注销|kündig|widerruf|zurücktret|rücktritt|storn|terminat|cancel|withdraw/giu,
  pay: /支付|付款|缴|交罚款|付罚款|付清|转账|分期|zahl|überweis|begleich|\braten|\bpay|instal?ment|transfer/giu,
  admit: /承认|einräum|räumen? .{0,30}ein\b|zugeb|gesteh|\badmit/giu,
};
/** Saying one of these covers the other: whoever agrees to a higher rent also promises to pay it. */
const COVERS: Partial<Record<Decision, Decision[]>> = { object: ["refuse"], refuse: ["object"], agree: ["pay"], pay: ["agree"] };
const UNDECIDED = /不要|不想|不必|不用|别|先不|暂不|是否|要不要|该不该|考虑|研究|咨询|时间.{0,8}准备|(?<!\p{L})(?:kein\p{L}*|nicht|ohne|ob|statt|überleg\p{L}*|prüf\p{L}*|no|not|don['’]t|without|whether|if|consider\p{L}*|decid\p{L}*|instead)(?!\p{L})/iu;
/** "Ich akzeptiere die Forderung nicht", "I cannot accept", "我不会付款": not agreeing is a refusal. */
const NOT_BEFORE = /(?<!\p{L})(?:nicht|kein\p{L}*|not|never|cannot|(?:do|wo|ca)n['’]t)(?!\p{L})|(?:不|无法)(?:会|能|想|愿意?|打算)?$/iu;
const NOT_AFTER = /(?<!\p{L})nicht(?!\p{L}|\s+nur(?!\p{L}))/iu;
const CLAUSE = /[，。；！？,.;!?:：\n]|\s(?:und|and|sondern|aber|but|weil|da|denn|dass|obwohl|damit|wenn|because|since)\s|并|而是|但|因为/u;
const ONLY_TOPIC = /^(?:期|权|的?(?:期限|时间|权利))|^\p{L}*(?:frist|recht)|^\p{L}*\s+(?:zu\s+)?(?:prüf|überleg|erwäg)/iu;

/** The decisions the user's own words name. "Do not object" and "time to consider an objection" name none. */
export function named(words: string): Decision[] {
  const q = words.normalize("NFKC");
  const found = (Object.keys(NAMED) as Decision[]).flatMap(kind => [...q.matchAll(NAMED[kind])].flatMap((match): Decision[] => {
    const before = q.slice(Math.max(0, match.index - 28), match.index).split(CLAUSE).at(-1)!;
    const after = q.slice(match.index + match[0].length);
    const negated = NOT_AFTER.test(match[0] + after.split(CLAUSE)[0]);
    if ((kind === "agree" || kind === "pay") && (negated || NOT_BEFORE.test(before))) return ["refuse"];
    // "nicht einverstanden" is a refusal in itself, "ich lehne nicht ab" is none.
    if (negated && !/^nicht/iu.test(match[0])) return [];
    return !UNDECIDED.test(before) && !ONLY_TOPIC.test(after.slice(0, 24)) ? [kind] : [];
  }));
  return [...new Set(found.flatMap(kind => [kind, ...(COVERS[kind] ?? [])]))];
}

// A date such as 17. Dezember and a short form such as Nr. do not end a sentence.
const SENTENCE = /(?<=[.!?])(?<!(?<!\d{3})\d\.)(?<!(?<!\p{L})(?:Nr|Az|Abs|Art|Dr|Str|St|Hr|Fr|bzw|ggf|inkl|zzgl|vgl|lit|Ziff|z|B)\.)\s+(?=[\p{Lu}*„"([])|(?<=[。！？])/u;
const HEADING = /^((?:\*\*)?(?:betreff|subject|主题)?\s*[:：]?\s*(?:\*\*)?)(einspruch|widerspruch|objection|appeal)\s+(?:gegen|to|against)\s+(?:(?:den|die|das|the|your|ihren?|ihr|meinen?|meine)\s+)?/iu;

function withoutDecisions(line: string, allowed: Decision[], removed: Set<Decision>) {
  const heading = HEADING.exec(line);
  if (heading && line.length < 200 && !allowed.includes("object")) {
    removed.add("object");
    return heading[1] + (/[:：]/u.test(heading[1]) ? "" : /^[oa]/iu.test(heading[2]) ? "Your letter: " : "Ihr Schreiben: ") + line.slice(heading[0].length);
  }
  const open = (part: string) => declared(part).filter(kind => !allowed.includes(kind));
  const kept = line.split(SENTENCE).flatMap(sentence => {
    const found = open(sentence);
    if (!found.length) return [sentence];
    found.forEach(kind => removed.add(kind));
    // "I object and ask for more time": the request stays.
    const parts = sentence.split(/,?\s+(?:und|and|sowie)\s+|;\s+|[，；](?:并|同时)?/u);
    const rest = parts.filter(part => !open(part).length);
    if (rest.length === parts.length || !rest.length) return [];
    const first = rest[0].trim();
    const verb = /^(?:bitte|beantrage|ersuche|möchte|benötige|brauche)(n?)(?!\p{L})/u.exec(first);
    const english = /^(?:ask|request|need|would like)\b/u.test(first);
    const chinese = /^(?:请|恳请|申请|希望|需要)/u.test(first);
    // Anything else is not a sentence on its own.
    if (parts[0] !== rest[0] && !verb && !english && !chinese) return [];
    const start = verb && parts[0] !== rest[0] ? (verb[1] ? "Wir " : "Ich ") : english && parts[0] !== rest[0] ? "I " : "";
    const text = (start + rest.join(/[，；]/u.test(sentence) ? "，" : /\sand\s/u.test(sentence) ? " and " : " und ")).trim();
    return [/[.!?。！？]$/u.test(text) ? text : text + (/\p{Script=Han}$/u.test(text) ? "。" : ".")];
  });
  const text = kept.join(/[。！？]/u.test(line) && !/[.!?]\s/u.test(line) ? "" : " ").trim();
  return (text.match(/\*\*/g)?.length ?? 0) % 2 ? text.replace(/\*\*/g, "") : text;
}

/**
 * Takes declarations out of a draft that the user did not ask for.
 * words is the request; earlier is the version the user already had, whose decisions stay.
 */
export function decisionGuard(words: string, earlier: string, language: Language) {
  const kept = earlier.split("\n").flatMap(line => HEADING.test(line) ? ["object" as const] : line.split(SENTENCE).flatMap(declared));
  const allowed = [...new Set([...named(words), ...kept])];
  const removed = new Set<Decision>();
  return {
    clean: (text: string) => {
      const before = removed.size;
      const found = new Set<Decision>();
      const next = text.split("\n").map(line => withoutDecisions(line, allowed, found));
      found.forEach(kind => removed.add(kind));
      return found.size || removed.size > before ? next.filter((line, index, all) => line || all[index - 1]).join("\n").trim() : text;
    },
    removed: () => [...removed].map(kind => LABELS[kind][language]),
  };
}

const REFERS = /刚才|上面|之前|前面|(?<!\p{L})(?:oben|vorhin|vorher|above|earlier|before|as i said|wie gesagt)(?!\p{L})/iu;
/** The words that may decide: the request, and what the user wrote earlier if the request points to it. A question decides nothing. */
export const decidingWords = (request: string, earlier: string[]) =>
  [request, ...(REFERS.test(request) ? earlier.filter(text => !/[?？吗]\s*$/u.test(text)) : [])].join("\n");
