import type { EvidenceBundle, ExecutionReceipt, OperationPlan } from "./contracts";

export type ReplayLayer = 1 | 2 | 3 | 4;
export type ReplayAdapter<Operation, Result> = {
  retrieve: () => Promise<EvidenceBundle>;
  plan: (evidence: EvidenceBundle) => Promise<OperationPlan<Operation>>;
  execute: (evidence: EvidenceBundle, plan: OperationPlan<Operation>) => Promise<Result>;
  verify: (result: Result, plan: OperationPlan<Operation>) => Promise<ExecutionReceipt>;
};

/** Same contract at every level; only the injected evidence/plan source changes. */
export async function replay<Operation, Result>(layer: ReplayLayer, reference: {
  evidence: EvidenceBundle; plan: OperationPlan<Operation> }, adapter: ReplayAdapter<Operation, Result>) {
  let stage: "retrieval" | "planning" | "execution" | "verification" = "retrieval";
  try {
    const evidence = layer === 1 || layer === 3 ? reference.evidence : await adapter.retrieve();
    if (evidence.authorization !== "granted" || evidence.retrieval !== "ready")
      return { layer, stage, status: "blocked" as const, evidence };
    stage = "planning";
    const plan = layer === 1 || layer === 2 ? reference.plan : await adapter.plan(evidence);
    if (plan.missingInformation.length || plan.confirmation === "user_required")
      return { layer, stage, status: "awaiting_clarification" as const, evidence, plan };
    stage = "execution";
    const result = await adapter.execute(evidence, plan);
    stage = "verification";
    const receipt = await adapter.verify(result, plan);
    return { layer, stage, status: receipt.completion === "completed" && receipt.validation === "passed" ? "passed" as const : "failed" as const,
      evidence, plan, receipt };
  } catch (error) {
    return { layer, stage, status: "failed" as const,
      errorCategory: error instanceof Error ? error.name : "unknown" };
  }
}
