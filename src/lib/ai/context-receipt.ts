import type { AIContextReceipt, AIContextSource, AIContextSourceStatus } from "./context-engine";
import type { PartnerRole } from "./contracts";

const CONTEXT_SOURCE_LABELS: Record<AIContextSource, string> = {
  notes: "Notes & Ideas", tasks: "To-do", calendar: "Calendar", proactive: "Proactive follow-up", document: "Files",
};

export function readAIContextReceipt(value: unknown): AIContextReceipt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.role !== "string" || !record.sources || typeof record.sources !== "object" || Array.isArray(record.sources)) return null;
  const sourceRecord = record.sources as Record<string, unknown>;
  const sourceKeys: AIContextSource[] = ["notes", "tasks", "calendar", "proactive", "document"];
  const validStatuses: AIContextSourceStatus[] = ["ready", "empty", "incomplete", "unavailable", "not_requested", "not_applicable", "missing"];
  const sources = {} as AIContextReceipt["sources"];
  for (const key of sourceKeys) {
    const item = sourceRecord[key];
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const source = item as Record<string, unknown>;
    if (!validStatuses.includes(source.status as AIContextSourceStatus) || !Number.isInteger(source.included) || !Number.isInteger(source.omitted)) return null;
    sources[key] = { status: source.status as AIContextSourceStatus, included: source.included as number, omitted: source.omitted as number };
  }
  if (!Number.isInteger(record.totalIncluded) || !Number.isInteger(record.characterLimit)) return null;
  return {
    ...(record.processing === "local" || record.processing === "provider" ? { processing: record.processing } as const : {}),
    ...(typeof record.range === "string" && /^[0-9 .→–…-]{10,30}$/.test(record.range) ? { range: record.range } : {}),
    role: record.role as PartnerRole, sources, totalIncluded: record.totalIncluded as number, characterLimit: record.characterLimit as number };
}

export function describeAIContextReceipt(receipt: AIContextReceipt) {
  const lines = (Object.keys(receipt.sources) as AIContextSource[]).flatMap(source => {
    const item = receipt.sources[source];
    if (item.status === "not_requested") return [];
    if (item.status === "not_applicable") return [`${CONTEXT_SOURCE_LABELS[source]} not included for this request`];
    if (item.status === "missing") return [`${CONTEXT_SOURCE_LABELS[source]} no longer available`];
    if (item.status === "unavailable") return [`${CONTEXT_SOURCE_LABELS[source]} unavailable`];
    if (item.status === "empty") return [`No ${CONTEXT_SOURCE_LABELS[source]} records found`];
    const suffix = item.status === "incomplete" || item.omitted > 0 ? "; selection limited" : "";
    return [`${CONTEXT_SOURCE_LABELS[source]}: ${item.included}${suffix}`];
  });
  if (receipt.range) lines.push(receipt.range);
  if (receipt.processing) lines.push(receipt.processing === "local" ? "No AI provider used" : "Shared with DeepSeek");
  return lines;
}
