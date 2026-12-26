"use client";

import { SIMPLE_MODE } from "../lib/ai/simple-mode";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { HomeLink, useApplication } from "./ApplicationShell";
import { isSupabaseConfigured } from "../lib/supabase/config";
import TourExperience from "./tour/TourExperience";
import { tourUrl, type TourView } from "./tour/tour-data";
import {
  ArrowDown, ArrowRight, ArrowUpRight, BrainCircuit, CalendarDays, ChartNoAxesCombined,
  CheckCheck, Compass, FileText, Lightbulb, ListTodo, MailOpen, MessageCircleQuestion, MessageSquare, Sparkles,
} from "lucide-react";
import type { HomeView } from "../lib/home-navigation";
import { PARTNER_ROLE_ID } from "../lib/ai/contracts";
import ProactiveWorkflow from "./ProactiveWorkflow";
import "./landing.css";

const letterSteps = ["about.step1", "about.step2", "about.step3", "about.step4", "about.step5", "about.step6"] as const;

type LandingPageProps = {
  onOpenView: (view: HomeView) => void;
  capture: ReactNode;
};

const tools = [
  { view: "documents", icon: FileText },
  { view: "calendar", icon: CalendarDays },
  { view: "todos", icon: ListTodo },
  { view: "inbox", icon: Lightbulb },
] as const;

const teamPartners = [
  { id: PARTNER_ROLE_ID.guide, name: "Guide", icon: Sparkles, description: "Clarify direction and ask the right questions." },
  { id: PARTNER_ROLE_ID.planner, name: "Planner", icon: CalendarDays, description: "Plan steps, schedules and priorities." },
  { id: PARTNER_ROLE_ID.knowledgePartner, name: "Knowledge Partner", icon: BrainCircuit, description: "Bring knowledge and explore possibilities." },
  { id: PARTNER_ROLE_ID.evaluator, name: "Evaluator", icon: ChartNoAxesCombined, description: "Evaluate options, risks and progress." },
  { id: PARTNER_ROLE_ID.advisor, name: "Advisor", icon: Compass, description: "Offer advice and improve decisions." },
  { id: PARTNER_ROLE_ID.actionPartner, name: "Action Partner", icon: ArrowUpRight, description: "Clarify next steps and support action." },
] as const;

const ideaSteps = [
  { title: "idea0", icon: Lightbulb },
  { title: "idea1", icon: MessageCircleQuestion },
  { title: "idea2", icon: ArrowUpRight },
] as const;

