import type { CalendarEventRecord } from "./contracts";
import type { AIASKContext } from "../ai/contracts";

type Event = Pick<CalendarEventRecord, "id" | "title" | "scheduledDate" | "scheduledTime"> & {
  origin?: string; timezoneName?: string | null; scheduleResolutionStatus?: string;
};

export function localParts(value: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return {
    date: part("year") + "-" + part("month") + "-" + part("day"),
    time: part("hour") + ":" + part("minute"),
  };
}

// Use UTC only for civil-date arithmetic. A local day can be 23 or 25 hours.
export function calendarRange(message: string, today: string) {
  const date = new Date(today + "T00:00:00Z");
  const key = (d: Date) => d.toISOString().slice(0, 10);
  const day = (offset: number) => key(new Date(date.getTime() + offset * 86400000));
  const month = (offset: number) => key(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1)));
  const text = message.toLowerCase();
  const remaining = /剩|还有|還有|余下|接下来|remain\b|remaining|rest of|upcoming|left|noch/.test(text);
  if (/下个?月|下個月|next month|le mois prochain|próximo mes|nächste[nm]? monat/.test(text)) return { start: month(1), end: month(2) };
  if (/本月|这月|這月|这[个個]月|這個月|this month|ce mois|este mes|diese[nm]? monat/.test(text))
    return { start: remaining ? today : month(0), end: month(1), remaining };
  const monday = -((date.getUTCDay() + 6) % 7);
  if (/下[周週]|下[个個]?星期|next week|semaine prochaine|próxima semana|nächste[rn]? woche/.test(text))
    return { start: day(monday + 7), end: day(monday + 14) };
  if (/[本这這][周週]|这星期|this week|cette semaine|esta semana|diese[rn]? woche/.test(text))
    return { start: remaining ? today : day(monday), end: day(monday + 7), remaining };
  if (/昨天|yesterday|gestern/.test(text)) return { start: day(-1), end: today };
  if (/上周|last week|letzte woche/.test(text)) return { start: day(monday - 7), end: day(monday) };
  if (/上个?月|last month|letzten monat/.test(text)) return { start: month(-1), end: month(0) };
  if (/明天|明日|\btomorrow\b|\bmorgen\b/.test(text)) return { start: day(1), end: day(2) };
  if (/今天|今日|\btoday\b|\bheute\b/.test(text)) return { start: today, end: day(1), remaining };
  const namedMonth = text.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/);
  if (namedMonth) {
    const index = "january february march april may june july august september october november december".split(" ").indexOf(namedMonth[1]);
    return { start: key(new Date(Date.UTC(+namedMonth[2], index, 1))), end: key(new Date(Date.UTC(+namedMonth[2], index + 1, 1))) };
  }
  const civil = text.match(/(?:^|[^年\d])(\d{1,2})月(\d{1,2})[日号]/);
  if (civil) return calendarRange(today.slice(0, 4) + "-" + civil[1] + "-" + civil[2], today);
  const explicit = text.match(/(\d{4})[-年](\d{1,2})(?:[-月](\d{1,2}))?/);
  if (explicit) {
    const [, year, m, d] = explicit.map(Number);
    const start = key(new Date(Date.UTC(year, m - 1, d || 1)));
    if (Number(start.slice(5, 7)) !== m || (d && Number(start.slice(8)) !== d)) return null;
    return { start, end: key(new Date(Date.UTC(year, d ? m - 1 : m, d ? d + 1 : 1))) };
  }
  if (/即将|接下来|未来|近期|upcoming|coming up|next events?|anstehend|kommende termine|próximos eventos|prochains événements/.test(text))
    return { start: today, end: null, remaining: true };
  return null;
}

