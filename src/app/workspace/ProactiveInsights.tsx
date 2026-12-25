"use client";

import { useEffect, useRef, useState } from "react";
import { useInterfaceText } from "../../i18n/client";
import { dateLocales } from "../../i18n/config";
import { knownPhrase } from "../../i18n/phrases";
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
  const { tx } = useInterfaceText();
  const account = props.account;
  if (account.status !== "ready" || !account.userId) return <section className="workspace-panel proactive-panel" aria-labelledby="proactive-insights-title">
    <h2 id="proactive-insights-title">{tx("insights.title")}</h2>
    <p>{account.status === "loading" ? tx("insights.verifying") : tx("insights.signInHint")}</p>
    {account.status !== "loading" && <Link href="/login?next=%2Fworkspace">{tx("common.signIn")} <ArrowRight size={13} /></Link>}
  </section>;
  return <ScopedInsights key={account.userId} {...props} ownerId={account.userId} />;
}

function ScopedInsights({ ownerId, onDiscuss, conversationLink, workspaceData }: Props & { ownerId: string }) {
  const { tx, say, locale } = useInterfaceText();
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
        draft: draft ?? (item.blocker ? tx("insights.askBlocker")
          : item.triggerType === "calendar_prepare" ? tx("insights.askEvent")
            : item.triggerType === "calendar_conflict" ? tx("insights.askConflict")
              : item.triggerType === "idea_opportunity" ? tx("insights.askIdea")
                : tx("insights.askItem")) });
    } catch { setNotice("Review the latest task snapshot before discussing it with AI Partner."); void refresh(); }
  }

  return <section className="workspace-panel proactive-panel" aria-labelledby="proactive-insights-title">
    <div className="proactive-heading"><div><span className="panel-kicker"><Sparkles size={13} /> {tx("insights.kicker")}</span>
      <h2 id="proactive-insights-title">{tx("insights.title")}</h2><p>{tx("insights.lead")}</p></div></div>
    {!view && <p role="status">{tx("insights.loading")}</p>}
    {view && !ready && (view.status === "loading"
      ? <p role="status">{tx("insights.loadingCloud")}</p>
      : <div role="alert"><p>{view.status === "corrupt" || view.status === "unsupported_version"
        ? "Workflow data cannot be read safely. The saved data has been preserved."
        : view.status === "locking_unavailable" ? "This browser cannot safely save concurrent workflow updates. Use a browser with Web Locks support."
          : view.status === "size_limit" ? "Cloud workflow storage is full for now. Nothing already saved was removed; the latest change was not confirmed."
            : "Your cloud workflow is temporarily unavailable. No browser workflow was substituted."}</p><button type="button" onClick={() => void refresh()}>{tx("common.tryAgain")}</button></div>)}
    {ready && state && <>
      {workspaceData.mode === "cloud" && [workspaceData.collections.calendarEvents, workspaceData.collections.tasks, workspaceData.collections.ideas]
        .some(collection => collection.status === "error" || collection.status === "unavailable") &&
        <p className="proactive-data-status" role="status">{tx("insights.partial")}</p>}
      {cards.length ? <div className="proactive-insight-list" aria-label={tx("insights.current")}>{cards.map(card => {
        const item = state.cases.find(entry => entry.id === card.caseId)!;
        return <InsightCard key={card.caseId} insight={card} onDiscuss={() => discuss(item)}
          onAddTask={card.trigger === "calendar_prepare" ? () => discuss(item,
            tx("insights.askTask", { title: card.title, date: card.date ? ` (${card.date})` : "" })) : undefined}
          onLater={() => void run(token => controller.dispatch(token, { type: "snooze", caseId: item.id,
            until: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString() }), "We’ll bring this insight back later today.")}
          onDismiss={() => void run(token => controller.dispatch(token, { type: "dismiss", caseId: item.id }), "Insight dismissed.")} />;
      })}</div> : <p className="proactive-empty-line">{tx("insights.none")}</p>}
      {snoozed.length > 0 && <details className="proactive-snoozed"><summary>{tx("insights.later", { count: snoozed.length })}</summary>
        <ul>{snoozed.map(item => <li key={item.id}><span>{item.sourceSnapshot.title}</span><small>{tx("insights.returns", { date: new Intl.DateTimeFormat(dateLocales[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.nextFollowUpAt!)) })}</small>
          <button type="button" disabled={busy} onClick={() => void run(token => controller.dispatch(token, { type: "dismiss", caseId: item.id }), "Insight dismissed.")}>{tx("common.dismiss")}</button></li>)}</ul>
      </details>}
      <details className="proactive-secondary">
        <summary>{tx("insights.settings")}</summary>
      <button type="button" className="proactive-connect-task" onClick={() => openReview()} disabled={busy}>{tx("insights.connectTask")}</button>
      <div className="proactive-settings">
        <label><input type="checkbox" checked={state.settings.enabled} disabled={busy} onChange={event => {
          const enabled = event.target.checked; void run(token => controller.settings(token, { enabled }), enabled ? "Proactive questions enabled." : "Proactive questions paused.");
        }} /> {tx("insights.questions")}</label>
        <label>{tx("insights.perDay")}<select aria-label={tx("insights.perDayLabel")} value={state.settings.maxQuestionsPerDay ?? 1} disabled={busy}
          onChange={event => { const maxQuestionsPerDay = Number(event.target.value); void run(token => controller.settings(token, { maxQuestionsPerDay }), "Question frequency saved."); }}>
          <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
        </select></label>
        <span className="proactive-daily-limit">{tx("insights.limits", { zone: state.settings.timeZone, count: state.settings.maxVisibleQuestions })}</span>
        <fieldset className="proactive-category-settings"><legend>{tx("insights.categories")}</legend>
          {PROACTIVE_CATEGORIES.map(category => <label key={category}><input type="checkbox" checked={(state.settings.notificationCategories ?? [...PROACTIVE_CATEGORIES]).includes(category)} disabled={busy}
            onChange={event => {
              const categories = state.settings.notificationCategories ?? [...PROACTIVE_CATEGORIES];
              const notificationCategories = event.target.checked
                ? [...categories, category]
                : categories.filter(value => value !== category);
              void run(token => controller.settings(token, { notificationCategories }), "Reminder categories saved.");
            }} /> {say(categoryLabels[category])}</label>)}
        </fieldset>
        <details><summary>{tx("insights.zone", { zone: state.settings.timeZone })}</summary><form onSubmit={event => { event.preventDefault(); if (!isTimeZone(timeZoneDraft.trim())) { setNotice("Use a valid IANA time zone, such as Europe/Berlin."); return; } void run(token => controller.settings(token, { timeZone: timeZoneDraft.trim() })); }}>
          <label>{tx("insights.zoneLabel")}<input required aria-label={tx("insights.zoneInput")} value={timeZoneDraft} placeholder={state.settings.timeZone} onChange={event => setTimeZoneDraft(event.target.value)} /></label>
          <small>{tx("insights.zoneHint")}</small><button disabled={busy || !timeZoneDraft.trim()}>{tx("insights.saveZone")}</button>
        </form></details>
      </div>
      {pilotMetrics && pilotMetrics.asked > 0 && <p className="proactive-pilot-metrics" aria-label={tx("insights.summaryLabel")}>{tx("insights.summary", { asked: pilotMetrics.asked, answered: pilotMetrics.answered, dismissed: pilotMetrics.dismissed })}</p>}
      {!state.settings.enabled && <p className="proactive-note">{tx("insights.paused")}</p>}
      {controller.canImportLocalWorkflow(view.token) && <div className="proactive-source-review" aria-label={tx("insights.localLabel")}>
        <h3>{tx("insights.localTitle")}</h3>
        <p>{tx("insights.localLead")}</p>
        {!legacyReview && <button type="button" disabled={busy} onClick={() => {
          try { setLegacyReview(controller.reviewLocalWorkflow(view.token)); setLegacyConfirmed(false); }
          catch { setLegacyReview({ status: "corrupt" }); }
        }}>{tx("insights.localReview")}</button>}
        {legacyReview?.status === "missing" && <p role="status">{tx("insights.localNone")}</p>}
        {legacyReview?.status === "corrupt" && <p role="alert">{tx("insights.localUnsafe")}</p>}
        {legacyReview?.status === "ready" && <>
          <p>{tx("insights.localSummary", { cases: legacyReview.caseCount, answers: legacyReview.answerCount, state: legacyReview.enabled ? tx("insights.on") : tx("insights.off") })}</p>
          <label className="proactive-check"><input type="checkbox" checked={legacyConfirmed} disabled={busy} onChange={event => setLegacyConfirmed(event.target.checked)} /> {tx("insights.localConfirm")}</label>
          <button type="button" disabled={busy || !legacyConfirmed} onClick={async () => {
            if (await run(token => controller.importLocalWorkflow(token, legacyReview.state, legacyConfirmed), "Browser workflow copied to your account. The browser copy is unchanged.")) {
              setLegacyReview(null); setLegacyConfirmed(false);
            }
          }}>{tx("insights.localCopy")}</button>
        </>}
      </div>}
      {reviewOpen && <div id="proactive-source-review" className="proactive-source-review" aria-label={tx("insights.ownership")}>
        <div className="proactive-review-heading"><h3>{tx("insights.connectOwn")}</h3><button type="button" onClick={() => { setReviewOpen(false); setReviews(null); }}>{tx("common.close")}</button></div>
        <p>{tx("insights.ownershipLead")}</p>
        <label className="proactive-check"><input type="checkbox" checked={acknowledged} onChange={event => { setAcknowledged(event.target.checked); setReviews(null); setOwnershipConfirmed(false); }} /> {tx("insights.ownershipConfirm")}</label>
        <button type="button" disabled={!acknowledged || busy} onClick={loadReviews}>{tx("insights.showTasks")}</button>
        {reviews && <>
          <label className="proactive-search">{tx("insights.findTask")}<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={tx("insights.searchTasks")} /></label>
          <fieldset className="proactive-source-list"><legend>{tx("insights.chooseTask")}</legend>
            {reviews.filter(review => review.record.title.toLowerCase().includes(search.toLowerCase())).slice(0, 30).map(review => <label key={review.record.id}>
              <input type="radio" name="proactive-task-review" value={review.record.id} checked={selectedId === review.record.id} disabled={review.record.status === "Done"} onChange={() => { setSelectedId(review.record.id); setOwnershipConfirmed(false); }} />
              <span><strong>{review.record.title}</strong><small>{say(review.record.status)} · {review.record.dueDate || tx("insights.noDeadline")}</small></span>
            </label>)}
            {!reviews.length && <p>{tx("insights.noTasks")}</p>}
          </fieldset>
          {selectedReview && <div className="proactive-inference" aria-label={tx("insights.snapshotLabel")}>
            <small>{tx("insights.snapshotTitle")}</small><p><strong>{selectedReview.record.title}</strong></p>
            <p>{tx("insights.snapshot", { status: say(selectedReview.record.status), due: selectedReview.record.dueDate || tx("insights.noDeadline"), priority: tx(`priority.${selectedReview.record.priority ?? "onTrack"}`) })}</p>
          </div>}
          <label className="proactive-check"><input type="checkbox" checked={ownershipConfirmed} disabled={selectedReview?.record.status !== "Open"} onChange={event => setOwnershipConfirmed(event.target.checked)} /> {tx("insights.snapshotConfirm")}</label>
          <button type="button" disabled={busy || !ownershipConfirmed || selectedReview?.record.status !== "Open"} onClick={async () => {
            const review = selectedReview;
            if (!review) return;
            const restart = state.cases.some(item => item.sourceId === selectedId && (item.workflowStatus === "resolved" || item.workflowStatus === "dismissed"));
            if (await run(token => controller.connectTask(token, review, ownershipConfirmed, restart), "Task snapshot connected. The original task is unchanged.")) { setReviewOpen(false); setReviews(null); setOwnershipConfirmed(false); }
          }}>{state.cases.some(item => item.sourceId === selectedId && (item.workflowStatus === "resolved" || item.workflowStatus === "dismissed")) ? tx("insights.confirmRestart") : tx("insights.confirmConnect")}</button>
        </>}
      </div>}
      {!view.sourceViews.length && !reviewOpen && <div className="proactive-empty"><MessageCircleQuestion size={24} /><h3>{tx("insights.connectTitle")}</h3>
        <p>{tx("insights.connectLead")}</p></div>}
      <div className="proactive-case-list">{view.sourceViews.map(source => {
        const sourceType = source.type ?? "task";
        const item = state.cases.find(entry => entry.sourceType === sourceType && entry.sourceId === source.sourceId);
        if (!item) return <article className="proactive-case" key={`${sourceType}:${source.sourceId}`}><h3>{source.title}</h3><p>{source.status === "completed" ? tx("insights.caseDone") : source.status === "current" ? tx("insights.caseConnected") : tx("insights.caseReview")}</p>{sourceType === "task" && source.status !== "completed" && <button type="button" disabled={busy} onClick={() => openReview(source.sourceId)}>{tx("insights.reviewTask")}</button>}</article>;
        const current = source.status === "current";
        const insight = view.insights.find(entry => entry.caseId === item.id);
        return <TaskCaseCard key={item.id} item={item} current={current}
          showQuestion={Boolean(insight)} priorityReasons={insight?.priorityReasons ?? []} enabled={state.settings.enabled} busy={busy} timeZone={state.settings.timeZone}
          sourceStatus={source.status} onReview={() => openReview(source.sourceId)} onDiscuss={() => discuss(item)}
          command={command => run(token => controller.dispatch(token, command))} />;
      })}</div>
      <p className="proactive-privacy">{tx("insights.footer")}</p>
      </details>
    </>}
    {notice && <p className="proactive-notice" role="status">{say(notice)}</p>}
  </section>;
}