export default function LandingPage({ onOpenView, capture }: LandingPageProps) {
  const t = useTranslations("simple");
  const more = useTranslations();
  const { owner } = useApplication();
  const [tourView, setTourView] = useState<TourView>("home");
  // Without an account the private pages only lead to the sign-in form, so visitors get the examples.
  const visitor = !owner && isSupabaseConfigured();
  const workspaceUrl = visitor ? tourUrl("workspace") : "/workspace";
  function openTool(view: HomeView & TourView) {
    if (!visitor) { onOpenView(view); return; }
    setTourView(view);
    document.getElementById("tour")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  return <div className="lp-page">
    <section className="lp-hero" id="top">
      <div className="lp-container">
        <span className="lp-eyebrow"><Sparkles size={14} aria-hidden="true" />{t("eyebrow")}</span>
        <h1>{t("headline")}<br /><em>{t("forward")}</em></h1>
        <p className="lp-hero-description">{t("subtitle")}</p>
        <div className="lp-actions">
          <a className="lp-button lp-button-primary" href="#tour">{t("look")} <ArrowRight size={16} /></a>
          <a className="lp-button lp-button-secondary" href="#tools">{t("explore")} <ArrowDown size={15} /></a>
        </div>
        <ul className="lp-highlights" aria-label={more("landing.capabilities")}>
          <li><MailOpen size={14} aria-hidden="true" />{t("questions")}</li>
          <li><CalendarDays size={14} aria-hidden="true" />{t("daily")}</li>
          <li><FileText size={14} aria-hidden="true" />{t("follow")}</li>
        </ul>
        <Link className="lp-workspace-hero-link" href={workspaceUrl}>{t("open")} <ArrowRight size={14} aria-hidden="true" /></Link>
      </div>
    </section>

    <section className="lp-section" aria-labelledby="lp-steps-title">
      <div className="lp-container">
        <div className="lp-section-heading"><h2 id="lp-steps-title">{t("stepsTitle")}</h2><p>{t("stepsText")}</p></div>
        <ol className="lp-steps">{letterSteps.map((step, index) => <li key={step}><span aria-hidden="true">{index + 1}</span>{more(step)}</li>)}</ol>
      </div>
    </section>

    <section className="lp-section" id="tour">
      <div className="lp-container">
        <div className="lp-section-heading"><h2>{t("lookTitle")}</h2><p>{t("lookText")}</p></div>
        <TourExperience view={tourView} onView={setTourView}/>
      </div>
    </section>

    <section className="lp-section lp-tools" id="tools">
      <div className="lp-container">
        <div className="lp-section-heading"><span className="lp-eyebrow">{t("tools")}</span><h2>{t("start")}</h2><p>{t("intro")}</p></div>
        <div className="lp-tool-grid">
          {tools.map(({ view, icon: Icon }) => <button type="button" key={view} className="lp-tool-card" onClick={() => openTool(view)}>
            <div className="lp-card-top"><span className="lp-card-icon"><Icon size={22} aria-hidden="true" /></span><ArrowUpRight size={18} aria-hidden="true" /></div>
            <h3>{t(`${view}Title`)}</h3><strong>{t(`${view}Label`)}</strong><p>{t(`${view}Text`)}</p>
          </button>)}
        </div>
      </div>
    </section>

    {SIMPLE_MODE ? <section className="lp-section lp-team" id="roles">
      <div className="lp-container lp-section-heading">
        <span className="lp-eyebrow">{t("partner")}</span>
        <h2>{t("askTitle")}</h2>
        <p>{t("askExamples")}</p>
        <Link className="lp-button lp-button-primary" href={visitor ? tourUrl("home") : "/home"}>{t("ask")} <ArrowRight size={16} /></Link>
      </div>
    </section> : <section className="lp-section lp-team" id="roles" aria-labelledby="lp-team-title">
      <div className="lp-container">
        <div className="lp-section-heading">
          <span className="lp-eyebrow">My AI Partner</span>
          <h2 id="lp-team-title">Six AI partners. Different perspectives. One shared goal.</h2>
          <p>Six complementary perspectives, connected through your ideas, plans, and progress.</p>
        </div>
        <div className="lp-three-columns">
          {teamPartners.map(({ id, name, icon: Icon, description }) =>
            <Link className="lp-partner-card" key={id} href={`/partners?partner=${id}#partner-detail`} aria-label={`Explore ${name}`}>
              <span className="lp-card-icon"><Icon size={21} aria-hidden="true" /></span>
              <h3>{name}</h3>
              <p>{description}</p>
            </Link>,
          )}
        </div>
      </div>
    </section>}

    <section className="lp-section lp-workspace" id="my-workspace" aria-labelledby="lp-workspace-title">
      <div className="lp-container lp-workspace-grid">
        <div className="lp-workspace-copy">
          <span className="lp-eyebrow"><Compass size={15} aria-hidden="true" />{t("workspace")}</span>
          <h2 id="lp-workspace-title">{t("wsTitle")}<br />{t("wsNext")}</h2>
          <p>{t("wsText")}</p>
          <ul className="lp-workspace-features">
            <li><Lightbulb size={18} aria-hidden="true" /><div><strong>{t("progress")}</strong><span>{t("progressText")}</span></div></li>
            <li><MessageSquare size={18} aria-hidden="true" /><div><strong>{t("resume")}</strong><span>{t("resumeText")}</span></div></li>
            <li><CheckCheck size={18} aria-hidden="true" /><div><strong>{t("next")}</strong><span>{t("nextText")}</span></div></li>
          </ul>
          <Link className="lp-button lp-button-primary" href={workspaceUrl}>{t("openWorkspace")} <ArrowRight size={16} aria-hidden="true" /></Link>
        </div>
        <div className="lp-workspace-preview" aria-label={more("landing.example")}>
          <div className="lp-workspace-preview-header"><span><Sparkles size={16} aria-hidden="true" />{t("insights")}</span><small>{t("sample")}</small></div>
          <div className="lp-workspace-example-source"><ListTodo size={15} aria-hidden="true" />{t("linked")}</div>
          <h3>{t("quote")}</h3>
          <div className="lp-workspace-example-message"><strong>{t("asks")}</strong><p>{t("drawings")}</p></div>
          <div className="lp-workspace-example-message lp-workspace-example-reply"><strong>{t("update")}</strong><p>{t("dimensions")}</p></div>
          <div className="lp-workspace-example-next"><CalendarDays size={18} aria-hidden="true" /><div><strong>{t("choice")}</strong><p>{t("blocker")}</p></div></div>
          <p className="lp-workspace-example-note">{t("keep")}</p>
        </div>
      </div>
    </section>

    <section className="lp-workflow lp-section" id="workflow">
      <div className="lp-container" id="how">
        <div className="lp-section-heading"><span className="lp-eyebrow">{t("workflow")}</span><h2>{t("task")}</h2><p>{t("demoText")}</p></div>
        <ProactiveWorkflow workspaceUrl={workspaceUrl}/>
        <p className="lp-workspace-demo-link">{t("own")} <Link href={workspaceUrl}>{t("continue")} <ArrowRight size={14} aria-hidden="true" /></Link></p>
      </div>
    </section>

    <section className="lp-final" id="capture" aria-labelledby="lp-idea-title">
      <div className="lp-container">
        <span className="lp-eyebrow"><Lightbulb size={15} aria-hidden="true" />{t("driver")}</span>
        <h2 id="lp-idea-title">{t("spark")}<br /><em>{t("sparkNext")}</em></h2>
        <p>{t("captureText")}</p>
        <ol className="lp-idea-path" aria-label={more("landing.ideaPath")}>
          {ideaSteps.map(({ title, icon: Icon }, index) => <li key={title}>
            <span className="lp-idea-step-icon"><Icon size={16} aria-hidden="true" /></span>
            <span>{t(title)}</span>
            {index < ideaSteps.length - 1 && <ArrowRight className="lp-idea-path-arrow" size={14} aria-hidden="true" />}
          </li>)}
        </ol>
        <div className="lp-capture">{capture}</div>
        <button type="button" className="lp-idea-link" onClick={() => openTool("inbox")}>{t("moreNotes")} <ArrowUpRight size={15} aria-hidden="true" /></button>
      </div>
    </section>

    <footer className="lp-footer lp-container">
      <HomeLink className="lp-wordmark">AI<span>ASK</span><small>.app</small></HomeLink>
      <span>© {new Date().getFullYear()} AIASK</span>
      <nav aria-label={more("shell.footer")}><Link href="/about">{t("aboutUs")}</Link><Link href={workspaceUrl}>{t("workspace")}</Link></nav>
    </footer>
  </div>;
}