// Keep direct inventories deterministic. Leave analysis and named-event questions to the planner.
function inventoryLanguage(message: string) {
  const text = message.toLowerCase().replace(/[?？!！。.,，\s]+$/g, "").trim();
  if (/^(?:请)?(?:帮我)?(?:看看|查一下|查询)?(?:我)?(?:\d{4}年)?\d{1,2}月\d{1,2}[日号](?:我)?有(?:什么|哪些)(?:安排|日程|行程|活动)$/.test(text)) return "zh";
  if (/^(请看看|请问|请列出|列出|看看|帮我看看|告诉我)?(我|我的)?(今天|明天|本周|这周|下周|本月|这个月|下个月|下月|接下来|近期|即将到来)(我|我的)?(还|剩余|剩下)?(有|有没有)?(哪些|什么)?的?(日程|行程|安排|活动|会议安排)?(吗|呢)?$/.test(text)) return "zh";
  if (/^(was steht|welche termine habe ich|habe ich termine|meine termine) (noch )?(heute|morgen|diese woche|nächste woche|diesen monat|nächsten monat)( in meinem kalender)?$/.test(text)) return "de";
  const words = text.replace(/^(what('s| is| are)|show( me)?|list|do i have|are there) /, "").split(/\s+/);
  const inventory = new Set("what on in my the of rest any remain remaining event events calendar appointment appointments schedule plans today tomorrow this next week month upcoming coming up left for i have do".split(" "));
  if (words.every(word => inventory.has(word))) return "en";
  return null;
}

export function queryCalendar(message: string, events: readonly Event[], zone: string, now: Date) {
  const local = localParts(now.toISOString(), zone);
  const range = calendarRange(message, local.date);
  if (!range) throw new Error("Unrecognized calendar range");
  const seen = new Set<string>();
  const matches = events.filter(event => {
    if (event.origin === "task-deadline" || seen.has(event.id)) return false;
    seen.add(event.id);
    const date = event.scheduledDate;
    if (!date) throw new Error("Missing calendar date");
    return date >= range.start && (!range.end || date < range.end) &&
      !(range.remaining && date === local.date && event.scheduledTime && event.scheduledTime < local.time);
  }).sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) ||
    (a.scheduledTime ?? "").localeCompare(b.scheduledTime ?? "") || a.id.localeCompare(b.id));
  const records = matches.slice(0, 100).map(e => ({
    title: e.title, date: e.scheduledDate, time: e.scheduledTime,
    zone: e.timezoneName ?? zone, needsReview: e.scheduleResolutionStatus === "needs_review",
  }));
  const context: AIASKContext = {
    currentDate: local.date,
    goal: JSON.stringify({ source: "Calendar events only", timeZone: zone, start: range.start,
      endExclusive: range.end, count: matches.length, omitted: matches.length - records.length }),
    relevantCalendarItems: records.map(record => JSON.stringify(record)),
  };
  const language = inventoryLanguage(message);
  if (!language) return { context, answer: null, shown: records.length };
  const zh = language === "zh";
  const de = language === "de";
  const lines: string[] = [];
  let length = 0;
  for (const record of records) {
    const review = record.needsReview ? (zh ? "（时间待确认）" : de ? " (Zeit prüfen)" : " (time needs review)") : "";
    const time = record.time ? " " + record.time + (record.zone !== zone ? " " + record.zone : "") : "";
    const line = record.date + time + " — " + record.title + review;
    length += line.length + 1;
    if (length > 18000) break;
    lines.push(line);
  }
  const shown = lines.length;
  if (lines.length < matches.length) lines.push(zh ? `仅显示前 ${lines.length} 项，共 ${matches.length} 项。` :
    de ? `Die ersten ${lines.length} von ${matches.length} Terminen.` : `Showing the first ${lines.length} of ${matches.length} events.`);
  return { context, shown, answer: lines.join("\n") || (zh ? "这个时间范围内没有日历日程。" : de ? "Keine Termine in diesem Zeitraum." : "No calendar events in this period.") };
}

export function localCalendarRecords(events: CalendarEventRecord[], zone: string) {
  return events.map(event => {
    if (event.sourceLocalDate || !event.startsAt) return event;
    const local = localParts(event.startsAt, event.timezoneName || zone);
    return { ...event, scheduledDate: local.date, scheduledTime: local.time };
  });
}

export function cloudCalendarQuery(message: string, events: CalendarEventRecord[], zone: string, now: Date) {
  return queryCalendar(message, localCalendarRecords(events, zone), zone, now);
}
