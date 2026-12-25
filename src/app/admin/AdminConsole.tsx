"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createClient } from "../../lib/supabase/client";
import { auditText, FEATURE_NAMES, money, toMicros, type AdminUser, type AuditEntry, type Overview, type Totals } from "./admin-data";

const tabs = { overview: "Overview", users: "Users", limits: "AI limits", activity: "Activity" };
const number = (value: number) => value.toLocaleString("en");
const day = (value: string | null) => value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "never";

/** Runs one admin function. The database refuses it for anyone who is not a verified administrator. */
async function call<T>(name: string, values?: Record<string, unknown>) {
  const { data, error } = await createClient().rpc(name, values);
  if (error) throw new Error(error.code === "42501" ? "Your confirmation has expired. Reload the page and enter a new code." : "This did not work. Check the values and try again.");
  return data as T;
}
const reason = (error: unknown) => error instanceof Error ? error.message : "This did not work. Try again.";

export default function AdminConsole({ limitsActive }: { limitsActive: boolean }) {
  const [tab, setTab] = useState<keyof typeof tabs>("overview");
  const [overview, setOverview] = useState<Overview>();
  const [problem, setProblem] = useState("");
  const load = useCallback(() => call<Overview>("admin_overview").then(data => { setOverview(data); setProblem(""); }, error => setProblem(reason(error))), []);
  useEffect(() => { void load(); }, [load]);

  return <>
    {!limitsActive && <p role="alert" className="admin-problem">AI limits are off: the usage key is missing or does not match the database. Usage is not recorded.</p>}
    <nav className="admin-tabs" aria-label="Administration">
      {Object.entries(tabs).map(([id, label]) => <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id as keyof typeof tabs)}>{label}</button>)}
    </nav>
    {problem && <p role="alert" className="admin-problem">{problem}</p>}
    {!overview && !problem && <p role="status">Loading…</p>}
    {overview && <>
      {tab === "overview" && <OverviewPanel data={overview}/>}
      {tab === "users" && <UsersPanel plans={overview.plans}/>}
      {tab === "limits" && <LimitsPanel data={overview} saved={load}/>}
      {tab === "activity" && <ActivityPanel/>}
    </>}
  </>;
}

function OverviewPanel({ data }: { data: Overview }) {
  const { month, today, settings } = data;
  const rows: [string, (totals: Totals) => string][] = [
    ["AI requests", totals => number(totals.requests)], ["Failed", totals => number(totals.failed)],
    ["Points used", totals => number(totals.points)], ["Estimated cost", totals => money(totals.cost)],
  ];
  return <section className="admin-panel" aria-label="Overview">
    <dl className="admin-figures">
      <div><dt>Users</dt><dd>{number(data.users)}</dd></div>
      <div><dt>New this month</dt><dd>{number(data.newUsers)}</dd></div>
      <div><dt>Used AI this month</dt><dd>{number(data.activeUsers)}</dd></div>
    </dl>
    <h2>AI budget this month</h2>
    <p><strong>{money(month.cost)}</strong> of {money(settings.budget)}</p>
    <meter min={0} max={settings.budget || 1} value={month.cost} aria-label="AI budget used"/>
    <h2>AI use</h2>
    <table><thead><tr><th scope="col"/><th scope="col">Today</th><th scope="col">This month</th></tr></thead>
      <tbody>{rows.map(([label, show]) => <tr key={label}><th scope="row">{label}</th><td>{show(today)}</td><td>{show(month)}</td></tr>)}</tbody></table>
    <h2>By feature this month</h2>
    {data.features.length ? <table><thead><tr><th scope="col">Feature</th><th scope="col">Requests</th><th scope="col">Points</th><th scope="col">Cost</th></tr></thead>
      <tbody>{data.features.map(item => <tr key={item.feature}><th scope="row">{FEATURE_NAMES[item.feature] ?? item.feature}</th>
        <td>{number(item.requests)}</td><td>{number(item.points)}</td><td>{money(item.cost)}</td></tr>)}</tbody></table> : <p>No AI use recorded yet.</p>}
    <p className="admin-note">Costs are estimates from the prices under AI limits. Days and months follow UTC. Administrators: {data.admins.join(", ")}.</p>
  </section>;
}

