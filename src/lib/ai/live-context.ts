import "server-only";
import { calendarRange, cloudCalendarQuery, localParts } from "../calendar/query";
import { listPersonalCalendarEvents } from "../calendar/server-service";
import { listPersonalTasks } from "../tasks/server-service";
import { getAuthorizedWorkspaceIdeas } from "../workspace/authorized-ideas";
import { getCurrentPersonalWorkspace } from "../workspace/server";
import { activeWorkflowRecords } from "./workspace-context";
import { buildAIWorkspaceContext, AI_CONTEXT_SOURCES, type AIContextSource, type AIContextSourceData } from "./context-engine";
import { requestsChange, taskIntent } from "./capabilities";
import type { PartnerRole } from "./contracts";

// A topic alone (e.g. "explain a lunar calendar") is not a request for records.
export function liveIntent(message: string): AIContextSource[] {
  const q = message.trim().toLowerCase();
  if (requestsChange(q) || /^(?:translate|rewrite|write|define|what is (?:a|the)|how (?:to|do i use)|explain (?:a|the)|翻译|改写|什么是|如何使用|übersetze|was ist ein)|(?:remind me|提醒我|erinnere mich)/.test(q)) return [];
  if (/^(?:what is|what are|what does|how does|explain|define|was ist|was sind|什么是|解释)/.test(q) &&
      !/\b(?:my|mine|meine?)\b|我/.test(q)) return [];
  if (/^(?:give me|suggest|brainstorm|generate|share|tell me|帮我想|给我).*(?:ideas|想法|点子)|(?:history of|public events|historical events|world events|calendar year|calendar system|历史事件|起源|公历|农历)/.test(q)) return [];
  const briefing = /daily briefing|today.s priorities|my workspace|每日简报|我的工作区|tagesübersicht/.test(q);
  const progress = /check[- ]in|my progress|progress review|progress pattern|my follow-through|my next step|进度回顾|我的进度|fortschritt/.test(q);
  const planning = /plan (?:my |our )?(?:today|tomorrow|this week|next week|week|day)|weekly planning|(?:规划|计划).{0,6}(?:今天|明天|本周|下周)|(?:本周|下周|今日)计划|plane meine woche/.test(q);
  const proactive = briefing || /follow[- ]ups?\b|proactive insights|跟进|待跟进|主动洞察|nachfass/.test(q);
  const personal = /which note should i|\b(?:my|me|i have|mine|mein\w*|ich|show|list|review|open|incomplete|remaining|remain|upcoming|pending|offene\w*)\b|我|哪些|看看|查看|还有|列出|未完成|有什么|查一下/.test(q);
  const dated = /today|tomorrow|this (?:week|month)|next (?:week|month)|heute|morgen|monat|woche|今天|明天|[这本下]个?[周月]|\d+月\d+日|\d{4}-\d{2}/.test(q);
  if (!(briefing || progress || planning || proactive || personal || dated)) return [];
  const files = /\b(?:documents?|letters?|files?|photos?|images?|briefe?|dokumente?)\b|文件|文档|照片|信件/.test(q);
  const calendar = briefing || planning || /\b(?:calendar|appointments?|events?|schedule|meetings?|termine?|kalender)\b|日历|日程|行程|安排|会议/.test(q);
  const tasks = briefing || planning || progress || proactive || taskIntent.test(q) || /my reminders|我的提醒|meine erinnerungen/.test(q);
  const notes = progress || briefing || /\b(?:notes?|ideas?|notizen)\b|笔记|想法/.test(q);
  const selected: AIContextSource[] = [];
  if (calendar) selected.push("calendar");
  if (files) selected.push("document");
  if (tasks) selected.push("tasks");
  if (notes) selected.push("notes");
  if (proactive) selected.push("proactive");
  return selected;
}

export function accessNeeded(q: string) {
  return /[\u3400-\u9fff]/.test(q) ? "尚未读取工作区数据。请在 Settings → AI Data Access 中允许访问。"
    : /termin|kalender|aufgaben|notizen|meine/i.test(q) ? "Keine Daten abgerufen. Aktiviere AI Data Access unter Settings."
    : "No workspace records were accessed. Enable AI Data Access in Settings to use your records.";
}

