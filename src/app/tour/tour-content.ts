// The made-up café in the three languages of the interface.
import type { AppLocale } from "../../i18n/config";
import type { Chart } from "../../lib/analysis/chart-contracts";
import type { SlideDeck } from "../../lib/documents/slides-contracts";
import type { EventId, ExampleId, TaskId } from "./tour-data";

export type TourContent = {
  tasks: Record<TaskId, string>;
  events: Record<EventId, { title: string; detail: string }>;
  notes: { type: string; title: string; text: string; day: number }[];
  files: { title: string; kind: string; day: number; made: boolean; explained: string }[];
  sales: Chart;
  deck: SlideDeck;
  examples: { id: ExampleId; label: string; question: string; answer: string }[];
  dayPlan: [time: string, title: string][];
  email: { to: string; subject: string; body: string };
};

const values = [12400, 13100, 15800, 14900];

const enSales: Chart = { type: "column", categories: ["January", "February", "March", "April"], series: [{ name: "Sales", values }], unit: "€" };
const en: TourContent = {
  tasks: { supplier: "Confirm the coffee delivery", rota: "Finish next week’s staff rota", menu: "Send the new menu to the printer", invoice: "Pay the electricity invoice" },
  events: {
    call: { title: "Call with the coffee supplier", detail: "Ask about the new delivery days." },
    tasting: { title: "Tasting for the new menu", detail: "Three cakes and two soups." },
    team: { title: "Team meeting", detail: "Go through the rota together." },
    tax: { title: "Tax adviser", detail: "Bring the invoices of the last quarter." },
    music: { title: "Live music evening", detail: "Two musicians, 40 seats." },
    service: { title: "Machine service", detail: "Yearly check of the coffee machine." },
  },
  notes: [
    { type: "Idea", title: "A breakfast box for offices", text: "Order until 18:00, delivery by bike the next morning. Start with two companies nearby.", day: 0 },
    { type: "Reflection", title: "Why Tuesdays are quiet", text: "The market is closed. Maybe a small lunch offer would help.", day: -2 },
    { type: "Quick Note", title: "Printer’s phone hours", text: "Weekdays from 9 to 12. Ask for the matte paper.", day: -5 },
  ],
  files: [
    { title: "Letter from the landlord", kind: "Photo · 2 pages", day: -1, made: false, explained: "The landlord announces work on the front windows. Two things need your attention: move the outside tables for the two days, and reply in writing if the dates do not suit you." },
    { title: "Invoice, coffee machine service", kind: "PDF · 1 page", day: -3, made: false, explained: "Service and two seals, 184.00 € in total, payable within 14 days. The line items add up to the total." },
    { title: "Sales at Café Lindenhof", kind: "PowerPoint", day: 0, made: true, explained: "A presentation with a chart made from the monthly sales. Choose “Make a presentation” in Home to page through it." },
    { title: "Staff rota", kind: "Excel", day: -4, made: true, explained: "One sheet with names, days and hours. In your own account you can ask for changes in the chat and download the new version." },
  ],
  sales: enSales,
  deck: {
    title: "Sales at Café Lindenhof", language: "en", color: "purple", style: "modern", slides: [
      { layout: "cover", title: "Sales at Café Lindenhof", text: "January to April · Example data", icon: "coffee" },
      { layout: "stats", title: "The first four months", stats: [{ value: "56,200 €", label: "Total sales" }, { value: "14,050 €", label: "Average per month" }, { value: "28.1%", label: "Share of March, the best month" }], text: "Example data" },
      { layout: "chart", title: "March was the strongest month", chart: enSales, text: "April stayed above January and February." },
      { layout: "timeline", title: "What comes next", items: [
        { label: "May", title: "Breakfast box", text: "Test it with two offices", icon: "package" },
        { label: "June", title: "Outdoor season", text: "Longer hours on Fridays", icon: "sun" },
        { label: "July", title: "Review", text: "Compare the results", icon: "search" },
      ] },
    ],
  },
  examples: [
    { id: "plan", label: "Plan my day", question: "Help me plan today around my appointments.", answer: "You have two appointments and one urgent task today. This order leaves you a free block after lunch:" },
    { id: "chart", label: "Analyse my figures", question: "Sales were 12,400 € in January, 13,100 € in February, 15,800 € in March and 14,900 € in April. Show them as a chart.", answer: "March was the strongest month with 15,800 €, which is 28.1% of the total of 56,200 €." },
    { id: "slides", label: "Make a presentation", question: "Turn sales of 12,400 €, 13,100 €, 15,800 € and 14,900 € from January to April into a short presentation.", answer: "Here is a presentation with four slides. You can page through it." },
    { id: "email", label: "Write an email", question: "Write to the coffee supplier and ask for delivery on Mondays.", answer: "Here is a draft. In your account you can edit it and open it in your own mailbox. AIASK never sends it for you." },
  ],
  dayPlan: [
    ["09:30", "Confirm the coffee delivery before the call"], ["10:00", "Call with the coffee supplier"],
    ["13:00", "Free block: finish the staff rota"], ["15:30", "Tasting for the new menu"],
  ],
  email: {
    to: "orders@example.com", subject: "Delivery on Mondays",
    body: "Hello,\n\nwe would like to receive our weekly coffee order on Mondays instead of Wednesdays, if possible before 9:00.\n\nCould you let us know whether this works for you and from which week?\n\nKind regards\nCafé Lindenhof",
  },
};

