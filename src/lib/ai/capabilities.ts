import type { AIASKContext } from "./contracts";
import type { AIContextSource } from "./context-engine";
import { spreadsheetUIEnabled } from "./experimental-features";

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

type Language = "en" | "zh" | "de";

// Match the subject, scope and requested capability independently. A concrete
// object left over after removing these slots belongs to the normal chat path.
function questionText(message: string) {
  return message.normalize("NFKC").toLowerCase().trim()
    .replace(/[?!。.，,！、]+/gu, " ").replace(/\s+/gu, " ").trim()
    .replace(/^(?:(?:hi|hey|hello|hallo|bitte|please) |(?:你好|嗨|请问|请|麻烦|想问一下|可以告诉我)\s*)+/u, "")
    .replace(/(?: please| thanks| bitte|呢|吗|呀|啊|吧|嘛|啦)+$/u, "").trim();
}

export function overviewLanguage(message: string): Language | undefined {
  if (message.length > 240) return;
  const q = questionText(message);
  if (!q || /^(?:how do you do|how are you|wie geht es dir)$/.test(q)) return;
  if (/[\u3400-\u9fff]/.test(q)) {
    const compact = q.replace(/\s/g, "");
    if (/^(?:我(?:应该|该)?|用户)?(?:怎么|如何)(?:使用|用)(?:你|aiask|这(?:个|款)?(?:软件|应用|工具|app))$/.test(compact)) return "zh";
    const subject = /^(?:aiask|你们?|您|这(?:个|款)?(?:软件|应用|助手|工具|平台|app))/;
    const target = compact.replace(/^(?:介绍|说说|讲讲)(?:一下)?/, "");
    if (!subject.test(target)) return;
    const rest = target.replace(subject, "");
    if (rest === "是谁") return "zh";
    const hasScope = /什么|哪些|啥|怎么|功能|能力|本事|用途|用处|能干嘛|会干嘛/.test(rest);
    const hasAbility = /可以|能|会|有|帮|功能|能力|用途|本事|用处/.test(rest);
    const residue = rest.replace(/(?:究竟|到底|具体|都|还|主要|通常|一般|平时|可以|能够|能|会|有|的|为|给|帮(?:助)?|我们?|用户|提供|做|干|处理|解决|支持|带来|些|哪些|什么|啥|怎么|嘛|事情|事|工作|问题|服务|帮助|功能|能力|力|本事|用途|用处|方面)/g, "");
    return hasScope && hasAbility && !residue ? "zh" : undefined;
  }
  const normalized = q.replace(/^(?:can|could|would) you (?:please )?(?:tell me |explain |show me )/, "")
    .replace(/\b(?:u|ya|yuo|youu)\b/g, "you").replace(/\b(?:this|the) (?:app|application|software|assistant|tool)\b/g, "aiask")
    .replace(/\b(?:capabilites|capabilties)\b/g, "capabilities").replace(/\b(?:wat|wht)\b/g, "what")
    .replace(/\b(?:all|actually|exactly|really|generally|else|eigentlich|alles|genau|denn)\b/g, "").replace(/ +/g, " ").trim();
  if (/^(?:introduce yourself|tell me about (?:yourself|aiask)|what are you good at|how (?:can|could) you be useful(?: to me)?)$/.test(normalized)) return "en";
  if (/^(?:wer bist du|wie (?:nutze ich|benutze ich) (?:dich|aiask)|welche (?:funktionen|fähigkeiten) (?:hast du|hat aiask)|(?:was|wie|wobei|womit) (?:kannst du|kann aiask)(?: (?:für mich|mir|tun|machen|helfen|anbieten|leisten|erledigen|dabei|unterstützen))*)$/.test(normalized)) return "de";
  if (/^(?:who are you|how (?:do|can|should) i use (?:you|aiask)|(?:what are |list |show me )?(?:your|aiask(?:'s)?) (?:features|capabilities|functions|skills|abilities)|what (?:are you|is aiask) capable of(?: doing)?|what (?:you|aiask) can do(?: for me)?|(?:what|how) (?:can|could|do|does) (?:you|aiask)(?: (?:do|for me|to help|help|me|with|offer|support|provide|assist|handle))*)$/.test(normalized)) return "en";
}

// Only short, ambiguous, self-directed questions qualify for a semantic check.
// Never send a transcript, attachments, task data or a workspace snapshot here.
export function needsIntentCheck(message: string) {
  if (overviewLanguage(message) || message.length > 180 || /[\n@:/]|\d{3}|[“”"「」]/.test(message)) return false;
  const q = questionText(message);
  if (/^(?:how are you|how do you do|wie geht es dir)$|\b(?:translate|rewrite|write|summarize|explain this|calendar|remind|this document|this letter|my notes|übersetz\w*)\b|翻译|改写|提醒|日历|这封信|这份|计划/.test(q)) return false;
  return /(?:你|您|软件|应用|助手|aiask).*(?:啥|什么|哪些|能|会|用|帮助|本领|擅长)|(?:介绍|了解).*(?:你|软件|应用|aiask)|\b(?:what|how|which|where|why|was|wie|wozu|wobei|welche)\b.*\b(?:you|your|aiask|app|assistant|du|deine|dir|dich)\b|\b(?:introduce yourself|your (?:strengths|capabilities)|aiask|stell dich)\b/.test(q);
}

export function isStandaloneHelp(message: string) {
  return overviewLanguage(message) !== undefined;
}


// Confirmation describes writes. Access refers to evidence available in this request,
// never a substitute for the API's workspace, RLS or document authorization checks.
export const capabilities: Record<string, Definition> = {
  "Writing & Translation": { benefit: ["Draft, revise and translate across languages.", "起草、润色并翻译多语言内容。", "Texte schreiben, überarbeiten und übersetzen."],
    match: /translation|translate|writing|翻译|写作|übersetz/i, aiSuggestions: true, confirmation: false, inApp: true,
    description: "Draft, edit and translate messages or documents in the requested language." },
  "AI Partner": { benefit: ["Break down problems and compare decisions.", "拆解问题，比较方案，辅助决策。", "Probleme strukturieren und Optionen abwägen."],
    match: /ai partner|对话|conversation|聊天/i, aiSuggestions: true, confirmation: false, inApp: true,
    description: "Analyze problems, compare options and trade-offs. Ask a question on Home in your language, draft or translate text, plan and follow up. With AI Data Access enabled in Settings, relevant workspace records are selected automatically. Files still require explicit sharing." },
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
  Workspace: { benefit: ["Enable AI Data Access in Settings for relevant records automatically.", "在 Settings 开启 AI Data Access，自动结合相关记录。", "Mit AI Data Access in Settings passende Daten automatisch berücksichtigen."],
    match: /workspace|overview|工作区|工作空间/i, aiSuggestions: true, confirmation: true, inApp: false,
    description: "Overview of ideas, tasks, calendar and progress in the personal Workspace." },
  "Letters & Documents": { benefit: ["Share a file to find obligations and deadlines.", "授权分析信件，找出义务和期限。", "Freigegebene Briefe auf Pflichten und Fristen prüfen."],
    match: /documents?|letters?|信件|文档|文件/i, source: "document", aiSuggestions: true, confirmation: true, inApp: false,
    description: "Private documents. Only an explicitly selected file can be analyzed with DeepSeek. PDF coverage is limited to four pages per request. Review links to tasks or events before saving." },
  Spreadsheets: { benefit: ["Create, edit and download validated XLSX workbooks. Export a conversation table or authorized invoice analysis, and retrieve saved versions. A file is available only after generation and saving succeed.",
      "可以创建、修改和下载经校验的 XLSX 工作簿，导出对话表格或授权的发票分析，并找回已保存版本。只有生成和保存成功后才有可下载文件。",
      "Geprüfte XLSX-Arbeitsmappen erstellen, bearbeiten und herunterladen. Gesprächstabellen oder freigegebene Rechnungsanalysen exportieren und gespeicherte Versionen finden. Eine Datei ist erst nach erfolgreicher Erstellung und Speicherung verfügbar."],
    match: /spreadsheet|excel|xlsx|workbook|tabelle|arbeitsmappe|表格|电子表格/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "Create, edit, retrieve and download validated XLSX workbooks through application services. Export existing conversation tables or authorized invoice analyses. A downloadable file exists only after generation and persistence succeed; this does not create business records." },
  "Word documents": { benefit: ["Write and revise Word and PDF documents.",
      "撰写、修改并下载 Word 和 PDF 文档，例如信件、报告和合同草稿。", "Word- und PDF-Dokumente schreiben und ändern."],
    match: /\bword\b|docx|(?:create|make|write|export|erstell|生成|创建|制作|导出)[^.,，。]{0,20}pdf/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "On Home, ask for a document and mention Word or PDF. An existing Word document can be exported as PDF in its conversation, and the other way round. Uploaded PDFs cannot be edited. Preview, download and keep changing it in the same conversation. It is saved in Files under Created by AIASK. Headings, lists, tables, charts from supplied data, page breaks and page numbers are supported; images, logos and tables of contents are not. A file exists only after AIASK shows its preview card; never claim a file was made in a normal reply." },
  "PowerPoint presentations": { benefit: ["Create and revise slides with speaker notes.",
      "生成、修改并下载 PowerPoint 演示文稿，可附演讲备注。", "Folien mit Sprechernotizen erstellen und ändern."],
    match: /power\s?point|pptx?\b|\bslides?\b|presentation|präsentation|\bfolien\b|幻灯片|演示文稿/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "On Home, ask for a presentation and mention PowerPoint or slides. Name topic, audience, language and number of slides. Preview, download and keep changing it in the same conversation. It is saved in Files under Created by AIASK. Five looks can be named (modern, playful, dark, elegant, pixel, which is a real retro game look with pixel drawings). Cards with icons, timelines, process diagrams and flow charts with decisions, comparisons, cover, lists, two columns, tables, large key figures, closing slide, editable column, bar, line, pie, doughnut, stacked and combination charts and rose charts from supplied data, six colours and speaker notes are supported; photos and other pictures, logos, animations, company templates, direct PDF export and changing an uploaded PowerPoint are not. A file exists only after AIASK shows its preview card; never claim a file was made in a normal reply." },
  "Data analysis and charts": { benefit: ["Analyse tables and draw charts.",
      "分析表格数据并生成图表。", "Tabellen auswerten und Diagramme zeichnen."],
    match: /\bcharts?\b|\bgraphs?\b|diagramm|analy[sz]e.{0,30}(?:data|sales|figures)|数据分析|分析.{0,10}(?:数据|表)|图表|柱状图|折线图|饼图|玫瑰图/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "On Home, select an Excel file or paste a table and ask for an analysis or a chart. The program calculates totals, averages, shares, rankings and growth, shows charts with findings and notes about gaps, duplicates and mixed units, and can put the charts into a PowerPoint, Word or PDF file in the same conversation. Column, bar, line, pie, doughnut, stacked, rose and combination charts (columns and a line with the same unit) are supported. Radar and scatter charts, two different axes, forecasts and charts in Excel files are not. Charts exist only after AIASK shows its chart card; never claim a chart was made, and never calculate totals of long tables, in a normal reply." },
  "Email drafts": { benefit: ["Draft emails with files made by AIASK and send them yourself from GMX, WEB.DE, Outlook, Gmail or your mail app.",
      "起草邮件并选择 AIASK 生成的文件作附件，再用 GMX、WEB.DE、Outlook、Gmail 或邮件软件自己发送。", "E-Mails mit Dateien von AIASK entwerfen und selbst über GMX, WEB.DE, Outlook, Gmail oder dein Mailprogramm senden."],
    match: /e-?mails?\b|邮件|电邮/i, aiSuggestions: false, confirmation: false, inApp: true,
    description: "On Home, ask for an email. AIASK shows a draft card with recipient, subject and message, all editable, “Attach a file” to choose Word, PDF, PowerPoint or Excel files that AIASK created, and buttons for the mailbox of the chosen sender (GMX, WEB.DE, Outlook.com, Gmail) or the mail app. Web mailboxes cannot take files from a link: AIASK saves them to the device and the user adds them. On phones, text and files can be shared with a mail app, and a draft file with attachments can be downloaded for mail programs. Changes can be requested in the same conversation. AIASK never sends an email, has no access to any mailbox, and cannot attach uploaded files. Never claim an email was sent, or that a draft card exists, in a normal reply." },
  "Proactive Insights": { benefit: ["Spot follow-ups that may need attention.", "发现需要跟进的事项。", "Offene Rückfragen früh erkennen."],
    match: /proactive|follow.up|主动|跟进/i, source: "proactive", aiSuggestions: true, confirmation: true, inApp: true,
    description: "Workspace → Proactive Insights → Connect a task. Proactive questions, daily question limits and Reminder categories are configurable. These are separate from timed reminders." },
  "Daily Briefing": { benefit: ["See today’s priorities at a glance.", "快速了解今天的重点。", "Die heutigen Prioritäten überblicken."],
    match: /daily briefing|daily summary|每日简报|每日摘要/i, aiSuggestions: false, confirmation: false, inApp: false,
    description: "Workspace lists today and the next three local days from account Calendar and open To-dos. Demo uses browser records only. No scheduled email delivery." },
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
    if (name === "Spreadsheets") enabled = spreadsheetUIEnabled();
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
  const selected = systemCapabilities(context).filter(item => (item.name !== "Spreadsheets" || spreadsheetUIEnabled()) &&
    (overview || capabilities[item.name].match.test(message)
    || (vision && item.name === "Letters & Documents")
    || (reminder && ["To-do", "Calendar", "Proactive Insights"].includes(item.name))));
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
  const language = overviewLanguage(message);
  return language ? registryIntroduction(language) : undefined;
}

export function registryIntroduction(language: Language) {
  const index = { en: 0, zh: 1, de: 2 }[language];
  const lines = Object.entries(capabilities).flatMap(([name, feature]) =>
    feature.benefit && (name !== "Spreadsheets" || spreadsheetUIEnabled()) ? ["- **" + name + "** — " + feature.benefit[index]] : []);
  const start = ["I’m AIASK. Ask a question or share a file on Home.",
    "我是 AIASK。你可以从首页提问，或分享一个文件。", "Ich bin AIASK. Stelle auf Home eine Frage oder teile eine Datei."];
  const next = ["Try “Explain this letter and suggest a reminder.” Review and confirm before saving.",
    "试试“解释这封信，并建议一个提醒时间”。核对建议后，点 Confirm & Save 才会保存。",
    "Probiere „Erkläre diesen Brief und schlage eine Erinnerung vor.“ Prüfe und bestätige vor dem Speichern."];
  return { perspective: [start[index], "", ...lines, "", next[index]].join("\n"), nextStep: next[index],
    questions: [], opportunities: [], risks: [], uncertainty: [] };
}