function UsersPanel({ plans }: { plans: Overview["plans"] }) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ search: "", offset: 0 });
  const [result, setResult] = useState<{ total: number; users: AdminUser[] }>();
  const [editing, setEditing] = useState<string>();
  const [problem, setProblem] = useState("");
  const load = useCallback(() => call<{ total: number; users: AdminUser[] }>("admin_list_users", { p_search: query.search, p_offset: query.offset })
    .then(data => { setResult(data); setProblem(""); }, error => setProblem(reason(error))), [query]);
  useEffect(() => { void load(); }, [load]);
  const plan = (id: string) => plans.find(item => item.id === id);

  return <section className="admin-panel" aria-label="Users">
    <form className="admin-search" onSubmit={event => { event.preventDefault(); setQuery({ search: search.trim(), offset: 0 }); }}>
      <label>Search by email<input type="search" value={search} onChange={event => setSearch(event.target.value)}/></label><button>Search</button>
    </form>
    {problem && <p role="alert" className="admin-problem">{problem}</p>}
    {result && <p>{number(result.total)} {result.total === 1 ? "user" : "users"}</p>}
    <ul className="admin-users">{result?.users.map(user => <li key={user.id}>
      <div><strong>{user.email ?? "No email"}</strong>{user.admin && <span className="admin-tag">Admin</span>}{user.paused && <span className="admin-tag admin-tag-paused">AI paused</span>}
        <small>{plan(user.plan)?.name ?? user.plan} · {number(user.points)}{user.admin ? " points used, no limit" : ` of ${number((plan(user.plan)?.points ?? 0) + user.extra)} points used`} · {money(user.cost)} · {number(user.requests)} requests this month</small>
        <small>Joined {day(user.createdAt)} · Last sign-in {day(user.lastSignInAt)}</small></div>
      {editing === user.id ? <UserForm user={user} plans={plans} close={changed => { setEditing(undefined); if (changed) void load(); }}/>
        : <button onClick={() => setEditing(user.id)} aria-label={`Change ${user.email ?? "user"}`}>Change</button>}
    </li>)}</ul>
    {result && result.total > 25 && <p className="admin-pages">
      <button disabled={!query.offset} onClick={() => setQuery({ ...query, offset: query.offset - 25 })}>Newer</button>
      <button disabled={query.offset + 25 >= result.total} onClick={() => setQuery({ ...query, offset: query.offset + 25 })}>Older</button></p>}
    <p className="admin-note">Only account and usage figures are shown here. Conversations, notes and files stay private.</p>
  </section>;
}

