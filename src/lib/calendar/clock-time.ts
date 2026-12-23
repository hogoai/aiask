const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,6})?)?$/;

/** Stored wall-clock times may carry seconds; the workspace works in HH:MM. */
export function clockTimeKey(value: string) {
  return CLOCK_TIME.test(value) ? value.slice(0, 5) : value;
}

/** Never throws while rendering: an unreadable time is shown as recorded. Expects a UTC formatter. */
export function formatClockTime(value: string, format: Intl.DateTimeFormat) {
  const match = CLOCK_TIME.exec(value);
  return match ? format.format(Date.UTC(2000, 0, 1, Number(match[1]), Number(match[2]))) : value;
}
