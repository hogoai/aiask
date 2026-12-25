// Made-up examples for visitors. Nothing here comes from an account.
import type { Chart } from "../../lib/analysis/chart-contracts";
import type { SlideDeck } from "../../lib/documents/slides-contracts";

export const TOUR_VIEWS = ["home", "calendar", "todos", "inbox", "documents", "workspace"] as const;
export type TourView = (typeof TOUR_VIEWS)[number];
export const isTourView = (value: unknown): value is TourView => TOUR_VIEWS.includes(value as TourView);
export const tourUrl = (view: TourView) => view === "home" ? "/tour" : `/tour?view=${view}`;

export type Priority = "urgent" | "attention" | "onTrack";
/** day counts from today, so that the example never looks out of date. */
export type TourTask = { id: string; title: string; day: number; priority: Priority; done: boolean };
export type TourEvent = { title: string; day: number; time: string; detail: string; priority: Priority };

export const TASKS: TourTask[] = [
  { id: "supplier", title: "Confirm the coffee delivery", day: 0, priority: "urgent", done: false },
  { id: "rota", title: "Finish next week’s staff rota", day: 1, priority: "attention", done: false },
  { id: "menu", title: "Send the new menu to the printer", day: 4, priority: "onTrack", done: false },
  { id: "invoice", title: "Pay the electricity invoice", day: -1, priority: "onTrack", done: true },
];
export const EVENTS: TourEvent[] = [
  { title: "Call with the coffee supplier", day: 0, time: "10:00", detail: "Ask about the new delivery days.", priority: "urgent" },
  { title: "Tasting for the new menu", day: 0, time: "15:30", detail: "Three cakes and two soups.", priority: "onTrack" },
  { title: "Team meeting", day: 2, time: "09:00", detail: "Go through the rota together.", priority: "attention" },
  { title: "Tax adviser", day: 5, time: "14:00", detail: "Bring the invoices of the last quarter.", priority: "attention" },
  { title: "Live music evening", day: 9, time: "19:00", detail: "Two musicians, 40 seats.", priority: "onTrack" },
  { title: "Machine service", day: -3, time: "08:00", detail: "Yearly check of the coffee machine.", priority: "onTrack" },
];
export const NOTES = [
  { type: "Idea", title: "A breakfast box for offices", text: "Order until 18:00, delivery by bike the next morning. Start with two companies nearby.", day: 0 },
  { type: "Reflection", title: "Why Tuesdays are quiet", text: "The market is closed. Maybe a small lunch offer would help.", day: -2 },
  { type: "Quick Note", title: "Printer’s phone hours", text: "Weekdays from 9 to 12. Ask for the matte paper.", day: -5 },
];
export const FILES = [
  { title: "Letter from the landlord", kind: "Photo · 2 pages", day: -1, made: false, explained: "The landlord announces work on the front windows. Two things need your attention: move the outside tables for the two days, and reply in writing if the dates do not suit you." },
  { title: "Invoice, coffee machine service", kind: "PDF · 1 page", day: -3, made: false, explained: "Service and two seals, 184.00 € in total, payable within 14 days. The line items add up to the total." },
  { title: "Sales at Café Lindenhof", kind: "PowerPoint", day: 0, made: true, explained: "A presentation with a chart made from the monthly sales. Choose “Make a presentation” in Home to page through it." },
  { title: "Staff rota", kind: "Excel", day: -4, made: true, explained: "One sheet with names, days and hours. In your own account you can ask for changes in the chat and download the new version." },
];

export const SALES: Chart = { type: "column", categories: ["January", "February", "March", "April"], series: [{ name: "Sales", values: [12400, 13100, 15800, 14900] }], unit: "€" };
export const DECK: SlideDeck = {
  title: "Sales at Café Lindenhof", language: "en", color: "purple", style: "modern", slides: [
    { layout: "cover", title: "Sales at Café Lindenhof", text: "January to April · Example data", icon: "coffee" },
    { layout: "stats", title: "The first four months", stats: [{ value: "56,200 €", label: "Total sales" }, { value: "14,050 €", label: "Average per month" }, { value: "28.1%", label: "Share of March, the best month" }], text: "Example data" },
    { layout: "chart", title: "March was the strongest month", chart: SALES, text: "April stayed above January and February." },
    { layout: "timeline", title: "What comes next", items: [
      { label: "May", title: "Breakfast box", text: "Test it with two offices", icon: "package" },
      { label: "June", title: "Outdoor season", text: "Longer hours on Fridays", icon: "sun" },
      { label: "July", title: "Review", text: "Compare the results", icon: "search" },
    ] },
  ],
};

export type ExampleId = "plan" | "chart" | "slides" | "email";
export const EXAMPLES: { id: ExampleId; label: string; question: string; answer: string }[] = [
  { id: "plan", label: "Plan my day", question: "Help me plan today around my appointments.", answer: "You have two appointments and one urgent task today. This order leaves you a free block after lunch:" },
  { id: "chart", label: "Analyse my figures", question: "Sales were 12,400 € in January, 13,100 € in February, 15,800 € in March and 14,900 € in April. Show them as a chart.", answer: "March was the strongest month with 15,800 €, which is 28.1% of the total of 56,200 €." },
  { id: "slides", label: "Make a presentation", question: "Turn sales of 12,400 €, 13,100 €, 15,800 € and 14,900 € from January to April into a short presentation.", answer: "Here is a presentation with four slides. You can page through it." },
  { id: "email", label: "Write an email", question: "Write to the coffee supplier and ask for delivery on Mondays.", answer: "Here is a draft. In your account you can edit it and open it in your own mailbox. AIASK never sends it for you." },
];
export const DAY_PLAN = [
  ["09:30", "Confirm the coffee delivery before the call"], ["10:00", "Call with the coffee supplier"],
  ["13:00", "Free block: finish the staff rota"], ["15:30", "Tasting for the new menu"],
];
export const EMAIL = {
  to: "orders@example.com", subject: "Delivery on Mondays",
  body: "Hello,\n\nwe would like to receive our weekly coffee order on Mondays instead of Wednesdays, if possible before 9:00.\n\nCould you let us know whether this works for you and from which week?\n\nKind regards\nCafé Lindenhof",
};

const pad = (value: number) => String(value).padStart(2, "0");
export const dateKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export function dayFrom(today: string, offset: number) {
  const [year, month, day] = today.split("-").map(Number);
  return dateKey(new Date(year, month - 1, day + offset));
}
/** Whole weeks from Monday to Sunday around a month. */
export function monthDays(year: number, month: number) {
  const before = (new Date(year, month, 1).getDay() + 6) % 7;
  const count = Math.ceil((before + new Date(year, month + 1, 0).getDate()) / 7) * 7;
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(year, month, index - before + 1);
    return { key: dateKey(date), day: date.getDate(), inside: date.getMonth() === month };
  });
}