export async function liveContext(userId: string, role: PartnerRole, question: string,
  priority: AIContextSource[], zone: string, now: Date) {
  const sources = Object.fromEntries(AI_CONTEXT_SOURCES.map(key =>
    [key, { status: "not_requested", records: [] }])) as unknown as Record<AIContextSource, AIContextSourceData>;
  const wants = (key: AIContextSource) => priority.includes(key);
  const today = localParts(now.toISOString(), zone).date;
  const requested = calendarRange(question, today);
  if (!requested && wants("calendar") && /\d{1,2}月\d{1,2}[日号]|\d{4}-\d{1,2}|yesterday|last (week|month)|昨天|上周|上个月|gestern/i.test(question)) {
    throw Object.assign(Error(), { code: "unsupported_range" });
  }
  const range = requested ?? (wants("calendar") ? calendarRange("upcoming", today) : null);
  const single = priority.length === 1;
  let answer: string | null = null;
  let shown = 0;
  let total = 0;
  let proactiveEnabled: boolean | undefined;
  const zh = /[\u3400-\u9fff]/.test(question);
  const de = /aufgaben|notizen/i.test(question);
  function put(source: AIContextSource, lines: string[], limited = false) {
    sources[source] = { status: limited ? "incomplete" : lines.length ? "ready" : "empty",
      records: lines.map(text => ({ source, text, evidence: "user_record" })) };
  }
  function inventory(lines: string[]) {
    total = lines.length;
    const visible = lines.slice(0, 60).map(line => line.slice(0, 240));
    shown = visible.length;
    if (shown < total) visible.push(zh ? "仅显示部分记录。" : de ? "Nur eine Auswahl." : "Showing a limited selection.");
    return visible.join("\n") || (zh ? "没有符合条件的记录。" : de ? "Keine passenden Einträge." : "No matching records.");
  }
  if (wants("calendar")) {
    const result = cloudCalendarQuery(requested ? question : "upcoming events", await listPersonalCalendarEvents(userId), zone, now);
    const counts = JSON.parse(result.context.goal!);
    total = counts.count;
    shown = result.shown;
    put("calendar", result.context.relevantCalendarItems!, counts.omitted > 0);
    if (single && requested) answer = result.answer;
  }
  let linkedFiles: Set<string> | undefined;
  if (wants("document") || wants("proactive")) {
    const ctx = await getCurrentPersonalWorkspace();
    if (ctx.userId !== userId) throw Object.assign(Error(), { code: "account_changed" });
    if (wants("document")) {
      const { data, error } = await ctx.supabase.from("documents").select("id,title,classification,created_at")
        .eq("user_id", userId).order("created_at", { ascending: false }).limit(41);
      if (error || !data) throw Error("files_unavailable");
      const named = data.filter(row => row.title && question.toLowerCase().includes(row.title.toLowerCase()));
      const files = named.length ? named : data.slice(0, 40);
      linkedFiles = new Set(files.map(row => row.id));
      put("document", files.map(row => "File metadata only: " + row.title + " " + (row.classification ?? "")), data.length > 40);
    }
    if (wants("proactive")) {
      const { data, error } = await ctx.supabase.from("proactive_workspace_state").select("state")
        .eq("workspace_id", ctx.workspace.id).maybeSingle();
      if (error) throw Error("proactive_unavailable");
      const active = data && activeWorkflowRecords(data.state, userId);
      proactiveEnabled = active?.proactiveEnabled;
      const records = (active?.records ?? []).filter(record => record.evidence !== "user_record");
      sources.proactive = { records, status: active?.incomplete ? "incomplete" : records.length ? "ready" : "empty" };
    }
  }
  if (wants("tasks")) {
    const tasks = await listPersonalTasks(userId);
    const reminders = /reminders|我的提醒|erinnerungen/i.test(question);
    const progress = /progress|进度|fortschritt|check.in/i.test(question);
    const matches = tasks.filter(t => (progress || t.status === "open") &&
      (!linkedFiles || (t.sourceDocumentId && linkedFiles.has(t.sourceDocumentId))) && (!reminders || t.remindAt));
    const lines = matches.map(t => [t.title, t.dueDate, progress && t.status, !single && t.priority,
      reminders && t.remindAt && JSON.stringify(localParts(t.remindAt, zone))].filter(Boolean).join(" · "));
    put("tasks", lines, tasks.length >= 1000);
    if (single && !range && /^(?:what tasks are incomplete|(?:show|list)(?: me)?(?: my)? (?:open|incomplete) tasks|我还有哪些待办事项|哪些任务未完成|welche aufgaben sind (?:noch )?offen)[?？.。 ]*$/i.test(question) && tasks.length < 1000)
      answer = inventory(lines);
  }
  if (wants("notes")) {
    const result = await getAuthorizedWorkspaceIdeas();
    if (result.userId !== userId || !result.complete) throw Error("notes_unavailable");
    const lines = result.notes.flatMap(note => {
      const date = localParts(note.createdAt, zone).date;
      if (single && range && (date < range.start || (range.end && date >= range.end))) return [];
      return [date + " · " + note.text + (single ? "" : " · " + note.status +
        (note.progressUpdatedAt ? " · Progress updated " + note.progressUpdatedAt : ""))];
    });
    put("notes", lines);
    if (single && /^(?:what notes did i create this week|这周我创建了哪些笔记|welche notizen habe ich diese woche erstellt)[?？.。 ]*$/i.test(question))
      answer = inventory(lines);
  }
  const options = { tasks: wants("tasks"), calendar: wants("calendar"), notes: wants("notes"), proactive: wants("proactive") };
  const { snapshot, receipt } = buildAIWorkspaceContext({ role, priority, options, userRequest: question, sources });
  receipt.processing = answer ? "local" : "provider";
  if (range && (wants("calendar") || (single && wants("notes")))) {
    const end = range.end && new Date(Date.parse(range.end) - 86400000).toISOString().slice(0, 10);
    receipt.range = end === range.start ? range.start : range.start + " → " + (end ?? "…");
  }
  if (answer) {
    receipt.totalIncluded = shown;
    receipt.sources[priority[0]] = { included: shown, omitted: total - shown, status: total > shown ? "incomplete" : shown ? "ready" : "empty" };
  }
  if (!requested && wants("calendar")) snapshot.limitations.push("Upcoming events only. Ask for a specific date for historical records.");
  return { answer, receipt, snapshot, proactiveEnabled };
}
