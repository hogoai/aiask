"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Clock3, MessageCircleQuestion, Sparkles } from "lucide-react";
import { PROACTIVE_CATEGORIES, type ProactiveCategory, type ProactiveCase, type TriggerType, type WorkflowCommand } from "../../lib/proactive/contracts";
import type { WorkflowAccountScope } from "../../lib/proactive/storage";
import type { LegacyWorkflowReview } from "../../lib/proactive/controller";
import type { TaskReview } from "../../lib/proactive/sources";
import { workflowSuggestion } from "../../lib/proactive/interfaces";
import { selectInsightCards, selectSnoozedCases } from "../../lib/proactive/presentation";
import InsightCard from "./InsightCard";
import { type WorkflowCoachRequest, type WorkflowConversationLink } from "../../lib/proactive/coach";
import { formatWorkflowTime, localFollowUpInstant } from "../../lib/proactive/time";
import { isTimeZone } from "../../lib/proactive/rules";
import type { UnifiedWorkspaceData } from "../../lib/workspace/unified-data";
import { useProactiveController } from "./useProactiveController";
import "./proactive-insights.css";

type Props = {
  account: WorkflowAccountScope;
  workspaceData: UnifiedWorkspaceData;
  onDiscuss: (request: WorkflowCoachRequest) => void;
  conversationLink: WorkflowConversationLink | null;
};
const statusText: Record<ProactiveCase["workflowStatus"], string> = {
  pending: "Queued", waiting_for_answer: "Waiting for your answer", answered: "Answer saved",
  waiting_for_followup: "Follow-up scheduled", snoozed: "Snoozed", dismissed: "Follow-up dismissed", resolved: "Follow-up resolved",
};
const categoryLabels: Record<ProactiveCategory, string> = {
  deadlines: "Task deadlines and next steps",
  calendar: "Calendar preparation and conflicts",
  followups: "Agreed follow-ups",
};

function quickAnswers(trigger: TriggerType) {
  if (trigger === "task_needs_clarification" || trigger === "task_deadline_near") return [
    { label: "On track", text: "This is on track." },
    { label: "Something is blocking me", text: "Something is blocking me." },
    { label: "I need help with the next step", text: "I need help with the next step." },
  ];
  if (trigger === "calendar_prepare") return [
    { label: "Ready", text: "The preparations are ready." },
    { label: "I need to prepare", text: "I still need to prepare." },
    { label: "Something is outstanding", text: "Something is still outstanding." },
  ];
  if (trigger === "calendar_review") return [
    { label: "No follow-up needed", text: "This went well; no follow-up is needed." },
    { label: "Follow-up needed", text: "I have a follow-up to take." },
    { label: "I need time to review", text: "I need time to review this event." },
  ];
  if (trigger === "blocker_followup" || trigger === "followup_due") return [
    { label: "Still waiting", text: "I am still waiting." },
    { label: "There has been progress", text: "There has been some progress." },
    { label: "I need help", text: "I need help with the next step." },
  ];
  if (trigger === "source_updated") return [
    { label: "Still relevant", text: "The earlier question is still relevant." },
    { label: "The next step changed", text: "The next step has changed." },
    { label: "I need to revisit this", text: "I need to revisit this later." },
  ];
  return [
    { label: "I have a next step", text: "I have a next step." },
    { label: "I need help", text: "I need help working out the next step." },
    { label: "No longer relevant", text: "This is no longer relevant." },
  ];
}

export default function ProactiveInsights(props: Props) {
  const account = props.account;
  if (account.status !== "ready" || !account.userId) return <section className="workspace-panel proactive-panel" aria-labelledby="proactive-insights-title">
    <h2 id="proactive-insights-title">Proactive Insights</h2>
    <p>{account.status === "loading" ? "Verifying your account..." : "Sign in to connect Calendar, To-do, or AI Partner conversations to private follow-ups."}</p>
    {account.status !== "loading" && <Link href="/login?next=%2Fworkspace">Sign in <ArrowRight size={13} /></Link>}
  </section>;
  return <ScopedInsights key={account.userId} {...props} ownerId={account.userId} />;
}

