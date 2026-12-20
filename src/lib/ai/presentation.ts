import type { PartnerResponse } from "./contracts";

export type Presentation = "conversation" | "introduction" | "analysis" | "document" | "action" | "proactive";

export function presentationFor(message: string, flags: {
  introduction?: boolean; document?: boolean; proactive?: boolean; action?: boolean; detailed?: boolean;
} = {}): Presentation {
  if (flags.introduction) return "introduction";
  if (flags.action) return "action";
  if (flags.document) return "document";
  if (flags.proactive) return "proactive";
  if (flags.detailed || /\b(?:analy[sz]e|analysis|audit|evaluate|assess|compare|trade-?offs?|risks?|opportunities|pros and cons|strateg\w+|analysiere|vergleiche|risiken|bewerte)\b|分析|评估|比较|对比|权衡|风险|利弊|机会|复盘/iu.test(message)) return "analysis";
  return "conversation";
}

export type Section = { title: string; content?: string; items?: string[] };

const normalized = (text: string) => text.normalize("NFKC").replace(/[*_`#]+/g, "").replace(/\s+/gu, " ").trim().toLowerCase().replace(/[.!?。！？]+$/u, "");

export function additionalSections(result: PartnerResponse) {
  const main = normalized(result.perspective);
  const seen = new Set([main, ...result.perspective.split("\n").map(normalized)]);
  function relevant(item: string) {
    const key = normalized(item);
    if (!key || /^(?:none|n\/a|not applicable|no (?:known )?(?:risks|opportunities|questions|uncertainties)(?: identified)?|无|暂无|不适用|keine|entfällt)$/i.test(key) ||
        seen.has(key) || (key.length >= 8 && main.includes(key))) return false;
    seen.add(key);
    return true;
  }
  const sections: Section[] = [];
  function list(title: string, values: string[]) {
    const items = values.filter(relevant);
    if (items.length) sections.push({ title, items });
  }
  list("Questions to explore", result.questions);
  list("Risks", result.risks);
  list("Opportunities", result.opportunities);
  if (relevant(result.nextStep)) sections.push({ title: "Possible next step", content: result.nextStep });
  list("Uncertainty", result.uncertainty);
  return sections;
}

export function additionalDetails(result: PartnerResponse) {
  return additionalSections(result).map(({ title, content, items }) =>
    "## " + title + "\n\n" + (content || items?.map(item => "- " + item).join("\n"))
  ).join("\n\n");
}