function UserForm({ user, plans, close }: { user: AdminUser; plans: Overview["plans"]; close: (changed: boolean) => void }) {
  const [plan, setPlan] = useState(user.plan);
  const [extra, setExtra] = useState(String(user.extra));
  const [paused, setPaused] = useState(user.paused);
  return <SaveForm cancel={() => close(false)} save={async () => {
    await call("admin_update_account", { p_user: user.id, p_plan: plan, p_extra: Number(extra), p_paused: paused });
    close(true);
  }}>
    <label>Plan<select value={plan} onChange={event => setPlan(event.target.value)}>{plans.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Extra points every month<input type="number" min={0} max={10000000} step={1} required value={extra} onChange={event => setExtra(event.target.value)}/></label>
    <label className="admin-check"><input type="checkbox" checked={paused} onChange={event => setPaused(event.target.checked)}/>Pause AI for this account</label>
  </SaveForm>;
}

function LimitsPanel({ data, saved }: { data: Overview; saved: () => Promise<void> }) {
  const [plans, setPlans] = useState(data.plans.map(plan => ({ ...plan, points: String(plan.points), requests: String(plan.requests) })));
  const dollars = (micros: number) => String(micros / 1_000_000);
  const [values, setValues] = useState({ budget: dollars(data.settings.budget), point: dollars(data.settings.point), input: dollars(data.settings.input),
    cached: dollars(data.settings.cached), output: dollars(data.settings.output) });
  const fields: [keyof typeof values, string, number][] = [["budget", "Monthly AI budget for all users", 0], ["point", "Value of one point", 0.000001],
    ["input", "Input price per million tokens", 0], ["cached", "Cached input price per million tokens", 0], ["output", "Output price per million tokens", 0]];
  return <section className="admin-panel" aria-label="AI limits">
    <h2>Plans</h2>
    {plans.map((plan, index) => <SaveForm key={plan.id} save={async () => {
      await call("admin_update_plan", { p_plan: plan.id, p_points: Number(plan.points), p_requests: Number(plan.requests) });
      await saved();
    }}>
      <h3>{plan.name}</h3>
      <label>Points per month<input type="number" min={0} max={10000000} step={1} required value={plan.points}
        onChange={event => setPlans(plans.map((item, at) => at === index ? { ...item, points: event.target.value } : item))}/></label>
      <label>AI requests per 15 minutes<input type="number" min={1} max={1000} step={1} required value={plan.requests}
        onChange={event => setPlans(plans.map((item, at) => at === index ? { ...item, requests: event.target.value } : item))}/></label>
    </SaveForm>)}
    <h2>Budget and prices (US dollars)</h2>
    <SaveForm save={async () => {
      await call("admin_update_settings", { p_budget: toMicros(values.budget), p_point: toMicros(values.point), p_input: toMicros(values.input),
        p_cached: toMicros(values.cached), p_output: toMicros(values.output) });
      await saved();
    }}>
      {fields.map(([id, label, min]) => <label key={id}>{label}<input type="number" min={min} step="any" required value={values[id]}
        onChange={event => setValues({ ...values, [id]: event.target.value })}/></label>)}
    </SaveForm>
    <p className="admin-note">When the budget is reached, AI stops for everyone until the 1st of the next month. The start values are DeepSeek&apos;s peak prices for its Flash model, so real costs are usually lower. New prices apply to new requests only.</p>
  </section>;
}

function ActivityPanel() {
  const [entries, setEntries] = useState<AuditEntry[]>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let active = true;
    call<AuditEntry[]>("admin_list_audit").then(data => { if (active) setEntries(data); }, error => { if (active) setProblem(reason(error)); });
    return () => { active = false; };
  }, []);
  return <section className="admin-panel" aria-label="Activity">
    {problem && <p role="alert" className="admin-problem">{problem}</p>}
    {entries?.length === 0 && <p>No changes yet.</p>}
    <ul className="admin-activity">{entries?.map(entry => <li key={entry.id}>
      <strong>{auditText(entry)}</strong><small>{new Date(entry.createdAt).toLocaleString("en-GB")} · {entry.admin ?? "deleted account"}</small></li>)}</ul>
    <p className="admin-note">The last 100 changes. Entries cannot be edited or deleted here.</p>
  </section>;
}

function SaveForm({ children, save, cancel }: { children: React.ReactNode; save: () => Promise<void>; cancel?: () => void }) {
  const [state, setState] = useState<"" | "busy" | "saved">("");
  const [problem, setProblem] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setState("busy");
    setProblem("");
    try { await save(); setState("saved"); }
    catch (error) { setProblem(reason(error)); setState(""); }
  }
  return <form className="admin-form" onSubmit={event => void submit(event)} onChange={() => setState("")}>
    {children}
    <div><button className="admin-primary" disabled={state === "busy"}>Save</button>{cancel && <button type="button" onClick={cancel}>Cancel</button>}
      {state === "saved" && <span role="status">Saved</span>}</div>
    {problem && <p role="alert" className="admin-problem">{problem}</p>}
  </form>;
}
