import type { ModelUsage } from "./contracts";
import { recordModelCall } from "./usage";

const budgets = {
  chat: [2048, 4096],
  planner: [4096, 8192],
  image: [4096, 8192],
  document: [8192, 16384],
  complexDocument: [16384, 16384],
} as const;
export type OutputTask = keyof typeof budgets;

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function add(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

class Attempt {
  category = "connection";
  status: number | null = null;
  reason = "unknown";
  reasoningTokens: number | null = null;
  usage: ModelUsage = { inputTokens: null, outputTokens: null, totalTokens: null };

  constructor(readonly limit: number, readonly retry: boolean) {}

  received(response: Response) {
    this.status = count(response.status);
    this.category = response.ok ? "invalid_envelope" : "http_error";
  }

  decoded(payload: unknown, finish: unknown) {
    recordModelCall(payload);
    const usage = record(record(payload).usage);
    this.usage = {
      inputTokens: count(usage.prompt_tokens ?? usage.input_tokens),
      outputTokens: count(usage.completion_tokens ?? usage.output_tokens),
      totalTokens: count(usage.total_tokens),
    };
    this.reasoningTokens = count(record(usage.completion_tokens_details ?? usage.output_tokens_details).reasoning_tokens ?? usage.reasoning_tokens);
    // Never log arbitrary provider strings or the reasoning itself.
    if (typeof finish === "string" && ["length", "max_output_tokens", "stop", "completed", "content_filter", "failed", "incomplete"].includes(finish))
      this.reason = finish;
    this.category = this.limited ? "output_limit" : this.reason === "content_filter" ? "content_filter" : "invalid_output";
  }

  get limited() { return this.reason === "length" || this.reason === "max_output_tokens"; }
}

// Only the model call can repeat. The caller owns authorization, message IDs and persistence.
export async function withOutputBudget<T>(task: OutputTask, model: string, signal: AbortSignal,
  run: (attempt: Attempt) => Promise<T>): Promise<{ value: T; usage: ModelUsage }> {
  const requestId = crypto.randomUUID();
  let total: ModelUsage | undefined;
  let partial: T | undefined;
  for (const [retryCount, limit] of budgets[task].entries()) {
    const attempt = new Attempt(limit, retryCount === 1);
    const started = Date.now();
    const aggregate = (): ModelUsage => total ? {
      inputTokens: add(total.inputTokens, attempt.usage.inputTokens),
      outputTokens: add(total.outputTokens, attempt.usage.outputTokens),
      totalTokens: add(total.totalTokens, attempt.usage.totalTokens),
    } : attempt.usage;
    try {
      const value = await run(attempt);
      if (!attempt.limited) attempt.category = "ok";
      if (!attempt.limited || attempt.retry) return { value, usage: aggregate() };
      partial = value;
    } catch (error) {
      if (partial !== undefined && attempt.reason !== "content_filter" && (attempt.limited || signal.aborted || attempt.category === "connection"))
        return { value: partial, usage: aggregate() };
      if (!attempt.limited || attempt.retry || signal.aborted) throw error;
    } finally {
      console.info("ai.output", {
        requestId, model: /^deepseek-[a-z0-9.-]{1,48}$/i.test(model) ? model : "configured",
        task, retryCount, limit, httpStatus: attempt.status, finishReason: attempt.reason,
        ...attempt.usage, reasoningTokens: attempt.reasoningTokens, durationMs: Date.now() - started,
        category: signal.aborted ? "timeout" : attempt.category,
      });
    }
    total = aggregate();
  }
  throw new Error("Output budget exhausted.");
}