function ScopedInsights({ ownerId, onDiscuss, conversationLink, workspaceData }: Props & { ownerId: string }) {
  const { controller, view, busy, notice, setNotice, run, refresh } = useProactiveController(ownerId, workspaceData);
  const processedConversationLink = useRef<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reviews, setReviews] = useState<TaskReview[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false);
  const [search, setSearch] = useState("");
  const [timeZoneDraft, setTimeZoneDraft] = useState("");
  const [legacyReview, setLegacyReview] = useState<LegacyWorkflowReview | null>(null);
  const [legacyConfirmed, setLegacyConfirmed] = useState(false);
  const ready = view?.status === "ready";
  const state = ready ? view.state : null;
  const now = new Date();
  const cards = state && ready ? selectInsightCards(state, view.sourceViews, now) : [];
  const snoozed = state && ready ? selectSnoozedCases(state, view.sourceViews, now) : [];
  const selectedReview = reviews?.find(review => review.record.id === selectedId);
  const pilotMetrics = state ? {
    asked: state.cases.reduce((count, item) => count + item.memory.questions.length, 0),
    answered: state.cases.reduce((count, item) => count + item.memory.answers.length, 0),
    dismissed: state.cases.reduce((count, item) => count + item.memory.history.filter(entry => entry.event === "user_dismissed").length, 0),
  } : null;
  useEffect(() => {
    if (conversationLink?.ownerId !== ownerId || view?.status !== "ready") return;
    const linkKey = `${conversationLink.caseId}:${conversationLink.conversationId}`;
    if (processedConversationLink.current === linkKey) return;
    const before = controller.snapshot();
    if (before.status !== "ready") return;
    let active = true;
    processedConversationLink.current = linkKey;
    void controller.dispatch(before.token, { type: "link_conversation", caseId: conversationLink.caseId, conversationId: conversationLink.conversationId }).then(result => {
      if (!active) return;
      if (result.status === "ready") { setNotice("AI Partner conversation linked."); void refresh(); }
      else { processedConversationLink.current = null; setNotice("AI Partner conversation could not be linked. Reload the latest workflow and try again."); void refresh(); }
    }).catch(() => {
      if (active) { processedConversationLink.current = null; setNotice("AI Partner conversation could not be linked. Reload the latest workflow and try again."); }
    });
    return () => { active = false; };
  }, [conversationLink, controller, ownerId, refresh, setNotice, view?.status]);

  function openReview(id = "") {
    setReviewOpen(true); setSelectedId(id); setReviews(null); setOwnershipConfirmed(false); setSearch("");
    window.requestAnimationFrame(() => document.getElementById("proactive-source-review")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
  function loadReviews() {
    if (view?.status !== "ready") return;
    setOwnershipConfirmed(false);
    try { setReviews([...controller.reviewCloudTasks(view.token), ...controller.reviewTasks(view.token, acknowledged)]); setNotice(""); }
    catch { setNotice("Browser tasks could not be read. No data was imported or changed."); }
  }
  function discuss(item: ProactiveCase, draft?: string) {
    if (view?.status !== "ready") return;
    try {
      onDiscuss({ requestId: crypto.randomUUID(), ownerId, handoff: controller.coachHandoff(view.token, item.id),
        draft: draft ?? (item.blocker ? "Help me list the questions to clarify this blocker and choose a next step."
          : item.triggerType === "calendar_prepare" ? "Help me prepare for this Calendar event. Suggest any useful task or reminder, but wait for my confirmation before saving anything."
            : item.triggerType === "calendar_conflict" ? "Help me review these overlapping Calendar events and suggest a practical next step."
              : item.triggerType === "idea_opportunity" ? "Help me develop this in-progress idea into one practical next step."
                : "Help me review this item and work out a practical next step.") });
    } catch { setNotice("Review the latest task snapshot before discussing it with AI Partner."); void refresh(); }
  }

  return <section className="workspace-panel proactive-panel" aria-labelledby="proactive-insights-title">
    <div className="proactive-heading"><div><span className="panel-kicker"><Sparkles size={13} /> YOUR AI PARTNER, FOLLOWING THROUGH</span>
      <h2 id="proactive-insights-title">Proactive Insights</h2><p>Useful issues, preparation and follow-up from your workspace.</p></div></div>
    {!view && <p role="status">Loading your workflow...</p>}
    {view && !ready && (view.status === "loading"
      ? <p role="status">Loading your signed-in cloud workflow…</p>
      : <div role="alert"><p>{view.status === "corrupt" || view.status === "unsupported_version"
        ? "Workflow data cannot be read safely. The saved data has been preserved."
        : view.status === "locking_unavailable" ? "This browser cannot safely save concurrent workflow updates. Use a browser with Web Locks support."
          : view.status === "size_limit" ? "Cloud workflow storage is full for now. Nothing already saved was removed; the latest change was not confirmed."
            : "Your cloud workflow is temporarily unavailable. No browser workflow was substituted."}</p><button type="button" onClick={() => void refresh()}>Try again</button></div>)}
    {ready && state && <>
      {workspaceData.mode === "cloud" && [workspaceData.collections.calendarEvents, workspaceData.collections.tasks, workspaceData.collections.ideas]
        .some(collection => collection.status === "error" || collection.status === "unavailable") &&
        <p className="proactive-data-status" role="status">Some workspace records could not be refreshed. Insights from those sources are paused.</p>}
      {cards.length ? <div className="proactive-insight-list" aria-label="Current insights">{cards.map(card => {
        const item = state.cases.find(entry => entry.id === card.caseId)!;
        return <InsightCard key={card.caseId} insight={card} onDiscuss={() => discuss(item)}
          onAddTask={card.trigger === "calendar_prepare" ? () => discuss(item,
            `Suggest one preparation task for “${card.title}”${card.date ? ` on ${card.date}` : ""}. Show it for my confirmation before saving.`) : undefined}
          onLater={() => void run(token => controller.dispatch(token, { type: "snooze", caseId: item.id,
            until: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString() }), "We’ll bring this insight back later today.")}
          onDismiss={() => void run(token => controller.dispatch(token, { type: "dismiss", caseId: item.id }), "Insight dismissed.")} />;
      })}</div> : <p className="proactive-empty-line">No new insights right now.</p>}
      {snoozed.length > 0 && <details className="proactive-snoozed"><summary>Later ({snoozed.length})</summary>
        <ul>{snoozed.map(item => <li key={item.id}><span>{item.sourceSnapshot.title}</span><small>Returns {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.nextFollowUpAt!))}</small>
          <button type="button" disabled={busy} onClick={() => void run(token => controller.dispatch(token, { type: "dismiss", caseId: item.id }), "Insight dismissed.")}>Dismiss</button></li>)}</ul>
      </details>}
      <details className="proactive-secondary">
        <summary>Follow-up history and settings</summary>
      <button type="button" className="proactive-connect-task" onClick={() => openReview()} disabled={busy}>Connect a task for manual follow-up</button>
      <div className="proactive-settings">
        <label><input type="checkbox" checked={state.settings.enabled} disabled={busy} onChange={event => {
          const enabled = event.target.checked; void run(token => controller.settings(token, { enabled }), enabled ? "Proactive questions enabled." : "Proactive questions paused.");
        }} /> Proactive questions</label>
        <label>New questions per day<select aria-label="New proactive questions per day" value={state.settings.maxQuestionsPerDay ?? 1} disabled={busy}
          onChange={event => { const maxQuestionsPerDay = Number(event.target.value); void run(token => controller.settings(token, { maxQuestionsPerDay }), "Question frequency saved."); }}>
          <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
        </select></label>
        <span className="proactive-daily-limit">New-question limits use the UTC calendar day for consistent cross-device enforcement. Reminder scheduling uses {state.settings.timeZone}; at most {state.settings.maxVisibleQuestions} questions can be open at once.</span>
        <fieldset className="proactive-category-settings"><legend>Insight categories</legend>
          {PROACTIVE_CATEGORIES.map(category => <label key={category}><input type="checkbox" checked={(state.settings.notificationCategories ?? [...PROACTIVE_CATEGORIES]).includes(category)} disabled={busy}
            onChange={event => {
              const categories = state.settings.notificationCategories ?? [...PROACTIVE_CATEGORIES];
              const notificationCategories = event.target.checked
                ? [...categories, category]
                : categories.filter(value => value !== category);
              void run(token => controller.settings(token, { notificationCategories }), "Reminder categories saved.");
            }} /> {categoryLabels[category]}</label>)}
        </fieldset>
        <details><summary>Time zone: {state.settings.timeZone}</summary><form onSubmit={event => { event.preventDefault(); if (!isTimeZone(timeZoneDraft.trim())) { setNotice("Use a valid IANA time zone, such as Europe/Berlin."); return; } void run(token => controller.settings(token, { timeZone: timeZoneDraft.trim() })); }}>
          <label>Time zone<input required aria-label="Workflow time zone" value={timeZoneDraft} placeholder={state.settings.timeZone} onChange={event => setTimeZoneDraft(event.target.value)} /></label>
          <small>Use an IANA name, such as Europe/Berlin.</small><button disabled={busy || !timeZoneDraft.trim()}>Save time zone</button>
        </form></details>
      </div>
      {pilotMetrics && pilotMetrics.asked > 0 && <p className="proactive-pilot-metrics" aria-label="Cloud workflow summary">Your workflow · {pilotMetrics.asked} questions · {pilotMetrics.answered} answered · {pilotMetrics.dismissed} dismissed</p>}
      {!state.settings.enabled && <p className="proactive-note">Questions are paused. Your answers and follow-up times are preserved.</p>}
      {controller.canImportLocalWorkflow(view.token) && <div className="proactive-source-review" aria-label="Review browser-only workflow data">
        <h3>Browser-only workflow data</h3>
        <p>Saved workflow history from this browser is not imported automatically. Review it and confirm before copying it to your signed-in account. The browser copy will remain unchanged.</p>
        {!legacyReview && <button type="button" disabled={busy} onClick={() => {
          try { setLegacyReview(controller.reviewLocalWorkflow(view.token)); setLegacyConfirmed(false); }
          catch { setLegacyReview({ status: "corrupt" }); }
        }}>Review browser workflow</button>}
        {legacyReview?.status === "missing" && <p role="status">No older browser workflow was found for this account.</p>}
        {legacyReview?.status === "corrupt" && <p role="alert">The browser copy could not be read safely. It has not been changed or imported.</p>}
        {legacyReview?.status === "ready" && <>
          <p>Review summary: {legacyReview.caseCount} follow-ups and {legacyReview.answerCount} saved answers. Proactive questions are {legacyReview.enabled ? "enabled" : "paused"} in that copy.</p>
          <label className="proactive-check"><input type="checkbox" checked={legacyConfirmed} disabled={busy} onChange={event => setLegacyConfirmed(event.target.checked)} /> I confirm this browser workflow belongs to me and want to copy it to my signed-in account.</label>
          <button type="button" disabled={busy || !legacyConfirmed} onClick={async () => {
            if (await run(token => controller.importLocalWorkflow(token, legacyReview.state, legacyConfirmed), "Browser workflow copied to your account. The browser copy is unchanged.")) {
              setLegacyReview(null); setLegacyConfirmed(false);
            }
          }}>Copy reviewed workflow to cloud</button>
        </>}
      </div>}
      {reviewOpen && <div id="proactive-source-review" className="proactive-source-review" aria-label="Review task ownership">
        <div className="proactive-review-heading"><h3>Connect a task you own</h3><button type="button" onClick={() => { setReviewOpen(false); setReviews(null); }}>Close</button></div>
        <p>Browser-stored tasks can be shared across accounts on this device. Nothing is automatically assigned to you. Review a task and confirm that it belongs to you before connecting its snapshot.</p>
        <label className="proactive-check"><input type="checkbox" checked={acknowledged} onChange={event => { setAcknowledged(event.target.checked); setReviews(null); setOwnershipConfirmed(false); }} /> I understand and want to review this browser&apos;s tasks.</label>
        <button type="button" disabled={!acknowledged || busy} onClick={loadReviews}>Show tasks for review</button>
        {reviews && <>
          <label className="proactive-search">Find a task<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search browser tasks" /></label>
          <fieldset className="proactive-source-list"><legend>Choose one task</legend>
            {reviews.filter(review => review.record.title.toLowerCase().includes(search.toLowerCase())).slice(0, 30).map(review => <label key={review.record.id}>
              <input type="radio" name="proactive-task-review" value={review.record.id} checked={selectedId === review.record.id} disabled={review.record.status === "Done"} onChange={() => { setSelectedId(review.record.id); setOwnershipConfirmed(false); }} />
              <span><strong>{review.record.title}</strong><small>{review.record.status} · {review.record.dueDate || "No deadline"}</small></span>
            </label>)}
            {!reviews.length && <p>No tasks are stored in this browser. Add one in To-do first.</p>}
          </fieldset>
          {selectedReview && <div className="proactive-inference" aria-label="Selected task snapshot">
            <small>Selected snapshot to approve</small><p><strong>{selectedReview.record.title}</strong></p>
            <p>{selectedReview.record.status} · Due: {selectedReview.record.dueDate || "No deadline"} · Priority: {selectedReview.record.priority ?? "onTrack"}</p>
          </div>}
          <label className="proactive-check"><input type="checkbox" checked={ownershipConfirmed} disabled={selectedReview?.record.status !== "Open"} onChange={event => setOwnershipConfirmed(event.target.checked)} /> This selected task belongs to me. Connect this exact snapshot for follow-up.</label>
          <button type="button" disabled={busy || !ownershipConfirmed || selectedReview?.record.status !== "Open"} onClick={async () => {
            const review = selectedReview;
            if (!review) return;
            const restart = state.cases.some(item => item.sourceId === selectedId && (item.workflowStatus === "resolved" || item.workflowStatus === "dismissed"));
            if (await run(token => controller.connectTask(token, review, ownershipConfirmed, restart), "Task snapshot connected. The original task is unchanged.")) { setReviewOpen(false); setReviews(null); setOwnershipConfirmed(false); }
          }}>{state.cases.some(item => item.sourceId === selectedId && (item.workflowStatus === "resolved" || item.workflowStatus === "dismissed")) ? "Confirm and restart check-in" : "Confirm and connect task"}</button>
        </>}
      </div>}
      {!view.sourceViews.length && !reviewOpen && <div className="proactive-empty"><MessageCircleQuestion size={24} /><h3>Connect a plan or AI Partner conversation.</h3>
        <p>Link a Calendar event, review a To-do you own, or connect a saved AI Partner conversation. Your AI Partner can clarify next steps and check in at a time you choose.</p></div>}
      <div className="proactive-case-list">{view.sourceViews.map(source => {
        const sourceType = source.type ?? "task";
        const item = state.cases.find(entry => entry.sourceType === sourceType && entry.sourceId === source.sourceId);
        if (!item) return <article className="proactive-case" key={`${sourceType}:${source.sourceId}`}><h3>{source.title}</h3><p>{source.status === "completed" ? "This item is complete. No follow-up is needed." : source.status === "current" ? "Connected. Your AI Partner will check in when a useful trigger arrives." : "Review this source before starting a check-in."}</p>{sourceType === "task" && source.status !== "completed" && <button type="button" disabled={busy} onClick={() => openReview(source.sourceId)}>Review task for a check-in</button>}</article>;
        const current = source.status === "current";
        const insight = view.insights.find(entry => entry.caseId === item.id);
        return <TaskCaseCard key={item.id} item={item} current={current}
          showQuestion={Boolean(insight)} priorityReasons={insight?.priorityReasons ?? []} enabled={state.settings.enabled} busy={busy} timeZone={state.settings.timeZone}
          sourceStatus={source.status} onReview={() => openReview(source.sourceId)} onDiscuss={() => discuss(item)}
          command={command => run(token => controller.dispatch(token, command))} />;
      })}</div>
      <p className="proactive-privacy">Workflow answers and preferences are saved to your signed-in account. Any older browser workflow stays separate unless you review and explicitly copy it; the browser copy is retained. Changed task details need review. Follow-up is checked when the app opens or is active; no background notifications or external actions are sent.</p>
      </details>
    </>}
    {notice && <p className="proactive-notice" role="status">{notice}</p>}
  </section>;
}

