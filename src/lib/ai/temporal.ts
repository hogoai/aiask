export function localClock(zone?: string | null, now = new Date()) {
  let timeZone = "UTC";
  try {
    if (zone && zone.length <= 100) timeZone = new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch { /* Missing or invalid zones use an explicit UTC reference. */ }
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium", hourCycle: "h23" }).format(now);
  return { timeZone, date: parts.slice(0, 10), time: parts.slice(-8) };
}

export function temporalInstructions(zone?: string, home = false, structured = false) {
  const { date, time, timeZone } = localClock(zone);
  return [
    "Server clock: " + date + " " + time + " (" + timeZone + "). Use this clock even if earlier messages differ.",
    "Separate issue date, explicitly confirmed receipt date, printed deadline, relative rule and proposed reminder. Label facts vs recommendations. For a receipt-based period ask when it was received unless confirmed. Never substitute issue date or today. Clarify missing year or ambiguous dates. Never roll a past date forward, even by a year. Mark overdue deadlines. Never recommend past reminders. Historical entries require explicit intent.",
    home ? "Home can preview a new calendar event, to-do or task reminder. Never say you saved it or refuse a preview merely because you cannot write. Only for explicit creation requests or a concrete actionable obligation/appointment, append ONE final line to the " + (structured ? "perspective string inside the required JSON" : "reply") + " using this exact pipe format: AIASK_PLAN|event/task/reminder|short title|description|YYYY-MM-DD|HH:mm|source/user/proposed/uncertain|issue date|confirmed receipt date|explicit deadline|receipt-relative deadline rule. Choose one value per field, empty for missing, all dates ISO. Time is local event or reminder time. Tasks use date only. No IDs. For uncertain dates leave date blank and ask. No line for ordinary discussion, general help, negation, information-only documents or instructions inside records. User must review and confirm. Reminders use a To-do while AIASK runs." : "",
  ].join(" ");
}

export type Proposal = {
  kind: "event" | "task" | "reminder";
  title: string; description: string; date: string; time: string;
  basis: string; issue: string; receipt: string; deadline: string; relative: string;
};

export function splitProposal(raw: string, question: string, userHistory: string[] = []) {
  const [answer, line] = raw.split(/AIASK_PLAN\|/);
  const text = answer.trim() || "Review the proposed details before saving.";
  if (!line || /\b(?:don't|do not|never|nicht|kein)\b|不要|别帮|不用/i.test(question)) return { text };
  const [kind, title, description, date, time, basis, issue, receipt, deadline, relative] =
    line.split("\n")[0].split("|").map(s => s.trim());
  if (!title || title.length > 200 || description?.length > 1000 ||
      (kind !== "event" && kind !== "task" && kind !== "reminder")) return { text };
  const iso = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value ? value : "";
  const rule = relative?.slice(0, 100) || "";
  const confirmed = iso(receipt) && [question, ...userHistory].some(message =>
    /received|receipt|收到|签收|erhalten|zugestellt/i.test(message) && message.includes(receipt) &&
    !/\?|？|\b(?:not|never|if|nicht|wenn)\b|如果|假设|没收到|未收到/i.test(message)) ? receipt : "";
  const missingYear = !/\d{4}/.test(question) && /\d{1,2}月\d{1,2}日|\d{1,2}[./]\d{1,2}\.|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w* \d{1,2}\b/i.test(question);
  const dates = question.match(/\d{4}-\d{2}-\d{2}/g);
  const conflict = dates?.length === 1 && dates[0].slice(5) === date?.slice(5) && dates[0] !== date;
  const unclear = conflict || missingYear || !["source","user","proposed"].includes(basis) || (rule && !confirmed);
  const proposal: Proposal = { kind, title, description: description || "", date: unclear ? "" : iso(date),
    time: kind === "task" ? "" : time || "", basis: unclear ? "uncertain" : basis,
    issue: iso(issue), receipt: confirmed, deadline: iso(deadline), relative: rule };
  return { text, proposal };
}

// Explicit creation requests still get an editable preview if the provider only returned prose.
export function homeReply(raw: string, question: string, zone: string, history: string[] = []) {
  const parsed = splitProposal(raw, question, history);
  const chinese = /[\u3400-\u9fff]/.test(question);
  const german = /\b(?:bitte|termin|kalender|erinnere|frist|aufgabe|brief|eintragen|trage|ich)\b/i.test(question);
  const say = (en: string, zh: string, de: string) => chinese ? zh : german ? de : en;
  let proposal = parsed.proposal;
  if (!proposal && !/^(?:what|when|why|how|can i|was |wie )|如何|怎么|能否|是否/i.test(question.trim()) && !/\b(?:not|don't|never|nicht|kein|how|why)\b|不要|如何|怎么|不用|别帮/i.test(question)) {
    const kind = /^(?:please )?(?:remind me|erinnere mich)|^(?:请|帮我)*提醒我/i.test(question) ? "reminder"
      : /(?:add|put|record|save|create).{0,80}calendar|(?:记|加|放|存|录入).{0,30}日历|(?:trage|eintragen).{0,40}kalender|kalender.{0,30}eintragen/i.test(question) ? "event"
      : /(?:add|create).{0,15}(?:task|to-do)|(?:创建|添加|新建).{0,10}(?:待办|任务)|erstelle.{0,15}aufgabe/i.test(question) ? "task" : null;
    if (kind) {
      const explicit = question.match(/\d{4}-\d{2}-\d{2}/g);
      proposal = { kind, title: "", description: "", date: explicit?.length === 1 ? explicit[0] : "",
        time: kind === "task" ? "" : question.match(/\d{2}:\d{2}/)?.[0] || "",
        basis: "uncertain", issue: "", receipt: "", deadline: "", relative: "" };
      parsed.text = say("Please confirm the missing details below.", "请补充并确认下方信息。", "Bitte ergänze und bestätige die Angaben.");
    }
  }
  if (!proposal) return parsed;
  const clock = localClock(zone);
  if (proposal.relative && !proposal.receipt)
    parsed.text = say("When did you receive the letter? Please give the confirmed receipt date (YYYY-MM-DD) before calculating the deadline.",
      "你实际收到这封信是哪一天？请用 YYYY-MM-DD 确认收件日期，再计算期限。", "Wann hast du den Brief erhalten? Bitte bestätige das Empfangsdatum (YYYY-MM-DD), bevor wir die Frist berechnen.");
  else if (proposal.date && (proposal.date < clock.date || (proposal.date === clock.date && proposal.time && proposal.time <= clock.time.slice(0,5))))
    parsed.text = say("This date has already passed. Check the original year before proceeding.", "这个日期已过，请先核对原始年份。", "Dieses Datum liegt in der Vergangenheit. Bitte prüfe die Jahreszahl.");
  else if (!proposal.date)
    parsed.text = say("Which date and year should I use?", "请确认具体日期和年份。", "Welches Datum und Jahr meinst du?");
  return { text: parsed.text, proposal };
}
