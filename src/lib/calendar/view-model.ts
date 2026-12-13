export type CalendarMonthCell = {
  date: string;
  day: number;
  inMonth: boolean;
};

export type CalendarDayItem = {
  kind: "event" | "task";
  id: string;
  title: string;
  priority?: string;
  completed?: boolean;
};

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function moveCalendarMonth(cursor: Date, offset: number) {
  return new Date(cursor.getFullYear(), cursor.getMonth() + offset, 1);
}

export function selectCalendarDate(dateKey: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return {
    selectedDate: dateKey,
    calendarCursor: new Date(year, month, 1),
    eventDraftDate: dateKey,
  };
}

/** Builds Monday-first month rows, showing five weeks when sufficient and six when needed. */
export function buildCalendarMonthGrid(cursor: Date): CalendarMonthCell[] {
  const firstOfMonth = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const mondayOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
  const cellCount = Math.max(35, Math.ceil((mondayOffset + daysInMonth) / 7) * 7);
  const gridStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1 - mondayOffset);
  return Array.from({ length: cellCount }, (_, index) => {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
    return { date: localDateKey(date), day: date.getDate(), inMonth: date.getMonth() === cursor.getMonth() };
  });
}

export function shiftCalendarDate(dateKey: string, offsetDays: number) {
  const selection = selectCalendarDate(dateKey);
  if (!selection) return null;
  const next = new Date(selection.calendarCursor.getFullYear(), selection.calendarCursor.getMonth(), Number(dateKey.slice(-2)) + offsetDays);
  return localDateKey(next);
}

export function calendarAgendaForDate<
  E extends { id: string; title: string; scheduledDate: string; scheduledTime?: string | null; origin?: string },
  T extends { id: string; title: string; dueDate: string; status: string },
>(date: string, events: readonly E[], tasks: readonly T[]) {
  return {
    events: events.filter(event => event.scheduledDate === date && event.origin !== "task-deadline")
      .slice()
      .sort((a, b) => (a.scheduledTime ?? "").localeCompare(b.scheduledTime ?? "")),
    tasks: tasks.filter(task => task.dueDate === date)
      .slice()
      .sort((a, b) => Number(a.status === "Done") - Number(b.status === "Done") || a.title.localeCompare(b.title)),
  };
}

/** Keeps one event and one due task visible before filling remaining slots. */
export function calendarDayCellItems<
  E extends { id: string; title: string; scheduledDate: string; scheduledTime?: string | null; priority?: string; origin?: string },
  T extends { id: string; title: string; dueDate: string; status: string; priority?: string },
>(date: string, events: readonly E[], tasks: readonly T[], limit = 2) {
  const agenda = calendarAgendaForDate(date, events, tasks);
  const eventItems: CalendarDayItem[] = agenda.events.map(event => ({
    kind: "event", id: event.id, title: event.title, priority: event.priority,
  }));
  const taskItems: CalendarDayItem[] = agenda.tasks.map(task => ({
    kind: "task", id: task.id, title: task.title, priority: task.priority, completed: task.status === "Done",
  }));
  const balanced = [
    ...(eventItems.length ? [eventItems[0]] : []),
    ...(taskItems.length ? [taskItems[0]] : []),
    ...eventItems.slice(1),
    ...taskItems.slice(1),
  ];
  const visible = balanced.slice(0, Math.max(0, limit));
  return {
    items: visible,
    overflow: Math.max(0, eventItems.length + taskItems.length - visible.length),
    eventCount: eventItems.length,
    taskCount: taskItems.length,
  };
}
