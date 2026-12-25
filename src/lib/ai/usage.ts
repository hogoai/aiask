import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";

type Client = Pick<SupabaseClient, "rpc">;
type Meter = { id?: string; client?: Client; feature: string; model: string | null; calls: number; input: number; cached: number; output: number };
export type UsageRefusal = { status: number; code: string; message: string; retryAfter?: number };

const current = new AsyncLocalStorage<Meter>();

function usageKey() {
  return process.env.AI_USAGE_KEY?.trim() || null;
}

function field(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((item, key) => item && typeof item === "object" ? (item as Record<string, unknown>)[key] : undefined, value);
}

function tokens(...values: unknown[]) {
  const found = values.find(value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return typeof found === "number" ? found : 0;
}

/** Adds one answered provider call to the running request. Outside a metered request it does nothing. */
export function recordModelCall(payload: unknown) {
  const meter = current.getStore();
  const usage = field(payload, "usage");
  if (!meter || !usage) return;
  meter.calls += 1;
  meter.input += tokens(field(usage, "prompt_tokens"), field(usage, "input_tokens"));
  meter.output += tokens(field(usage, "completion_tokens"), field(usage, "output_tokens"));
  meter.cached += tokens(field(usage, "prompt_cache_hit_tokens"), field(usage, "prompt_tokens_details", "cached_tokens"),
    field(usage, "input_tokens_details", "cached_tokens"));
  const model = field(payload, "model");
  if (typeof model === "string") meter.model = model.slice(0, 80);
}

/** Names what the request turned out to be, for example a follow-up that changed a presentation. */
export function setUsageFeature(feature: string) {
  const meter = current.getStore();
  if (meter) meter.feature = feature;
}

const refusals: Record<string, Omit<UsageRefusal, "retryAfter">> = {
  rate: { status: 429, code: "rate_limited", message: "You've sent many AI requests in a short time. Try again in a few minutes." },
  points: { status: 403, code: "ai_points_used", message: "You've used all AI points for this month. New points are added on the 1st. You can see your points in Settings." },
  paused: { status: 403, code: "ai_paused", message: "AI is paused for this account. Contact AIASK support." },
  budget: { status: 503, code: "ai_budget_reached", message: "AIASK has reached its AI limit for this month. Try again later." },
};

/**
 * Asks the database whether this request may use AI. Without a usage key, or when the
 * usage tables cannot be reached, the route's own short-term limit still applies.
 */
export async function refuseUsage(client: Client, feature: string, fallback: () => { allowed: boolean; retryAfter: number }): Promise<UsageRefusal | null> {
  const key = usageKey();
  if (key) {
    const { data, error } = await client.rpc("ai_begin_request", { p_key: key, p_feature: feature });
    if (!error && data?.allowed === true && typeof data.id === "string") {
      const meter = current.getStore();
      if (meter) Object.assign(meter, { id: data.id, client, feature });
      return null;
    }
    const refusal = !error && data?.allowed === false ? refusals[data.reason] : undefined;
    if (refusal) return { ...refusal, ...(typeof data.retryAfter === "number" ? { retryAfter: data.retryAfter } : {}) };
    console.error("ai.usage.check_failed", { code: error?.code ?? "unexpected_answer" });
  }
  const limit = fallback();
  return limit.allowed ? null : { ...refusals.rate, retryAfter: limit.retryAfter };
}

async function finish(meter: Meter, failed: boolean) {
  if (!meter.id || !meter.client) return;
  try {
    const { error } = await meter.client.rpc("ai_finish_request", { p_key: usageKey(), p_id: meter.id, p_feature: meter.feature, p_failed: failed,
      p_model: meter.model, p_calls: meter.calls, p_input: meter.input, p_cached: meter.cached, p_output: meter.output });
    if (error) console.error("ai.usage.save_failed", { code: error.code ?? null });
  } catch {
    console.error("ai.usage.save_failed", { code: "connection" });
  }
}

/** Wraps a route so that everything its model calls use is recorded once, also when it fails. */
export function metered<R extends Request>(handle: (request: R) => Promise<Response>) {
  return (request: R) => {
    const meter: Meter = { feature: "chat", model: null, calls: 0, input: 0, cached: 0, output: 0 };
    return current.run(meter, async () => {
      let failed = true;
      try {
        const response = await handle(request);
        failed = response.status >= 400;
        return response;
      } finally {
        await finish(meter, failed);
      }
    });
  };
}

/** Whether the server and the database share the same usage key, so that limits are really applied. */
export async function usageLimitsActive(client: Client) {
  const key = usageKey();
  if (!key) return false;
  const { error } = await client.rpc("ai_check_usage_key", { p_key: key });
  return !error;
}
