import type { TraceStage, TraceStatus } from "./contracts";

/** Values are deliberately restricted to safe counts and enumerated categories. */
export type SafeTraceMetadata = { sourceCount?: number; operationCount?: number;
  category?: "conversation" | "document" | "spreadsheet" | "planner" | "other";
  errorCategory?: "authorization" | "retrieval" | "intent" | "provider" | "validation" | "persistence" | "unknown" };

export function createRequestTrace(requestId: string, emit: (event: Record<string, unknown>) => void = console.info) {
  const started = Date.now();
  return {
    mark(stage: TraceStage, status: TraceStatus, metadata: SafeTraceMetadata = {}) {
      // Construct a fresh allowlisted object; never forward a request, prompt, source title or model output.
      emit({ event: "ai.orchestrator.trace", requestId, stage, status,
        durationMs: Math.max(0, Date.now() - started),
        ...(metadata.sourceCount !== undefined ? { sourceCount: metadata.sourceCount } : {}),
        ...(metadata.operationCount !== undefined ? { operationCount: metadata.operationCount } : {}),
        ...(metadata.category ? { category: metadata.category } : {}),
        ...(metadata.errorCategory ? { errorCategory: metadata.errorCategory } : {}) });
    },
  };
}
