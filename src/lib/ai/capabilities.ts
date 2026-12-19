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
  match: RegExp; source?: AIContextSource; description: string;
  aiSuggestions: boolean; confirmation: boolean; inApp: boolean;
};

// Confirmation describes writes. Access refers to evidence available in this request,
// never a substitute for the API's workspace, RLS or document authorization checks.
export const productOverview = /\b(?:how (?:do|can|should) i use (?:you|aiask)|what can (?:you|aiask) do|how can (?:you|aiask) help|who are you|was kannst du|wie (?:nutze ich|kannst du mir helfen)|wer bist du)\b|aiask\s*(?:features|capabilities|能做什么|功能)|你是谁|(?:怎么|如何)(?:使用|用)(?:你|aiask)|你(?:能|可以)(?:帮助我|帮我)?做什么|你(?:能|可以)怎么帮我/i;

// Only drop prior context for a standalone introduction, never a compound request.
export function isStandaloneHelp(message: string) {
  const question = message.trim().replace(/[?？!！.。]+$/, "").replace(/^我应该/, "");
  const match = productOverview.exec(question);
  return !!match && /^(?: for me| für mich tun| tun| me)?$/i.test(question.replace(match[0], "")) && match.index === 0;
}

export const capabilities: Record<string, Definition> = {
  "AI Partner": { match: /ai partner|对话|conversation|聊天/i, aiSuggestions: true, confirmation: false, inApp: true,
    description: "Ask a question on Home in your language, draft or translate text, plan and follow up. Context is optional. Only use explicitly shared records." },
  "Vision-First": { match: /\b(?:photos?|pictures?|images?|camera|gallery|vision|foto|bild|brief)\b|照片|图片|拍照|相机/i, aiSuggestions: true, confirmation: true, inApp: true,
    description: "Home → Camera or Attach file → ask to read, explain or translate a visible letter (including German) → confirm sharing with DeepSeek. Check unclear text and dates. Capture saves privately without analysis." },
  "Conversation history": { match: /history|conversations?|历史|记录|verlauf/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "Resume saved chats from Continue working on Home, or review history via Menu → Conversations in Workspace." },
  Calendar: { match: eventIntent, source: "calendar", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Events can stand alone. For a new event select Create a linked To-do and Remind me. Only the task stores a reminder." },
  "To-do": { match: taskIntent, source: "tasks", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Open To-do, edit an open task, choose a future Reminder time and save. Use an existing linked task instead of creating a duplicate." },
  "Notes & Ideas": { match: /notes?|ideas?|笔记|想法|灵感/i, source: "notes", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Save text and photos privately in signed-in Quick Capture. Only the selected note photo can be shared by explicit opt-in. Use File for private Letters & Documents. Demo saves text locally." },
  Workspace: { match: /workspace|overview|工作区|工作空间/i, aiSuggestions: true, confirmation: true, inApp: false,
    description: "Overview of ideas, tasks, calendar and progress in the personal Workspace." },
  "Letters & Documents": { match: /documents?|letters?|信件|文档|文件/i, source: "document", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Private documents. Only an explicitly selected file can be analyzed with DeepSeek. PDF coverage is limited to four pages per request. Review links to tasks or events before saving." },
  "Proactive Insights": { match: /proactive|follow.up|主动|跟进/i, source: "proactive", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Workspace → Proactive Insights → Connect a task. Proactive questions, daily question limits and Reminder categories are configurable. These are separate from timed reminders." },
  "Daily Briefing": { match: /daily briefing|daily summary|每日简报|每日摘要/i, aiSuggestions: false, confirmation: false, inApp: false,
    description: "Workspace shows a daily overview subject to local data permission. No scheduled email delivery." },
  "Check-in": { match: /check[ -]?in|进度|签到/i, source: "notes", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Review idea progress and a possible next step. The user saves changes." },
  "Reminder Settings": { match: reminderIntent, source: "tasks", aiSuggestions: true, confirmation: true, inApp: true,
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
  const overview = productOverview.test(message);
  const vision = capabilities["Vision-First"].match.test(message);
  const selected = systemCapabilities(context).filter(item => overview || capabilities[item.name].match.test(message)
    || (vision && item.name === "Letters & Documents")
    || (reminder && ["To-do", "Calendar", "Proactive Insights"].includes(item.name)));
  if (!selected.length) return "";
  return [
    "AIASK feature facts. Unknown access or settings mean unverified, not disabled. Never imply access to unsupplied records. Do not recite internal flags.",
    "For product questions, prioritize actual AIASK controls over generic coaching or internal roles. Reply briefly in the latest user’s language with a practical example and next tap. General help requires no private data. Distinguish implemented features from current settings and authorized access. Unavailable or planned features are not usable. No autonomous execution, background push, email or SMS reminders. Never claim a record or reminder was saved without explicit confirmation and verified save success.",
    overview ? "Introduce yourself as AIASK, give two or three useful ways to start, and skip irrelevant limitations. Do not request records or turn this into a coaching exercise." : "",
    reminder ? "Explain AIASK's available reminder path first. Distinguish the running page from closed-app delivery. Match the user's event and linked task if supplied. Suggest a time when useful, ask if ambiguous. Never claim you set or sent a reminder." : "",
    JSON.stringify(selected),
  ].join(" ");
}
