import type { LetterSnapshot } from "./letter-contracts";

// A wrong letter in a legal term makes an official answer look careless, or changes its meaning.
// The model sometimes shortens long German words, so the program compares them with the letter.
const KNOWN = ["Zeugnisverweigerungsrecht", "Aussageverweigerungsrecht", "Auskunftsverweigerungsrecht", "Zeugenfragebogen", "Anhörungsbogen", "Bußgeldbescheid", "Bußgeldverfahren",
  "Ordnungswidrigkeit", "Geschwindigkeitsüberschreitung", "Fahrtenbuchauflage", "Rechtsbehelfsbelehrung", "Widerspruchsbescheid", "Widerspruchsfrist", "Einspruchsfrist",
  "Vollstreckungsbescheid", "Zwangsvollstreckung", "Mahnbescheid", "Akteneinsicht", "Säumniszuschlag", "Verspätungszuschlag", "Umsatzsteuervoranmeldung", "Betriebskostenabrechnung"];
/** Short nouns are corrected only for a single wrong letter, because many ordinary words are close to them. */
const SHORT = ["Einspruch", "Widerspruch", "Bescheid", "Kündigung", "Bußgeld", "Vollmacht", "Anhörung"];
const WORD = /\p{Script=Latin}{7,}/gu;
const LONG = 10;

function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Long words printed in the letter, as far as it is quoted, and common legal terms. */
export const letterTerms = (letter: Pick<LetterSnapshot, "deadlines" | "sender" | "reference">) =>
  [...new Set([...[...letter.deadlines.map(item => item.quote), letter.sender, letter.reference].flatMap(text => text.match(WORD) ?? []).filter(word => word.length >= LONG), ...KNOWN, ...SHORT])];

/** What the reading made of a sentence is no proof of the spelling. Common terms are corrected there first. */
export const correctQuote = (text: string) => correctTerms(text, [...KNOWN, ...SHORT]);

/** Correct a long word that is almost one of the terms. Another ending of the same word is no mistake. */
export function correctTerms(text: string, terms: string[]) {
  const known = terms.map(term => ({ term, lower: term.toLowerCase() }));
  return text.replace(WORD, word => {
    const lower = word.toLowerCase();
    if (known.some(item => item.lower === lower)) return word;
    const short = word.length < LONG;
    const allowed = word.length >= 18 ? 3 : word.length >= 14 ? 2 : 1;
    const near = known.filter(item => {
      // "widersprich" is a verb, "Einsprich" is a misread noun.
      if (SHORT.includes(item.term) ? !/^\p{Lu}/u.test(word) : short) return false;
      if (Math.abs(item.lower.length - lower.length) > allowed) return false;
      const stem = Math.min(item.lower.length, lower.length) - 2;
      return item.lower.slice(0, stem) !== lower.slice(0, stem) && distance(item.lower, lower) <= allowed;
    });
    return near.length === 1 ? (/^\p{Lu}/u.test(word) ? near[0].term : near[0].lower) : word;
  });
}

/** Fines, witness forms, courts and enforcement always have legal consequences, whatever the reading says. */
export const soundsLegal = (text: string) =>
  /Zeugenfrage|Zeugenbefragung|Zeugenanhörung|als Zeug|Anhörungsbogen|Bu(?:ß|ss)geld|Ordnungswidrigkeit|Verwarn(?:ung|geld)|Strafanzeige|Strafbefehl|Staatsanwalt|Polizei|(?:Amts|Land|Arbeits|Verwaltungs|Finanz|Sozial)gericht|gerichtlich|Mahnbescheid|Vollstreck|Gerichtsvollzieher|Pfändung|Fahrtenbuch|证人|罚款|罚单|违章|超速|警察|法院|检察|强制执行|起诉|传票|\b(?:witness|fine notice|penalty notice|police|court|prosecut\w*|bailiff)\b/iu.test(text);

/** Not testifying is the right of a person. Whether a company can use it is a question for a lawyer. */
export const claimsPersonalRight = (option: string) =>
  /拒绝(?:作证|陈述|回答|提供证词)|沉默权|verweigerungsrecht|(?:aussage|zeugnis|auskunft)\s*(?:zu\s*)?verweiger|\b(?:refus\w*|declin\w*) to testify|\bright to (?:remain silent|refuse)/iu.test(option);
