export type Totals = { requests: number; failed: number; points: number; cost: number };
export type Overview = {
  users: number; newUsers: number; activeUsers: number; today: Totals; month: Totals;
  features: { feature: string; requests: number; points: number; cost: number }[];
  plans: { id: string; name: string; points: number; requests: number }[];
  settings: { enabled: boolean; budget: number; point: number; input: number; cached: number; output: number };
  admins: string[];
};
export type AdminUser = { id: string; email: string | null; createdAt: string; lastSignInAt: string | null; plan: string; extra: number;
  paused: boolean; admin: boolean; requests: number; points: number; cost: number };
type Values = Record<string, string | number | boolean>;
export type AuditEntry = { id: number; action: string; details: { before?: Values; after?: Values }; createdAt: string; admin: string | null; target: string | null };

export const FEATURE_NAMES: Record<string, string> = {
  chat: "Chat", email: "Email", slides: "PowerPoint", document: "Word and PDF", analysis: "Charts", spreadsheet: "Excel", file: "Files and photos",
  planner: "Planner", notes: "Notes", daily_question: "Daily question", weekly_review: "Weekly review", work_memory: "Work Memory",
};

// The database stores millionths of a US dollar.
export const toMicros = (dollars: string) => Math.round(Number(dollars) * 1_000_000);
export function money(micros: number) {
  if (micros > 0 && micros < 10_000) return "less than $0.01";
  return "$" + (micros / 1_000_000).toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const labels: Record<string, string> = { plan: "plan", extra: "extra points", paused: "AI paused", points: "points per month", requests: "requests per 15 minutes",
  budget: "monthly budget", point: "point value", input: "input price", cached: "cached input price", output: "output price" };
const dollars = new Set(["budget", "point", "input", "cached", "output"]);
function show(key: string, value: Values[string] | undefined) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return dollars.has(key) && typeof value === "number" ? "$" + value / 1_000_000 : String(value ?? "–");
}

/** One readable line per change, listing only what is different. */
export function auditText({ action, details, target }: AuditEntry) {
  const { before = {}, after = {} } = details;
  const subject = action === "account_changed" ? target ?? "Deleted account" : action === "plan_changed" ? `Plan ${after.plan}` : "AI settings";
  const changes = Object.keys(after).filter(key => after[key] !== before[key]).map(key => `${labels[key] ?? key} ${show(key, before[key])} → ${show(key, after[key])}`);
  return `${subject}: ${changes.join(", ") || "saved without changes"}`;
}
