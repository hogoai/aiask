import type { AIASKContext } from "./contracts";
import type { AIContextSource } from "./context-engine";

export const reminderIntent = /remind|notif(?:y|ication)|alerts?\b|\bpush\b|提醒|通知|推送|erinner|benachricht/i;
export const taskIntent = /\b(tasks?|to-?dos?)\b|任务|待办|待辦|aufgaben/i;
export const eventIntent = /calendar|appointments?|events?|itinerary|schedule|日历|日程|行程|安排|会议|termin|kalender/i;

export function browserReminderPreferences(message: string) {
  if (!reminderIntent.test(message)) return {};
  return { notificationPermission: typeof Notification === "undefined" ? "unsupported" : Notification.permission };
}

export function requestsChange(message: string) {
  if (reminderIntent.test(message) || /^(how|what|why|when|should|could i|can i)\b|如何|怎么|是否|建议|不要|don't|do not/i.test(message.trim())) return false;
  return /^(?:(?:could|can|would) you |please |i want to |i need to ){0,3}(?:add|move|create|edit|delete|remove|cancel|update|reschedule|schedule|book|rename|change|set up)\b|^(?:请|帮我|麻烦|把|将){0,4}(?:添加|新建|创建|新增|删除|取消|修改|调整|更改|安排|预约|推迟)|(?:把|将).{1,100}(?:改到|改为|移到|删除|推迟)/i.test(message.trim());
}

type Flag = boolean | "unknown";
type Definition = {
  benefit?: [string, string, string];
  match: RegExp; source?: AIContextSource; description: string;
  aiSuggestions: boolean; confirmation: boolean; inApp: boolean;
};

// Confirmation describes writes. Access refers to evidence available in this request,
// never a substitute for the API's workspace, RLS or document authorization checks.
export const productOverview = /\b(?:how (?:do|can|should) i use (?:you|aiask)|what are your features|what can (?:you|aiask) do|welche funktionen hast du|how can (?:you|aiask) help|who are you|was kannst du|wie (?:nutze ich|kannst du mir helfen)|wer bist du)\b|aiask\s*(?:features|capabilities|能做什么|功能)|你是谁|你有哪些功能|你能为我做什么|(?:怎么|如何)(?:使用|用)(?:你|aiask)|你(?:能|可以)(?:帮助我|帮我)?做什么|你(?:能|可以)怎么帮我/i;

// Only drop prior context for a standalone introduction, never a compound request.
export function isStandaloneHelp(message: string) {
  const question = message.trim().replace(/[?？!！.。]+$/, "").replace(/^我应该/, "");
  const match = productOverview.exec(question);
  return !!match && /^(?: for me| für mich tun| tun| me)?$/i.test(question.replace(match[0], "")) && match.index === 0;
}

export const capabilities: Record<string, Definition> = {
  "Writing & Translation": { benefit: ["Draft, revise and translate across languages.", "起草、润色并翻译多语言内容。", "Texte schreiben, überarbeiten und übersetzen."],
    match: /translation|translate|writing|翻译|写作|übersetz/i, aiSuggestions: true, confirmation: false, inApp: true,
    description: "Draft, edit and translate messages or documents in the requested language." },
  "AI Partner": { benefit: ["Break down problems and compare decisions.", "拆解问题，比较方案，辅助决策。", "Probleme strukturieren und Optionen abwägen."],
    match: /ai partner|对话|conversation|聊天/i, aiSuggestions: true, confirmation: false, inApp: true,
    description: "Analyze problems, compare options and trade-offs. Ask a question on Home in your language, draft or translate text, plan and follow up. Context is optional. Only use explicitly shared records." },
  "Vision-First": { benefit: ["Use Camera to read a sign or letter.", "用相机拍下标牌或信件，识别并解释内容。", "Schilder oder Briefe fotografieren und verstehen."],
    match: /\b(?:photos?|pictures?|images?|camera|gallery|vision|foto|bild|brief)\b|照片|图片|拍照|相机/i, aiSuggestions: true, confirmation: true, inApp: true,
    description: "Home → Camera or Attach file → ask to read, explain or translate a visible letter (including German) → confirm sharing with DeepSeek. Check unclear text and dates. Capture saves privately without analysis." },
  "Conversation history": { benefit: ["Resume saved chats via Menu → Conversations.", "从菜单中的 Conversations 继续之前的对话。", "Gespeicherte Gespräche über Menu → Conversations fortsetzen."],
    match: /history|conversations?|历史|记录|verlauf/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "Resume saved chats from Continue working on Home, or review history via Menu → Conversations in Workspace." },
  Calendar: { benefit: ["Plan appointments and review your schedule.", "规划约会，查看日程。", "Termine planen und den Zeitplan prüfen."],
    match: eventIntent, source: "calendar", aiSuggestions: true, confirmation: true, inApp: true,
    description: "On Home, review, edit and confirm a proposed event before saving. Events can stand alone. For a new event select Create a linked To-do and Remind me. Only the task stores a reminder." },
  "To-do": { benefit: ["Prioritize tasks and review unfinished work.", "排列优先级，回顾未完成任务。", "Aufgaben priorisieren und offene Punkte prüfen."],
    match: taskIntent, source: "tasks", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Home can preview a task or reminder for explicit confirmation. Open To-do, edit an open task, choose a future Reminder time and save. Use an existing linked task instead of creating a duplicate." },
  "Notes & Ideas": { benefit: ["Capture thoughts and photos privately.", "随手保存想法和照片。", "Gedanken und Fotos privat festhalten."],
    match: /notes?|ideas?|笔记|想法|灵感/i, source: "notes", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Save text and photos privately in signed-in Quick Capture. Only the selected note photo can be shared by explicit opt-in. Use File for private Letters & Documents. Demo saves text locally." },
  Workspace: { benefit: ["Bring selected records into a chat with permission.", "按需授权相关记录，让回答结合你的实际情况。", "Gezielt freigegebene Daten im Gespräch verwenden."],
    match: /workspace|overview|工作区|工作空间/i, aiSuggestions: true, confirmation: true, inApp: false,
    description: "Overview of ideas, tasks, calendar and progress in the personal Workspace." },
  "Letters & Documents": { benefit: ["Share a file to find obligations and deadlines.", "授权分析信件，找出义务和期限。", "Freigegebene Briefe auf Pflichten und Fristen prüfen."],
    match: /documents?|letters?|信件|文档|文件/i, source: "document", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Private documents. Only an explicitly selected file can be analyzed with DeepSeek. PDF coverage is limited to four pages per request. Review links to tasks or events before saving." },
  "Proactive Insights": { benefit: ["Spot follow-ups that may need attention.", "发现需要跟进的事项。", "Offene Rückfragen früh erkennen."],
    match: /proactive|follow.up|主动|跟进/i, source: "proactive", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Workspace → Proactive Insights → Connect a task. Proactive questions, daily question limits and Reminder categories are configurable. These are separate from timed reminders." },
  "Daily Briefing": { benefit: ["See today’s priorities at a glance.", "快速了解今天的重点。", "Die heutigen Prioritäten überblicken."],
    match: /daily briefing|daily summary|每日简报|每日摘要/i, aiSuggestions: false, confirmation: false, inApp: false,
    description: "Workspace shows a daily overview subject to local data permission. No scheduled email delivery." },
  "Check-in": { benefit: ["Review progress and choose a next step.", "复盘进展，决定下一步。", "Fortschritte prüfen und nächste Schritte wählen."],
    match: /check[ -]?in|进度|签到/i, source: "notes", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Review idea progress and a possible next step. The user saves changes." },
  "Reminder Settings": { benefit: ["Set task alerts while AIASK runs. No closed-app push.", "设置任务提醒，仅在应用运行时有效。", "Aufgabenerinnerungen erhalten, solange AIASK läuft."],
    match: reminderIntent, source: "tasks", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Per-task reminders, not a global switch. When due, the running app can offer Start now, Done, Snooze 15 min or Change time. AI can recommend a time but cannot write reminder settings." },
  "Notification Channels": { match: reminderIntent, aiSuggestions: false, confirmation: true, inApp: true,
    description: "In-app reminders require AIASK running. To-do → Enable browser notifications allows best-effort desktop alerts while the page is hidden, if supported and granted. No closed-app push, SMS or email reminders." },
};

export function systemCapabilities(context?: AIASKContext) {
  const snapshot = context?.workspaceSnapshot;
  const permission = context?.userPreferences?.notificationPermission;
  const browser = permission === "granted" || permission === "denied" || permission === "default" || permission === "unsupported" ? permission : "unknown";
  return Object.entries(capabilities).map(([name, def]) => {
    const status = def.source && snapshot?.coverage[def.source];
    let access: Flag = "unknown";
    let enabled: Flag = true;
    if (status === "ready" || status === "empty" || status === "incomplete") access = true;
    if (context?.verifiedPlannerSources?.some(source => source === def.source)) access = true;
    if (name === "Workspace" && (snapshot || context?.verifiedPlannerSources?.length)) access = true;
    if (name === "Daily Briefing") enabled = "unknown";
    if (name === "Proactive Insights") enabled = context?.verifiedProactiveEnabled ?? "unknown";
    if (name === "Notification Channels" && context?.verifiedPlannerSources?.includes("tasks")) access = true;
    return { name, implemented: true, enabled, access, aiSuggestions: def.aiSuggestions, confirmation: def.confirmation,
      inApp: def.inApp, backgroundPush: false, futureOnly: false, description: def.description,
      ...(name === "Notification Channels" ? { browserPermission: browser } : {}) };
  });
}

export function capabilityInstructions(message: string, context?: AIASKContext) {
  const reminder = reminderIntent.test(message);
  const overview = isStandaloneHelp(message);
  const vision = capabilities["Vision-First"].match.test(message);
  const selected = systemCapabilities(context).filter(item => overview || capabilities[item.name].match.test(message)
    || (vision && item.name === "Letters & Documents")
    || (reminder && ["To-do", "Calendar", "Proactive Insights"].includes(item.name)));
  if (!selected.length) return "";
  return [
    "AIASK feature facts. Unknown access or settings mean unverified, not disabled. Never imply access to unsupplied records. Do not recite internal flags.",
    "For product questions, prioritize actual AIASK controls over generic coaching or internal roles. Reply briefly in the latest user’s language with a practical example and next tap. General help requires no private data. Distinguish implemented features from current settings and authorized access. Unavailable or planned features are not usable. No autonomous execution, background push, email or SMS reminders. Never claim a record or reminder was saved without explicit confirmation and verified save success.",
    overview ? "Introduce yourself as AIASK, cover every capability group briefly with its practical benefit, and skip irrelevant limitations. Do not request records or turn this into a coaching exercise." : "",
    reminder ? "Explain AIASK's available reminder path first. Distinguish the running page from closed-app delivery. Match the user's event and linked task if supplied. Suggest a time when useful, ask if ambiguous. Never claim you set or sent a reminder." : "",
    JSON.stringify(selected),
  ].join(" ");
}

// Short benefits live on the same definitions used for model guidance.
export function productIntroduction(message: string) {
  if (!isStandaloneHelp(message)) return;
  const index = /[\u3400-\u9fff]/.test(message) ? 1 : /\b(was|wie|wer|welche)\b/i.test(message) ? 2 : 0;
  const lines = Object.entries(capabilities).flatMap(([name, feature]) =>
    feature.benefit ? ["- **" + name + "** — " + feature.benefit[index]] : []);
  const start = ["I’m AIASK. Ask a question or share a file on Home.",
    "我是 AIASK。你可以从首页提问，或分享一个文件。", "Ich bin AIASK. Stelle auf Home eine Frage oder teile eine Datei."];
  const next = ["Try “Explain this letter and suggest a reminder.” Review and confirm before saving.",
    "试试“解释这封信，并建议一个提醒时间”。核对建议后，点 Confirm & Save 才会保存。",
    "Probiere „Erkläre diesen Brief und schlage eine Erinnerung vor.“ Prüfe und bestätige vor dem Speichern."];
  return { perspective: [start[index], "", ...lines, "", next[index]].join("\n"), nextStep: next[index],
    questions: [], opportunities: [], risks: [], uncertainty: [] };
}
