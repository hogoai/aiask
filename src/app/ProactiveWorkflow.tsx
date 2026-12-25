"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, CalendarDays, Check, CheckCheck, Clock3, FileText, ListTodo, RotateCcw, Sparkles } from "lucide-react";
import "./workflow.css";

type Step = 0 | 1 | 2;
type Answer = "drawings" | "ready" | "custom";
type Action = "draft" | "later" | "checklist";
type Outcome = "received" | "waiting";

const checklistItems = ["lineItems", "prices", "delivery"] as const;
type CheckIn = "tomorrow" | "nextWeek";

export default function ProactiveWorkflow({ workspaceUrl }: { workspaceUrl: string }) {
  const t = useTranslations("simple");
  const labels = useTranslations("landing");
  const steps = [t("requirements"), t("choose"), t("followAction")];
  const [step, setStep] = useState<Step>(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [blocker, setBlocker] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [customAnswer, setCustomAnswer] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const [message, setMessage] = useState("");
  const [checkIn, setCheckIn] = useState<CheckIn>("tomorrow");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [checkedItems, setCheckedItems] = useState<string[]>([]);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const view = `${step}:${outcome}`;
  const previousView = useRef(view);
  const ready = answer === "ready" || outcome === "received";
  const partner = t("partner");
  // Inside a sentence only the first letter changes: German nouns keep their capital.
  const checkInTime = t(checkIn).charAt(0).toLowerCase() + t(checkIn).slice(1);
  const canContinue = action !== null && (action !== "draft" || Boolean(message.trim()));
  const hasPlan = answer !== null && canContinue;

  useEffect(() => {
    if (previousView.current !== view) questionRef.current?.focus();
    previousView.current = view;
  }, [view]);

  function restart() {
    setStep(0);
    setAnswer(null);
    setBlocker("");
    setCustomOpen(false);
    setCustomAnswer("");
    setAction(null);
    setMessage("");
    setCheckIn("tomorrow");
    setOutcome(null);
    setCheckedItems([]);
  }

  function recordAnswer(value: Answer, detail = "") {
    setAnswer(value);
    setBlocker(detail);
    setCustomOpen(false);
    setAction(null);
    setMessage("");
    setOutcome(null);
    setCheckedItems([]);
    setCheckIn("tomorrow");
    setStep(1);
  }

  function chooseAction(value: Action) {
    setAction(value);
    setOutcome(null);
    if (value === "draft" && !message) {
      setMessage(answer === "drawings"
        ? t("hi")
        : t("greet", { blocker }));
    }
  }

  function checklist() {
    return <div className="lp-workflow-checklist">
      {checklistItems.map(item => <label key={item}>
        <input type="checkbox" checked={checkedItems.includes(item)} onChange={event => {
          setCheckedItems(items => event.target.checked ? [...items, item] : items.filter(checked => checked !== item));
        }} />
        <span>{t(item)}</span>
      </label>)}
      <p>{t("checked", { count: checkedItems.length, total: checklistItems.length })}</p>
    </div>;
  }

  const taskStatus = answer === null ? t("quick") : ready ? t("readyNext") : t("waitInfo");
  const nextStep = outcome === "received" || action === "checklist"
    ? t("reviewQuote")
    : action === "draft" ? t("missingFollow") : action === "later" ? t("checkTime", { time: checkInTime }) : null;

  return <div className="lp-demo lp-workflow-demo">
    <div className="lp-workflow-header">
      <div className="lp-workflow-heading"><span className="lp-workflow-mark"><Sparkles size={19} aria-hidden="true" /></span><div><strong>{t("see")}</strong><small>{t("example")}</small></div></div>
      <button type="button" className="lp-workflow-reset" onClick={restart}><RotateCcw size={14} aria-hidden="true" />{t("reset")}</button>
    </div>

    <ol className="lp-workflow-steps" aria-label={labels("exampleWorkflow")}>
      {steps.map((label, index) => {
        const available = index === 0 || (index === 1 && answer !== null) || (index === 2 && hasPlan);
        return <li key={label}>
          <button type="button" disabled={!available} aria-current={step === index ? "step" : undefined} onClick={() => {
            setCustomOpen(false);
            if (index < 2) setOutcome(null);
            setStep(index as Step);
          }}>
            <span className={index < step ? "is-complete" : ""}>{index < step ? <Check size={14} aria-hidden="true" /> : index + 1}</span>
            {label}
          </button>
        </li>;
      })}
    </ol>

    <div className="lp-workflow-layout">
      <aside className="lp-workflow-context" aria-label={labels("taskDetails")}>
        <span className="lp-workflow-context-label"><ListTodo size={14} aria-hidden="true" />{t("sampleTask")}</span>
        <h3>{t("submitQuote")}</h3>
        <dl className="lp-workflow-meta">
          <div><dt><CalendarDays size={13} aria-hidden="true" />{t("due")}</dt><dd>{t("friday")}</dd></div>
          <div><dt>{t("tool")}</dt><dd>{t("todosTitle")}</dd></div>
        </dl>
        <p className={`lp-workflow-task-status${ready ? " is-ready" : ""}`}><span />{taskStatus}</p>

        <div className="lp-workflow-context-group">
          <h4>{t("facts")}</h4>
          <div className="lp-workflow-fact"><Check size={15} aria-hidden="true" /><div><strong>{t("client")}</strong><span>{t("confirmed")}</span></div></div>
          <div className="lp-workflow-fact">
            {ready ? <Check size={15} aria-hidden="true" /> : <Clock3 size={15} aria-hidden="true" />}
            <div><strong>{answer === "custom" ? t("missing") : t("final")}</strong><span>{answer === null ? t("confirm") : ready ? t("yourAnswer") : blocker}</span></div>
          </div>
        </div>
        {nextStep && <div className="lp-workflow-context-group lp-workflow-recorded">
          <h4>{t("chosen")}</h4><p>{nextStep}</p>
        </div>}
      </aside>

      <section className="lp-workflow-main" aria-labelledby="lp-workflow-question">
        <div className="lp-workflow-partner"><Sparkles size={15} aria-hidden="true" />{partner}</div>

        {step === 0 && <>
          <h3 id="lp-workflow-question" ref={questionRef} tabIndex={-1}>{t("blocked")}</h3>
          <p className="lp-workflow-explanation">{t("before")}</p>
          <div className="lp-workflow-choices">
            <button type="button" onClick={() => recordAnswer("drawings", t("waiting"))}>
              <span><strong>{t("wait")}</strong><small>{t("detail")}</small></span><ArrowRight size={16} aria-hidden="true" />
            </button>
            <button type="button" onClick={() => recordAnswer("ready")}>
              <span><strong>{t("all")}</strong><small>{t("help")}</small></span><ArrowRight size={16} aria-hidden="true" />
            </button>
            <button type="button" onClick={() => setCustomOpen(open => !open)} aria-expanded={customOpen} aria-controls="lp-workflow-custom">
              <span><strong>{t("other")}</strong><small>{t("describe")}</small></span><ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
          {customOpen && <form className="lp-workflow-custom" id="lp-workflow-custom" onSubmit={event => {
            event.preventDefault();
            if (customAnswer.trim()) recordAnswer("custom", customAnswer.trim());
          }}>
            <label htmlFor="lp-workflow-answer">{t("what")}</label>
            <textarea id="lp-workflow-answer" maxLength={240} rows={2} value={customAnswer} onChange={event => setCustomAnswer(event.target.value)} placeholder={t("quantities")} />
            <button type="submit" className="lp-workflow-primary" disabled={!customAnswer.trim()}>{t("choose")} <ArrowRight size={15} /></button>
          </form>}
        </>}

        {step === 1 && <>
          <h3 id="lp-workflow-question" ref={questionRef} tabIndex={-1}>{ready ? t("prepare") : t("how")}</h3>
          <p className="lp-workflow-explanation">{ready ? t("short") : t("recorded", { blocker })}</p>
          <div className="lp-workflow-action-options" role="group" aria-label={labels("support")}>
            {ready ? <button type="button" aria-pressed={action === "checklist"} onClick={() => chooseAction("checklist")}><CheckCheck size={16} />{t("checklist")}</button> : <>
              <button type="button" aria-pressed={action === "draft"} onClick={() => chooseAction("draft")}><FileText size={16} />{t("draft")}</button>
              <button type="button" aria-pressed={action === "later"} onClick={() => chooseAction("later")}><Clock3 size={16} />{t("later")}</button>
            </>}
          </div>
          {action === "draft" && <div className="lp-workflow-action-result">
            <label htmlFor="lp-workflow-message">{t("yourDraft")}</label>
            <textarea id="lp-workflow-message" maxLength={1200} rows={4} value={message} onChange={event => setMessage(event.target.value)} />
            <p>{t("edit")}</p>
          </div>}
          {action === "later" && <div className="lp-workflow-action-result">
            <h4>{t("when")}</h4>
            <div className="lp-workflow-timing" role="group" aria-label={labels("timing")}>
              {(["tomorrow", "nextWeek"] as const).map(time => <button type="button" key={time} aria-pressed={checkIn === time} onClick={() => setCheckIn(time)}>{t(time)}</button>)}
            </div>
            <p>{t("nextTime", { time: checkInTime })}</p>
          </div>}
          {action === "checklist" && checklist()}
          <div className="lp-workflow-navigation">
            <button type="button" className="lp-workflow-back" onClick={() => setStep(0)}>{t("change")}</button>
            <button type="button" className="lp-workflow-primary" disabled={!canContinue} onClick={() => { setOutcome(null); setStep(2); }}>
              {ready ? t("review") : t("tryNext")}<ArrowRight size={15} />
            </button>
          </div>
        </>}

        {step === 2 && <>
          {ready ? <>
            <h3 id="lp-workflow-question" ref={questionRef} tabIndex={-1}>{t("clear")}</h3>
            <p className="lp-workflow-explanation">{t("remaining")}</p>
            {checklist()}
            <div className="lp-workflow-result-note"><Check size={16} aria-hidden="true" /><span>{checkedItems.length === checklistItems.length ? t("done") : t("left", { count: checklistItems.length - checkedItems.length })}</span></div>
          </> : outcome === "waiting" ? <>
            <h3 id="lp-workflow-question" ref={questionRef} tabIndex={-1}>{t("still")}</h3>
            <p className="lp-workflow-explanation">{t("revise")}</p>
            <div className="lp-workflow-result-note is-waiting"><Clock3 size={16} aria-hidden="true" /><span>{blocker}</span></div>
            <button type="button" className="lp-workflow-primary" onClick={() => setStep(1)}>{t("reviseNext")} <ArrowRight size={15} /></button>
          </> : <>
            <h3 id="lp-workflow-question" ref={questionRef} tabIndex={-1}>{t("arrived")}</h3>
            <p className="lp-workflow-explanation">{t("return")}</p>
            <blockquote className="lp-workflow-recall">{blocker}</blockquote>
            <div className="lp-workflow-choices">
              <button type="button" onClick={() => setOutcome("received")}><span><strong>{t("yes")}</strong><small>{t("move")}</small></span><ArrowRight size={16} aria-hidden="true" /></button>
              <button type="button" onClick={() => setOutcome("waiting")}><span><strong>{t("no")}</strong><small>{t("adjust")}</small></span><ArrowRight size={16} aria-hidden="true" /></button>
            </div>
          </>}
          {(ready || outcome === "waiting") && <div className="lp-workflow-navigation">
            <button type="button" className="lp-workflow-back" onClick={restart}>{t("another")}</button>
            <Link className="lp-workflow-open" href={workspaceUrl}>{t("use")} <ArrowUpRight size={15} /></Link>
          </div>}
        </>}
      </section>
    </div>

    <div className="lp-workflow-footer"><span>{t("local")}</span><Link href={workspaceUrl}>{t("tryOwn")} <ArrowUpRight size={14} /></Link></div>
  </div>;
}
