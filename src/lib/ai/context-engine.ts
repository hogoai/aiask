import type { AIASKWorkspaceContextOptions, PartnerRole } from "./contracts";

export const AI_CONTEXT_SOURCES = ["notes", "tasks", "calendar", "proactive", "document"] as const;
export type AIContextSource = typeof AI_CONTEXT_SOURCES[number];
export type AIContextSourceStatus = "ready" | "empty" | "incomplete" | "unavailable" | "not_requested" | "not_applicable" | "missing";
export type AIWorkspaceContextOptions = AIASKWorkspaceContextOptions;
export type AIContextCandidate = {
  source: AIContextSource;
  recordId?: string;
  text: string;
  relevanceText?: string;
  updatedAt?: string | null;
  evidence: "user_record" | "user_confirmed" | "derived_signal" | "selected_reference";
};
export type AIContextSourceData = { status: AIContextSourceStatus; records: AIContextCandidate[] };
export type AIWorkspaceContextInput = {
  role: PartnerRole;
  userRequest: string;
  options: AIWorkspaceContextOptions;
  sources: Record<AIContextSource, AIContextSourceData>;
  priority?: AIContextSource[];
  excludeRecordIds?: string[];
};
export type AIContextReceipt = {
  processing?: "local" | "provider";
  range?: string;
  role: PartnerRole;
  sources: Record<AIContextSource, { status: AIContextSourceStatus; included: number; omitted: number }>;
  totalIncluded: number;
  characterLimit: number;
};
export type AIWorkspaceContextSnapshot = {
  provenance: "server_verified_personal_workspace";
  coverage: Record<AIContextSource, AIContextSourceStatus>;
  records: Array<{ source: AIContextSource; evidence: AIContextCandidate["evidence"]; text: string }>;
  limitations: string[];
};

export const AI_CONTEXT_CHARACTER_LIMIT = 6500;
const MAX_RECORD_CHARACTERS = 620;
const SOURCE_LIMITS: Record<AIContextSource, number> = { notes: 4, tasks: 5, calendar: 4, proactive: 3, document: 1 };

const ROLE_SOURCE_PRIORITY: Record<PartnerRole, readonly AIContextSource[]> = {
  guide: ["notes", "proactive", "tasks"],
  planner: ["tasks", "calendar", "notes"],
  action_partner: ["tasks", "notes", "proactive", "document"],
  knowledge_partner: ["notes", "document"],
  advisor: ["tasks", "notes", "calendar", "proactive"],
  evaluator: ["tasks", "notes", "calendar", "proactive"],
};

export function getRoleAIContextSources(role: PartnerRole): readonly AIContextSource[] {
  return ROLE_SOURCE_PRIORITY[role];
}

const STOP_WORDS = new Set("about after again against also and are around because before between could from have into just more most need only other should that their them then there these they this through under until what when where which while with would your user request".split(" "));

function tokens(value: string) {
  const result = new Set<string>();
  const normalized = value.normalize("NFKC").toLocaleLowerCase();
  for (const match of normalized.matchAll(/[\p{L}\p{N}]{2,}/gu)) {
    const word = match[0];
    if (!STOP_WORDS.has(word)) result.add(word);
    if (/\p{Script=Han}/u.test(word) && word.length > 2) {
      for (let index = 0; index < word.length - 1; index += 1) result.add(word.slice(index, index + 2));
    }
  }
  return result;
}

function cleanText(value: string, maximum = MAX_RECORD_CHARACTERS) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, maximum);
}

function recencyScore(value?: string | null) {
  if (!value) return 0;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return 0;
  return Math.max(0, 3 - Math.max(0, Date.now() - time) / (1000 * 60 * 60 * 24 * 180));
}

