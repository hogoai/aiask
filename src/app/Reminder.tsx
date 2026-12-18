"use client";

import { Bell } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { TaskClientError, type ClientTaskChanges, type useCloudTasks } from "../lib/tasks/client";

import { isFutureReminderTime, nextReminder, reminderAfterMinutes, toDateTimeLocalValue } from "../lib/tasks/reminders";

type Actions = {
  title: string; busy?: boolean; error?: string;
  start: () => void; done: () => void; schedule: (date: Date) => void;
};

export function ReminderBanner({ title, busy, error, start, done, schedule }: Actions) {
  const [time, setTime] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  return <aside className="reminder-nudge wrap" role="alert" aria-live="assertive">
    <span className="reminder-nudge-icon"><Bell size={17}/></span>
    <div className="reminder-nudge-copy"><span className="section-kicker">AIASK REMINDER</span>
      <h2>Time for your next step.</h2><p>{title}</p>{error && <small>{error}</small>}
    </div>
    <div className="reminder-nudge-actions">
      <button disabled={busy} className="reminder-start" onClick={start}>Start now</button>
      <button disabled={busy} onClick={done}>Done</button>
      <button disabled={busy} onClick={() => schedule(reminderAfterMinutes(15))}>Snooze 15 min</button>
      <button disabled={busy} aria-expanded={time !== null} onClick={() => {
        setInvalid(false);
        setTime(time !== null ? null : toDateTimeLocalValue(reminderAfterMinutes(60)));
      }}>Change time</button>
    </div>
    {time !== null && <form className="reminder-reschedule" onSubmit={event => {
      event.preventDefault();
      if (!isFutureReminderTime(time)) { setInvalid(true); return; }
      schedule(new Date(time));
    }}>
      <label htmlFor="reminder-time">Choose a new time</label>
      <input id="reminder-time" type="datetime-local" value={time} onChange={event => { setInvalid(false); setTime(event.target.value); }} required/>
      {invalid && <span>Choose a reminder time in the future.</span>}
      <button type="submit" disabled={busy}>Save time</button>
    </form>}
  </aside>;
}

type Tasks = ReturnType<typeof useCloudTasks>;

export function CloudReminder({ tasks }: { tasks: Tasks }) {
  const router = useRouter();
  const { tasks: records, loading, mutating, update, reload } = tasks;
  const pending = records.find(task => task.status === "open" && task.reminderPending);
  const [error, setError] = useState("");
  const claiming = useRef(false);
  const notification = useRef<Notification | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; notification.current?.close(); };
  }, []);
  useEffect(() => {
    if (!pending) notification.current?.close();
  }, [pending]);

  useEffect(() => {
    if (pending || loading || mutating || error) return;
    async function check() {
      if (claiming.current) return;
      const due = nextReminder(records, Date.now());
      if (!due || due.reminderPending) return;
      claiming.current = true;
      try {
        // Only the tab that successfully claims this version may notify.
        await update(due.id, due.version, { remindedAt: new Date().toISOString(), reminderPending: true });
        if (mounted.current && document.hidden && "Notification" in window && Notification.permission === "granted") {
          try {
            notification.current?.close();
            notification.current = new Notification("AIASK reminder", { body: "Next step: " + due.title });
          } catch { /* The in-app banner remains available. */ }
        }
      } catch (reason) {
        if (reason instanceof TaskClientError && reason.status === 409 && mounted.current) void reload();
        else setError("Could not save the reminder.");
      } finally { claiming.current = false; }
    }
    void check();
    const timer = window.setInterval(check, 10000);
    return () => clearInterval(timer);
  }, [records, loading, mutating, pending, update, reload, error]);

  async function change(changes: ClientTaskChanges, start = false) {
    if (!pending || mutating || loading) return;
    try {
      await update(pending.id, pending.version, { ...changes, reminderPending: false });
      if (!mounted.current) return;
      setError("");
      if (start) router.push("/?view=todos");
    } catch (reason) {
      if (!mounted.current) return;
      if (reason instanceof TaskClientError && reason.status === 409) {
        setError("");
        void reload();
      } else setError("The change could not be saved. Try again.");
    }
  }

  if (!pending) return error ? <div className="wrap reminder-error" role="alert">{error} <button onClick={() => { setError(""); void reload(); }}>Retry</button></div> : null;
  return <ReminderBanner key={pending.id} title={pending.title} busy={mutating || loading} error={error}
    start={() => void change({}, true)} done={() => void change({ status: "done" })}
    schedule={date => void change({ remindAt: date.toISOString(), remindedAt: null })}/>;
}
