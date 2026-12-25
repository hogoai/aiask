// Made-up examples for visitors. Nothing here comes from an account. The texts are in tour-content.ts.

export const TOUR_VIEWS = ["home", "calendar", "todos", "inbox", "documents", "workspace"] as const;
export type TourView = (typeof TOUR_VIEWS)[number];
export const isTourView = (value: unknown): value is TourView => TOUR_VIEWS.includes(value as TourView);
export const tourUrl = (view: TourView) => view === "home" ? "/tour" : `/tour?view=${view}`;

export type Priority = "urgent" | "attention" | "onTrack";
/** day counts from today, so that the example never looks out of date. */
export type TourTask = { id: string; title: string; day: number; priority: Priority; done: boolean };
export type TourEvent = { title: string; day: number; time: string; detail: string; priority: Priority };

export const TASKS = [
  { id: "supplier", day: 0, priority: "urgent", done: false },
  { id: "rota", day: 1, priority: "attention", done: false },
  { id: "menu", day: 4, priority: "onTrack", done: false },
  { id: "invoice", day: -1, priority: "onTrack", done: true },
] as const;
export type TaskId = (typeof TASKS)[number]["id"];
export const EVENTS = [
  { id: "call", day: 0, time: "10:00", priority: "urgent" },
  { id: "tasting", day: 0, time: "15:30", priority: "onTrack" },
  { id: "team", day: 2, time: "09:00", priority: "attention" },
  { id: "tax", day: 5, time: "14:00", priority: "attention" },
  { id: "music", day: 9, time: "19:00", priority: "onTrack" },
  { id: "service", day: -3, time: "08:00", priority: "onTrack" },
] as const;
export type EventId = (typeof EVENTS)[number]["id"];
export type ExampleId = "plan" | "chart" | "slides" | "email";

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
