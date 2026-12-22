/** Contracts for controlled application operations. No model or provider types belong here. */
export type EvidenceBundle = {
  sources: Array<{ kind: "document" | "conversation" | "artifact" | "workspace"; id: string; version?: string }>;
  structuredData: unknown;
  authorization: "granted" | "denied" | "unknown";
  retrieval: "ready" | "empty" | "incomplete" | "failed";
  freshness: "current" | "saved" | "unknown";
  validation: "verified" | "unverified" | "conflict";
  uncertainty: string[];
  conflicts: string[];
};

export type OperationPlan<Operation = unknown> = {
  objective: string;
  target?: { kind: "document" | "artifact" | "conversation" | "record"; id: string; version?: number };
  operations: Operation[];
  requiredParameters: string[];
  missingInformation: string[];
  confirmation: "none" | "user_required";
  expectedOutcomes: string[];
};

export type ExecutionReceipt = {
  operations: Array<{ name: string; status: "completed" | "skipped" | "failed" }>;
  validation: "passed" | "failed" | "not_run";
  persistence: "saved" | "failed" | "not_required" | "not_attempted";
  artifact?: { id: string; version: number };
  failureStage?: TraceStage;
  completion: "completed" | "awaiting_clarification" | "failed";
};

export type TraceStage = "context_retrieval" | "evidence_selection" | "intent_resolution" |
  "operation_planning" | "capability_dispatch" | "execution" | "verification" |
  "persistence" | "response_generation";
export type TraceStatus = "started" | "passed" | "failed" | "skipped";