/** Selects a small role-aware context snapshot. It never includes record IDs or client ownership claims. */
export function buildAIWorkspaceContext(input: AIWorkspaceContextInput) {
  const priority = input.priority ?? ROLE_SOURCE_PRIORITY[input.role];
  const priorityIndex = new Map(priority.map((source, index) => [source, index]));
  const queryTokens = tokens(input.userRequest);
  const roleSources = new Set(priority);
  const selectableSources = ["notes", "tasks", "calendar", "proactive"] as const;
  const selected: AIContextSource[] = selectableSources
    .filter(source => input.options[source] && roleSources.has(source));
  if (input.sources.document.records.length && roleSources.has("document")) selected.push("document");

  const coverage = {} as Record<AIContextSource, AIContextSourceStatus>;
  const receiptSources = {} as AIContextReceipt["sources"];
  for (const source of AI_CONTEXT_SOURCES) {
    const requested = source === "document" ? Boolean(input.priority?.includes("document") || input.sources.document.records.length) : input.options[source];
    if (!requested) {
      coverage[source] = "not_requested";
    } else if (!roleSources.has(source)) {
      coverage[source] = "not_applicable";
    } else {
      coverage[source] = input.sources[source].status;
    }
    receiptSources[source] = { status: coverage[source], included: 0, omitted: 0 };
  }

  const candidates = selected.flatMap(source => input.sources[source].records
    .filter(record => record.source === source && typeof record.text === "string" && record.text.trim())
    .filter(record => !record.recordId || !input.excludeRecordIds?.includes(record.recordId))
    .map(record => {
      const sourceIndex = priorityIndex.get(source) ?? priority.length;
      const recordTokens = tokens(`${record.text} ${record.relevanceText ?? ""}`.slice(0, 2000));
      let overlap = 0;
      for (const token of queryTokens) if (recordTokens.has(token)) overlap += 1;
      const score = Math.max(0, priority.length - sourceIndex) * 2 + Math.min(overlap, 12) * 5 + recencyScore(record.updatedAt);
      return { record, text: cleanText(record.text, MAX_RECORD_CHARACTERS + 1), score, source };
    }).filter(candidate => candidate.text));

  candidates.sort((a, b) => b.score - a.score || b.source.localeCompare(a.source));
  if (input.priority) {
    // Reserve a first slot for each relevant module before filling the rest.
    const first = new Set(priority.map(source => candidates.find(item => item.source === source)));
    candidates.sort((a, b) => Number(first.has(b)) - Number(first.has(a)) ||
      priority.indexOf(a.source) - priority.indexOf(b.source));
  }
  const usedBySource = new Map<AIContextSource, number>();
  const records: AIWorkspaceContextSnapshot["records"] = [];
  for (const candidate of candidates) {
    const sourceCount = usedBySource.get(candidate.source) ?? 0;
    if (sourceCount >= SOURCE_LIMITS[candidate.source]) {
      receiptSources[candidate.source].omitted += 1;
      continue;
    }
    const text = candidate.text.slice(0, MAX_RECORD_CHARACTERS);
    if (!text) {
      receiptSources[candidate.source].omitted += 1;
      continue;
    }
    const nextRecord = { source: candidate.source, evidence: candidate.record.evidence, text };
    const projected = JSON.stringify({
      provenance: "server_verified_personal_workspace",
      coverage,
      records: [...records, nextRecord],
      limitations: [],
    }).length;
    // Reserve room for source coverage and bounded-limit explanations.
    if (projected > AI_CONTEXT_CHARACTER_LIMIT - 512) {
      receiptSources[candidate.source].omitted += 1;
      continue;
    }
    records.push(nextRecord);
    usedBySource.set(candidate.source, sourceCount + 1);
    receiptSources[candidate.source].included += 1;
    if (candidate.text.length > text.length) receiptSources[candidate.source].omitted += 1;
  }

  const limitations = AI_CONTEXT_SOURCES.filter(source => coverage[source] === "incomplete" || receiptSources[source].omitted > 0)
    .map(source => `${source}: selection is bounded; not all records are included`);
  const snapshot: AIWorkspaceContextSnapshot = {
    provenance: "server_verified_personal_workspace",
    coverage,
    records,
    limitations,
  };
  const receipt: AIContextReceipt = {
    role: input.role,
    sources: receiptSources,
    totalIncluded: records.length,
    characterLimit: AI_CONTEXT_CHARACTER_LIMIT,
  };
  return { snapshot, receipt };
}