const deSales: Chart = { type: "column", categories: ["Januar", "Februar", "März", "April"], series: [{ name: "Umsatz", values }], unit: "€" };
const de: TourContent = {
  tasks: { supplier: "Kaffeelieferung bestätigen", rota: "Dienstplan für nächste Woche fertigstellen", menu: "Neue Speisekarte an die Druckerei senden", invoice: "Stromrechnung bezahlen" },
  events: {
    call: { title: "Telefonat mit dem Kaffeelieferanten", detail: "Nach den neuen Liefertagen fragen." },
    tasting: { title: "Verkostung für die neue Karte", detail: "Drei Kuchen und zwei Suppen." },
    team: { title: "Teambesprechung", detail: "Den Dienstplan gemeinsam durchgehen." },
    tax: { title: "Steuerberatung", detail: "Rechnungen des letzten Quartals mitbringen." },
    music: { title: "Abend mit Livemusik", detail: "Zwei Musiker, 40 Plätze." },
    service: { title: "Wartung der Kaffeemaschine", detail: "Jährliche Prüfung." },
  },
  notes: [
    { type: "Idee", title: "Frühstücksbox für Büros", text: "Bestellung bis 18:00 Uhr, Lieferung am nächsten Morgen mit dem Rad. Mit zwei Firmen in der Nähe anfangen.", day: 0 },
    { type: "Gedanke", title: "Warum dienstags wenig los ist", text: "Der Markt hat geschlossen. Vielleicht hilft ein kleines Mittagsangebot.", day: -2 },
    { type: "Schnellnotiz", title: "Telefonzeiten der Druckerei", text: "Werktags von 9 bis 12 Uhr. Nach dem matten Papier fragen.", day: -5 },
  ],
  files: [
    { title: "Brief vom Vermieter", kind: "Foto · 2 Seiten", day: -1, made: false, explained: "Der Vermieter kündigt Arbeiten an den vorderen Fenstern an. Zwei Dinge sind wichtig: die Außentische für zwei Tage wegräumen und schriftlich antworten, falls die Termine nicht passen." },
    { title: "Rechnung, Wartung der Kaffeemaschine", kind: "PDF · 1 Seite", day: -3, made: false, explained: "Wartung und zwei Dichtungen, insgesamt 184,00 €, zahlbar innerhalb von 14 Tagen. Die Positionen ergeben zusammen den Gesamtbetrag." },
    { title: "Umsatz im Café Lindenhof", kind: "PowerPoint", day: 0, made: true, explained: "Eine Präsentation mit einem Diagramm aus den Monatsumsätzen. Wählen Sie unter Start „Präsentation erstellen“, um sie durchzublättern." },
    { title: "Dienstplan", kind: "Excel", day: -4, made: true, explained: "Ein Blatt mit Namen, Tagen und Stunden. In Ihrem eigenen Konto können Sie im Chat Änderungen verlangen und die neue Version herunterladen." },
  ],
  sales: deSales,
  deck: {
    title: "Umsatz im Café Lindenhof", language: "de", color: "purple", style: "modern", slides: [
      { layout: "cover", title: "Umsatz im Café Lindenhof", text: "Januar bis April · Beispieldaten", icon: "coffee" },
      { layout: "stats", title: "Die ersten vier Monate", stats: [{ value: "56.200 €", label: "Gesamtumsatz" }, { value: "14.050 €", label: "Durchschnitt pro Monat" }, { value: "28,1 %", label: "Anteil des besten Monats März" }], text: "Beispieldaten" },
      { layout: "chart", title: "Der März war am stärksten", chart: deSales, text: "Der April lag über Januar und Februar." },
      { layout: "timeline", title: "Wie es weitergeht", items: [
        { label: "Mai", title: "Frühstücksbox", text: "Test mit zwei Büros", icon: "package" },
        { label: "Juni", title: "Terrassenzeit", text: "Freitags länger geöffnet", icon: "sun" },
        { label: "Juli", title: "Rückblick", text: "Ergebnisse vergleichen", icon: "search" },
      ] },
    ],
  },
  examples: [
    { id: "plan", label: "Tag planen", question: "Hilf mir, den heutigen Tag um meine Termine herum zu planen.", answer: "Sie haben heute zwei Termine und eine dringende Aufgabe. Mit dieser Reihenfolge bleibt nach dem Mittag ein freier Block:" },
    { id: "chart", label: "Zahlen auswerten", question: "Der Umsatz lag im Januar bei 12.400 €, im Februar bei 13.100 €, im März bei 15.800 € und im April bei 14.900 €. Zeige das als Diagramm.", answer: "Der März war mit 15.800 € der stärkste Monat. Das sind 28,1 % des Gesamtumsatzes von 56.200 €." },
    { id: "slides", label: "Präsentation erstellen", question: "Mach aus den Umsätzen von 12.400 €, 13.100 €, 15.800 € und 14.900 € von Januar bis April eine kurze Präsentation.", answer: "Hier ist eine Präsentation mit vier Folien. Sie können sie durchblättern." },
    { id: "email", label: "E-Mail schreiben", question: "Schreib dem Kaffeelieferanten und bitte um Lieferung am Montag.", answer: "Hier ist ein Entwurf. In Ihrem Konto können Sie ihn bearbeiten und in Ihrem eigenen Postfach öffnen. AIASK sendet ihn nie für Sie ab." },
  ],
  dayPlan: [
    ["09:30", "Kaffeelieferung vor dem Telefonat bestätigen"], ["10:00", "Telefonat mit dem Kaffeelieferanten"],
    ["13:00", "Freier Block: Dienstplan fertigstellen"], ["15:30", "Verkostung für die neue Karte"],
  ],
  email: {
    to: "orders@example.com", subject: "Lieferung am Montag",
    body: "Guten Tag,\n\nwir möchten unsere wöchentliche Kaffeebestellung künftig montags statt mittwochs erhalten, wenn möglich vor 9:00 Uhr.\n\nKönnen Sie uns mitteilen, ob das für Sie passt und ab welcher Woche?\n\nMit freundlichen Grüßen\nCafé Lindenhof",
  },
};

