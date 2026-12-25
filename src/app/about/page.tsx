import { SIMPLE_MODE } from "../../lib/ai/simple-mode";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUpRight, BrainCircuit, Check, Compass, MessageCircleQuestion, ShieldCheck, Target, Users, Workflow } from "lucide-react";
import "./about.css";

export async function generateMetadata(): Promise<Metadata> {
  const tx = await getTranslations();
  return { title: tx("about.metaTitle"), description: tx("about.metaDescription") };
}

const principles = [
  { number: "01", title: "about.principle1", copy: "about.principle1Text" },
  { number: "02", title: "about.principle2", copy: "about.principle2Text" },
  { number: "03", title: "about.principle3", copy: "about.principle3Text" },
] as const;

const roles = [
  { icon: MessageCircleQuestion, name: "AI Guide", copy: "Clarifies needs and goals through thoughtful questions." },
  { icon: Workflow, name: "AI Planner", copy: "Shapes realistic plans, priorities, tasks, and schedules." },
  { icon: BrainCircuit, name: "AI Knowledge Specialist", copy: "Explains relevant fields and concepts, connects ideas, and marks where evidence needs checking." },
  { icon: Check, name: "AI Evaluator", copy: "Reviews progress, evaluates outcomes, identifies gaps, and suggests corrections." },
  { icon: Compass, name: "AI Advisor", copy: "Compares options, explores opportunities and risks, and offers independent recommendations." },
  { icon: Target, name: "AI Action Coach", copy: "Turns intentions into small, user-chosen actions and helps reduce friction when starting." },
];

const flow = ["about.step1", "about.step2", "about.step3", "about.step4", "about.step5", "about.step6"] as const;

export default async function AboutPage() {
  const tx = await getTranslations();
  return <main className="about-page">

    <section className="about-hero about-wrap" aria-labelledby="about-title">
      <div className="about-hero-copy">
        <p className="about-kicker">{tx("about.kicker")}</p>
        <h1 id="about-title">{tx("about.title")}<br /><em>{tx("about.titleMore")}</em></h1>
        <p className="about-lead">{tx("about.lead")}</p>
        <div className="about-actions"><Link className="about-button about-button-dark" href="/#how">{tx("about.how")} <ArrowRight size={15} /></Link><Link className="about-text-link" href="/tour">{tx("about.inside")} <ArrowRight size={14} /></Link></div>
      </div>
      <aside className="partnership-card" aria-label={tx("about.together")}>
        <span className="partnership-icon"><Users size={21} /></span>
        <p>{tx("about.togetherUpper")}</p>
        <h2>{tx("about.perspective")}<br /><em>{tx("about.progress")}</em></h2>
        <div className="partnership-rule"><span>{tx("about.people")}</span><i aria-hidden="true">↔</i><span>AIASK</span></div>
      </aside>
      <a className="about-scroll" href="#beliefs" aria-label={tx("about.scrollLabel")}><span>{tx("about.scroll")}</span><ArrowDown size={14} /></a>
    </section>

    <section className="about-section about-beliefs" id="beliefs">
      <div className="about-wrap">
        <div className="about-section-heading"><p className="about-kicker">{tx("about.believe")}</p><h2>{tx("about.better")}<br /><em>{tx("about.relationship")}</em></h2></div>
        <div className="principle-grid">{principles.map(item => <article className="principle-card" key={item.number}><span>{item.number}</span><h3>{tx(item.title)}</h3><p>{tx(item.copy)}</p></article>)}</div>
      </div>
    </section>

    <section className="about-section about-side-by-side">
      <div className="about-wrap side-by-side-layout">
        <div><p className="about-kicker">{tx("about.humanAi")}</p><h2>{tx("about.strengths")}<br /><em>{tx("about.direction")}</em></h2><p className="section-intro">{tx("about.strengthsLead")}</p></div>
        <div className="strength-columns"><article><span className="strength-label">{tx("about.peopleBring")}</span><h3>{tx("about.matters")}</h3><p>{tx("about.mattersText")}</p></article><article><span className="strength-label">{tx("about.aiBrings")}</span><h3>{tx("about.another")}</h3><p>{tx("about.anotherText")}</p></article></div>
        <div className="partnership-flow" aria-label={tx("about.flowLabel")}><span>{tx("about.humanView")}</span><b aria-hidden="true">↔</b><span>{tx("about.aiView")}</span><b aria-hidden="true">→</b><span>{tx("about.understanding")}</span><b aria-hidden="true">→</b><span>{tx("about.action")}</span><b aria-hidden="true">→</b><span>{tx("about.learning")}</span></div>
        <p className="agency-note">{tx("about.agency")}</p>
      </div>
    </section>

    {!SIMPLE_MODE && <section className="about-section about-roles" id="roles">
      <div className="about-wrap">
        <div className="about-section-heading"><p className="about-kicker">ONE COORDINATED EXPERIENCE</p><h2>Six ways to support<br /><em>your thinking and actions.</em></h2><p className="section-intro">These are complementary roles in one AI experience, sharing relevant context rather than operating as six disconnected products.</p></div>
        <div className="about-role-grid">{roles.map(({ icon: Icon, name, copy }, index) => <article className="about-role-card" key={name}><div className="about-role-top"><span>0{index + 1}</span><Icon size={19} aria-hidden="true" /></div><div className="about-role-name">{name}</div><p>{copy}</p></article>)}</div>
      </div>
    </section>}

    <section className="about-section about-workflow" id="how">
      <div className="about-wrap workflow-layout"><div><p className="about-kicker">{tx("about.howUpper")}</p><h2>{tx("about.from")}<br /><em>{tx("about.to")}</em></h2><p className="section-intro">{tx("about.howLead")}</p></div>
        <ol className="workflow-list">{flow.map((step, index) => <li key={step}><span>{String(index + 1).padStart(2, "0")}</span><b>{tx(step)}</b>{index < flow.length - 1 && <ArrowRight size={15} aria-hidden="true" />}</li>)}</ol>
        <p className="workflow-footnote">{tx("about.howNote")}</p>
      </div>
    </section>

    <section className="about-section about-trust">
      <div className="about-wrap trust-layout"><div><p className="about-kicker">{tx("about.trust")}</p><h2>{tx("about.support")}<br /><em>{tx("about.supportMore")}</em></h2><p className="section-intro">{tx("about.trustLead")}</p></div><ul className="trust-list"><li><ShieldCheck size={17} />{tx("about.trust1")}</li><li><ShieldCheck size={17} />{tx("about.trust2")}</li><li><ShieldCheck size={17} />{tx("about.trust3")}</li><li><ShieldCheck size={17} />{tx("about.trust4")}</li><li><ShieldCheck size={17} />{tx("about.trust5")}</li></ul></div>
    </section>

    <section className="about-closing"><div className="about-wrap"><p className="about-kicker">{tx("about.closing")}</p><h2>{tx("about.think")}<br /><em>{tx("about.forward")}</em></h2><p>{tx("about.closingLead")}</p><div className="about-actions"><Link className="about-button about-button-light" href="/#top">{tx("about.start")} <ArrowRight size={15} /></Link><Link className="about-closing-link" href="/#how">{tx("about.explore")} <ArrowUpRight size={14} /></Link></div></div></section>
  </main>;
}