export function TaskCaseCard({ item, current, showQuestion, priorityReasons = [], enabled, busy, timeZone, sourceStatus, onReview, onDiscuss, command }: {
  item: ProactiveCase; current: boolean; showQuestion: boolean; priorityReasons: string[]; enabled: boolean; busy: boolean; timeZone: string;
  sourceStatus: string; onReview: () => void; onDiscuss: () => void; command: (command: WorkflowCommand) => Promise<boolean>;
}) {
  const { tx, say, locale } = useInterfaceText();
  const [draft, setDraft] = useState<{ questionId: string; text: string }>({ questionId: "", text: "" });
  const answer = draft.questionId === item.currentQuestion?.id ? draft.text : "";
  const [followUp, setFollowUp] = useState("");
  const [timeError, setTimeError] = useState("");
  const closed = item.workflowStatus === "dismissed" || item.workflowStatus === "resolved";
  return <article className="proactive-case">
    <div className="proactive-case-meta"><span>{tx("common.partner")}</span><small>{say(statusText[item.workflowStatus])}</small></div>
    <h3><Link href={item.sourceType === "calendar" ? "/?view=calendar" : item.sourceType === "conversation" ? "/home" : "/?view=todos"}>{item.sourceSnapshot.title}</Link></h3><p className="proactive-reason">{say(item.triggerReason)}</p>
    {showQuestion && priorityReasons.length > 0 && <small className="proactive-priority-reasons">{tx("insights.because", { reasons: priorityReasons.map(reason => say(reason)).join(" · ") })}</small>}
    {!current && !closed && <div className="proactive-review-required" role="status"><p>{sourceStatus === "completed" ? "This item is complete. Follow-up has stopped."
      : sourceStatus === "missing" ? "The linked item is no longer available. Follow-up is paused."
      : sourceStatus === "unavailable" ? "The linked item cannot be read safely. Follow-up is paused."
      : "The linked item changed. Questions are paused until it is reviewed."}</p>{item.sourceType === "task" && <button type="button" disabled={busy} onClick={onReview}>{tx("insights.review")}</button>}</div>}
    {current && showQuestion && enabled && item.currentQuestion && <>
      <p className="proactive-question">{say(item.currentQuestion.text)}</p>
      <div className="proactive-quick-answers" role="group" aria-label={tx("insights.quickAnswers")}>
        {quickAnswers(item.triggerType).map(option => <button key={option.text} type="button" disabled={busy}
          onClick={() => void command({ type: "answer", caseId: item.id, questionId: item.currentQuestion!.id, text: option.text })}>{say(option.label)}</button>)}
      </div>
      {draft.text && draft.questionId !== item.currentQuestion.id && <details><summary>{tx("insights.draftFound")}</summary><p>{draft.text}</p><button type="button" onClick={() => setDraft({ questionId: item.currentQuestion!.id, text: draft.text })}>{tx("insights.useDraft")}</button></details>}
      <form onSubmit={async event => { event.preventDefault(); if (item.currentQuestion && await command({ type: "answer", caseId: item.id, questionId: item.currentQuestion.id, text: answer })) setDraft({ questionId: "", text: "" }); }}>
        <label>{tx("insights.yourAnswer")}<textarea value={answer} rows={3} maxLength={4000} disabled={busy} onChange={event => setDraft({ questionId: item.currentQuestion!.id, text: event.target.value })} /></label>
        <button disabled={busy || !answer.trim()}>{tx("insights.saveAnswer")}</button>
      </form>
      {item.blocker && <div className="proactive-actions"><button type="button" disabled={busy} onClick={() => void command({ type: "followup_result", caseId: item.id, questionId: item.currentQuestion!.id, outcome: "received" })}>{tx("insights.blockerCleared")}</button>
        <button type="button" disabled={busy} onClick={() => void command({ type: "followup_result", caseId: item.id, questionId: item.currentQuestion!.id, outcome: "still_waiting" })}>{tx("insights.stillWaiting")}</button></div>}
    </>}
    {current && item.workflowStatus === "answered" && <div className="proactive-answer-stage">
      <p><strong>{tx("insights.lastAnswer")}</strong><br />{knownPhrase(item.memory.answers.at(-1)?.text ?? "", locale)}</p>
      {item.memory.inferences.filter(inference => inference.status === "unconfirmed").map(inference => <div className="proactive-inference" key={inference.id}>
        <small>{tx("insights.unconfirmed", { source: inference.derivedBy === "ai" ? tx("insights.byAi") : tx("insights.byRule") })}</small><p>{knownPhrase(inference.text, locale)}</p>
        <div className="proactive-actions"><button type="button" disabled={busy} onClick={() => void command({ type: "confirm_inference", caseId: item.id, inferenceId: inference.id })}>{tx("insights.confirmFact")}</button>
          <button type="button" disabled={busy} onClick={() => void command({ type: "reject_inference", caseId: item.id, inferenceId: inference.id })}>{tx("insights.notCorrect")}</button></div>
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
        <label>{tx("insights.followUpAt", { zone: timeZone })}<input type="datetime-local" value={followUp} required onChange={event => setFollowUp(event.target.value)} disabled={busy} /></label>
        <button disabled={busy || !followUp}>{tx("insights.schedule")}</button>
        {timeError && <p role="alert">{say(timeError)}</p>}
      </form>
    </div>}
    {item.nextFollowUpAt && <p className="proactive-next"><Clock3 size={13} /> {formatWorkflowTime(item.nextFollowUpAt, timeZone, dateLocales[locale])} · {timeZone}</p>}
    {current && !closed && <div className="proactive-actions">
      <button type="button" disabled={busy} onClick={onDiscuss}>{tx("insights.discuss")} <ArrowRight size={12} /></button>
      <button type="button" disabled={busy} onClick={() => void command({ type: "snooze", caseId: item.id, until: new Date(Date.now() + 3_600_000).toISOString() })}>{tx("insights.snooze")}</button>
      <button type="button" disabled={busy} onClick={() => void command({ type: "dismiss", caseId: item.id })}>{tx("insights.dismissQuestion")}</button>
    </div>}
    {closed && current && item.sourceType === "task" && <button type="button" disabled={busy} onClick={onReview}>{tx("insights.restart")}</button>}
    {item.memory.answers.length > 0 && <details className="proactive-history"><summary>{tx("insights.record", { count: item.memory.answers.length })}</summary>
      {item.memory.answers.slice(-5).map(reply => <p key={reply.id}><small>{formatWorkflowTime(reply.answeredAt, timeZone, dateLocales[locale])}</small><br />{knownPhrase(reply.text, locale)}</p>)}
      {item.memory.confirmedFacts.length > 0 && <><strong>{tx("insights.facts")}</strong><ul>{item.memory.confirmedFacts.slice(-5).map(fact => <li key={fact.id}>{knownPhrase(fact.text, locale)} <small>({formatWorkflowTime(fact.confirmedAt, timeZone, dateLocales[locale])})</small></li>)}</ul></>}
    </details>}
  </article>;
}