const zhSales: Chart = { type: "column", categories: ["一月", "二月", "三月", "四月"], series: [{ name: "销售额", values }], unit: "€" };
const zh: TourContent = {
  tasks: { supplier: "确认咖啡送货", rota: "排好下周的班表", menu: "把新菜单发给印刷店", invoice: "支付电费账单" },
  events: {
    call: { title: "和咖啡供应商通话", detail: "问一下新的送货日。" },
    tasting: { title: "新菜单试吃", detail: "三款蛋糕、两款汤。" },
    team: { title: "团队会议", detail: "一起过一遍班表。" },
    tax: { title: "见税务顾问", detail: "带上上个季度的发票。" },
    music: { title: "现场音乐之夜", detail: "两位乐手，40 个座位。" },
    service: { title: "咖啡机保养", detail: "每年一次的检查。" },
  },
  notes: [
    { type: "想法", title: "给办公室送早餐盒", text: "18:00 前下单，第二天早上骑车送到。先从附近两家公司开始。", day: 0 },
    { type: "感想", title: "为什么周二客人少", text: "市场那天不开。也许可以推出小份午餐。", day: -2 },
    { type: "快速记录", title: "印刷店的电话时间", text: "工作日 9 点到 12 点。问一下哑光纸。", day: -5 },
  ],
  files: [
    { title: "房东来信", kind: "照片 · 2 页", day: -1, made: false, explained: "房东通知要维修临街的窗户。有两件事要注意：施工的两天要把室外的桌子搬开；如果日期不合适，需要书面回复。" },
    { title: "发票：咖啡机保养", kind: "PDF · 1 页", day: -3, made: false, explained: "保养费和两个密封圈，共 184.00 €，14 天内付款。各项金额加起来与总额一致。" },
    { title: "Lindenhof 咖啡馆销售额", kind: "PowerPoint", day: 0, made: true, explained: "根据每月销售额做的演示文稿，带一张图表。在首页点“做演示文稿”就能翻看。" },
    { title: "员工班表", kind: "Excel", day: -4, made: true, explained: "一张表，包含姓名、日期和工时。在你自己的账号里，可以在聊天中要求修改，再下载新版本。" },
  ],
  sales: zhSales,
  deck: {
    title: "Lindenhof 咖啡馆销售额", language: "zh", color: "purple", style: "modern", slides: [
      { layout: "cover", title: "Lindenhof 咖啡馆销售额", text: "一月至四月 · 示例数据", icon: "coffee" },
      { layout: "stats", title: "前四个月", stats: [{ value: "56,200 €", label: "总销售额" }, { value: "14,050 €", label: "月平均" }, { value: "28.1%", label: "最好的三月所占比例" }], text: "示例数据" },
      { layout: "chart", title: "三月销售额最高", chart: zhSales, text: "四月仍高于一月和二月。" },
      { layout: "timeline", title: "接下来的计划", items: [
        { label: "五月", title: "早餐盒", text: "先在两家办公室试行", icon: "package" },
        { label: "六月", title: "露天座位", text: "周五延长营业", icon: "sun" },
        { label: "七月", title: "回顾", text: "比较各项结果", icon: "search" },
      ] },
    ],
  },
  examples: [
    { id: "plan", label: "安排今天", question: "请根据我的日程，帮我安排今天。", answer: "你今天有两个日程和一件紧急待办。按这个顺序，午饭后可以空出一段时间：" },
    { id: "chart", label: "分析数据", question: "一月销售额 12,400 €，二月 13,100 €，三月 15,800 €，四月 14,900 €。请画成图表。", answer: "三月最高，为 15,800 €，占总额 56,200 € 的 28.1%。" },
    { id: "slides", label: "做演示文稿", question: "一月到四月的销售额是 12,400 €、13,100 €、15,800 € 和 14,900 €，请做成一份简短的演示文稿。", answer: "这是一份四页的演示文稿，可以翻看。" },
    { id: "email", label: "写邮件", question: "给咖啡供应商写邮件，请他们改为周一送货。", answer: "这是草稿，按供应商的语言用德语写成。在你的账号里可以修改，再用自己的邮箱打开。AIASK 不会替你发送。" },
  ],
  dayPlan: [
    ["09:30", "通话前确认咖啡送货"], ["10:00", "和咖啡供应商通话"],
    ["13:00", "空闲时间：排好班表"], ["15:30", "新菜单试吃"],
  ],
  // A shop owner in Germany asks in Chinese and gets the German email.
  email: de.email,
};

const CONTENT: Record<AppLocale, TourContent> = { en, de, zh };
export const tourContent = (locale: AppLocale) => CONTENT[locale];
