"use client";

import { useTranslations } from "next-intl";
import "./priority.css";

export type TaskPriority = "urgent" | "attention" | "onTrack";

const priorityOptions: TaskPriority[] = ["urgent", "attention", "onTrack"];

export function getTaskPriority(value?: string): TaskPriority {
  return value === "urgent" || value === "attention" || value === "onTrack" ? value : "onTrack";
}

export function PriorityControl({ value, onChange, label, className = "" }: {
  value?: string;
  onChange: (priority: TaskPriority) => void;
  label: string;
  className?: string;
}) {
  const tx = useTranslations("priority");
  const priority = getTaskPriority(value);
  return <label className={`priority-control priority-${priority} ${className}`}>
    <span className="priority-dot" aria-hidden="true" />
    <span className="priority-visible-label">{tx(priority)}</span>
    <select aria-label={label} value={priority} onChange={event => onChange(getTaskPriority(event.target.value))}>
      {priorityOptions.map(option => <option value={option} key={option}>{tx(option)}</option>)}
    </select>
  </label>;
}

export function PriorityMarker({ value, label }: { value?: string; label: string }) {
  const tx = useTranslations("priority");
  const priority = getTaskPriority(value);
  const priorityLabel = tx(priority);
  return <span className={`priority-marker priority-${priority}`} aria-label={`${label}: ${priorityLabel}`} title={`${label}: ${priorityLabel}`} />;
}