export function TaskCaseCard({ item, current, showQuestion, priorityReasons = [], enabled, busy, timeZone, sourceStatus, onReview, onDiscuss, command }: {
  item: ProactiveCase; current: boolean; showQuestion: boolean; priorityReasons: string[]; enabled: boolean; busy: boolean; timeZone: string;
  sourceStatus: string; onReview: () => void; onDiscuss: () => void; command: (command: WorkflowCommand) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ questionId: string; text: string }>({ questionId: "", text: "" });
  const answer = draft.questionId === item.currentQuestion?.id ? draft.text : "";
  const [followUp, setFollowUp] = useState("");
  const [timeError, setTimeError] = useState("");
  const closed = item.workflowStatus === "dismissed" || item.workflowStatus === "resolved";
  return <article className="proactive-case">
    <div className="proactive-case-meta"><span>AI Partner</span><small>{statusText[item.workflowStatus]}</small></div>
    <h3><Link href={item.sourceType === "calendar" ? "/?view=calendar" : item.sourceType === "conversation" ? "/partners" : "/?view=todos"}>{item.sourceSnapshot.title}</Link></h3><p className="proactive-reason">{item.triggerReason}</p>
    {showQuestion && priorityReasons.length > 0 && <small className="proactive-priority-reasons">Prioritized because: {priorityReasons.join(" · ")}</small>}
    {!current && !closed && <div className="proactive-review-required" role="status"><p>{sourceStatus === "completed" ? "This item is complete. Follow-up has stopped."
      : sourceStatus === "missing" ? "The linked item is no longer available. Follow-up is paused."
      : sourceStatus === "unavailable" ? "The linked item cannot be read safely. Follow-up is paused."
      : "The linked item changed. Questions are paused until it is reviewed."}</p>{item.sourceType === "task" && <button type="button" disabled={busy} onClick={onReview}>Review task</button>}</div>}
    {current && showQuestion && enabled && item.currentQuestion && <>
      <p className="proactive-question">{item.currentQuestion.text}</p>
      <div className="proactive-quick-answers" role="group" aria-label="Quick answers">
        {quickAnswers(item.triggerType).map(option => <button key={option.text} type="button" disabled={busy}
          onClick={() => void command({ type: "answer", caseId: item.id, questionId: item.currentQuestion!.id, text: option.text })}>{option.label}</button>)}
      </div>
      {draft.text && draft.questionId !== item.currentQuestion.id && <details><summary>An unsent draft from an earlier question is available</summary><p>{draft.text}</p><button type="button" onClick={() => setDraft({ questionId: item.currentQuestion!.id, text: draft.text })}>Use this draft after reviewing the question</button></details>}
      <form onSubmit={async event => { event.preventDefault(); if (item.currentQuestion && await command({ type: "answer", caseId: item.id, questionId: item.currentQuestion.id, text: answer })) setDraft({ questionId: "", text: "" }); }}>
        <label>Your answer<textarea value={answer} rows={3} maxLength={4000} disabled={busy} onChange={event => setDraft({ questionId: item.currentQuestion!.id, text: event.target.value })} /></label>
        <button disabled={busy || !answer.trim()}>Save answer</button>
      </form>
      {item.blocker && <div className="proactive-actions"><button type="button" disabled={busy} onClick={() => void command({ type: "followup_result", caseId: item.id, questionId: item.currentQuestion!.id, outcome: "received" })}>The blocker is cleared</button>
        <button type="button" disabled={busy} onClick={() => void command({ type: "followup_result", caseId: item.id, questionId: item.currentQuestion!.id, outcome: "still_waiting" })}>Still waiting</button></div>}
    </>}
    {current && item.workflowStatus === "answered" && <div className="proactive-answer-stage">
      <p><strong>Your last answer</strong><br />{item.memory.answers.at(-1)?.text}</p>
      {item.memory.inferences.filter(inference => inference.status === "unconfirmed").map(inference => <div className="proactive-inference" key={inference.id}>
        <small>Unconfirmed {inference.derivedBy === "ai" ? "AI interpretation" : "rule-based interpretation"}</small><p>{inference.text}</p>
        <div className="proactive-actions"><button type="button" disabled={busy} onClick={() => void command({ type: "confirm_inference", caseId: item.id, inferenceId: inference.id })}>Confirm this fact</button>
          <button type="button" disabled={busy} onClick={() => void command({ type: "reject_inference", caseId: item.id, inferenceId: inference.id })}>That is not correct</button></div>
      </div>)}
      {workflowSuggestion(item) && <p>{workflowSuggestion(item)}</p>}
      <form onSubmit={event => {
        event.preventDefault();
        try {
          const at = localFollowUpInstant(followUp, timeZone);
          if (Date.parse(at) <= Date.now()) { setTimeError("Choose a future follow-up time."); return; }
          setTimeError(""); void command({ type: "schedule_followup", caseId: item.id, at });
        } catch (error) { setTimeError(error instanceof Error && error.message === "ambiguous_local_time" ? "This time occurs twice when clocks change. Choose another local time." : "This local time is invalid or does not exist when clocks change. Choose another time."); }
      }}>
        <label>Follow up at ({timeZone})<input type="datetime-local" value={followUp} required onChange={event => setFollowUp(event.target.value)} disabled={busy} /></label>
        <button disabled={busy || !followUp}>Schedule follow-up</button>
        {timeError && <p role="alert">{timeError}</p>}
      </form>
    </div>}
    {item.nextFollowUpAt && <p className="proactive-next"><Clock3 size={13} /> {formatWorkflowTime(item.nextFollowUpAt, timeZone)} · {timeZone}</p>}
    {current && !closed && <div className="proactive-actions">
      <button type="button" disabled={busy} onClick={onDiscuss}>Discuss with AI Partner <ArrowRight size={12} /></button>
      <button type="button" disabled={busy} onClick={() => void command({ type: "snooze", caseId: item.id, until: new Date(Date.now() + 3_600_000).toISOString() })}>Snooze 1 hour</button>
      <button type="button" disabled={busy} onClick={() => void command({ type: "dismiss", caseId: item.id })}>Dismiss this question</button>
    </div>}
    {closed && current && item.sourceType === "task" && <button type="button" disabled={busy} onClick={onReview}>Review task to start another check-in</button>}
    {item.memory.answers.length > 0 && <details className="proactive-history"><summary>Follow-up record ({item.memory.answers.length} replies)</summary>
      {item.memory.answers.slice(-5).map(reply => <p key={reply.id}><small>{formatWorkflowTime(reply.answeredAt, timeZone)}</small><br />{reply.text}</p>)}
      {item.memory.confirmedFacts.length > 0 && <><strong>User-confirmed facts</strong><ul>{item.memory.confirmedFacts.slice(-5).map(fact => <li key={fact.id}>{fact.text} <small>({formatWorkflowTime(fact.confirmedAt, timeZone)})</small></li>)}</ul></>}
    </details>}
  </article>;
}
