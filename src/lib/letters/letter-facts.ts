import type { UnsupportedStatement } from "../documents/word-generation";
import { letterText, type LetterSnapshot } from "./letter-contracts";

/**
 * The only texts a fact in an answer may come from: the letter, and what the user really wrote.
 * The choices on the card were written by AIASK, so they say what the user wants but prove nothing.
 */
export function letterGrounds(letter: LetterSnapshot, letters: LetterSnapshot[], written: string[]) {
  const options = [letter, ...letters].flatMap(item => item.reply.options).sort((a, b) => b.length - a.length);
  return [letterText(letter), ...written.map(text => options.reduce((rest, option) => rest.split(option).join(" "), text))].join("\n");
}

export const LETTER_WRITE = [
  "This answers a letter the user received, and it may be used against them. The request names the kind of answer. It is not a statement of facts.",
  "Never say what happened, what the user did, had, showed, paid, knew or intended, or that an accusation is wrong, unless the user wrote it. Denying an accusation or saying the opposite of the letter is also a fact.",
  "Declare only the decision that request itself names. If it asks for more time, an explanation or documents, do not also object, agree, refuse, terminate, promise payment or admit anything, not even as a precaution, and do not name such a step in the title or subject.",
  "If the answer needs such a fact or a reason, write one placeholder in its place that tells the user what to add, for example [Bitte ergänzen: Wie waren die Preise ausgezeichnet?]. A declaration such as objecting, agreeing or asking for a review needs no reason.",
  "Write one letter and nothing else: no second page, form, table, list of details to fill in, or note about the reply. Ask for no personal details the answer does not need.",
  "Never say that something is enclosed, attached, filled in, signed or already sent, unless the user wrote it. A field with a placeholder is not filled in.",
  "Refusing to testify or to make a statement is the right of a person. Never claim it for a company. Write placeholders for the person who claims it and for the reason, for example [Bitte ergänzen: Name der Person] and [Bitte ergänzen: Grund].",
].join(" ");

export const LETTER_CHECK = [
  'Also return "claims":[{"quote":"...","source":"...","replacement":"...","about":"..."}] in the same JSON object, or an empty list.',
  "claims lists, at most 8, every sentence that states a fact in the user's own voice: what happened, what the user did, had, showed, paid, sent, enclosed, filled in or knew, and that an accusation is wrong or does not apply.",
  "source is the passage in grounds that says the same, copied character by character. It is empty if grounds does not say it. A passage that says the opposite, or only names the topic, is no source. The request is never a source.",
  "List in unsupported every declaration that request does not name: objecting, agreeing, refusing, terminating, promising payment or admitting something.",
  "Not claims: the declarations and requests that request does name, such as objecting, agreeing, asking for documents, more time, a review or a confirmation; sentences that only repeat what the letter says as the content of the letter; polite phrases; placeholders.",
  "quote and about are as in unsupported. replacement is that sentence with a placeholder in square brackets instead of the unproven fact, in the language of the answer, or an empty string. Do not list a claim in unsupported again.",
  "If the request names a topic but grounds holds no facts about it, a placeholder for them fulfils that part. The amount, dates, names and numbers of the letter are never unsupported.",
].join(" ");

/** Letters and digits only, but marks between two digits stay: 1.12. is not 11.2., and 12,50 is not 1250. */
const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, (mark, at: number, all: string) =>
  /\d/.test(all[at - 1] ?? "") && /\d/.test(all[at + mark.length] ?? "") ? mark.trim() || " " : "");
/** The passage as a whole. Part of a longer number is a different number. */
function holds(known: string, proof: string) {
  for (let at = known.indexOf(proof); at >= 0; at = known.indexOf(proof, at + 1)) {
    const before = /^\d/.test(proof) && /\d[.,/-]?$/.test(known.slice(Math.max(0, at - 2), at));
    const after = /\d$/.test(proof) && /^[.,/-]?\d/.test(known.slice(at + proof.length, at + proof.length + 2));
    if (!before && !after) return true;
  }
  return false;
}
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const figures = (value: string) => value.match(/\d[\d.,/-]*\d|\d/g) ?? [];

/** The facts nobody supplied. The program looks up each source itself. Null if the check did not answer. */
export function unprovenClaims(value: unknown, grounds: string): UnsupportedStatement[] | null {
  if (typeof value !== "object" || value === null || !("claims" in value) || !Array.isArray(value.claims)) return null;
  const known = plain(grounds);
  return value.claims.flatMap((item: unknown): UnsupportedStatement[] => {
    if (typeof item !== "object" || item === null) return [];
    const { quote, source, replacement, about } = item as Record<string, unknown>;
    const sentence = text(quote);
    const proof = plain(text(source));
    if (sentence.length < 4 || (proof.length >= 4 && holds(known, proof))) return [];
    const next = text(replacement);
    // Without a placeholder the new sentence could still hold the claim.
    return [{ quote: sentence, about: text(about).replace(/\s+/g, " ").slice(0, 200) || sentence.slice(0, 200), replacement: /\[[^[\]\n]{2,160}\]/.test(next) ? next : "", fact: true }];
  }).slice(0, 8);
}

/** A note such as "amount" about a figure that is printed in the letter and stays in the answer. */
export function repeatsLetter({ quote, replacement, about }: UnsupportedStatement, grounds: string) {
  const used = figures(quote);
  return used.length > 0 && used.every(figure => grounds.includes(figure) && replacement.includes(figure)) &&
    /金额|日期|编号|案号|卷号|betrag|datum|aktenzeichen|nummer|\b(?:amount|date|reference|number)\b/iu.test(about);
}
