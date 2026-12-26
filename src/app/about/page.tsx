import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { ArrowDown, ArrowRight, CalendarClock, FileSpreadsheet, MailOpen, ShieldCheck } from "lucide-react";
import "./about.css";

export async function generateMetadata(): Promise<Metadata> {
  const tx = await getTranslations();
  return { title: tx("about.metaTitle"), description: tx("about.metaDescription") };
}

const helps = [
  { number: "01", title: "about.help1", copy: "about.help1Text", icon: MailOpen },
  { number: "02", title: "about.help2", copy: "about.help2Text", icon: CalendarClock },
  { number: "03", title: "about.help3", copy: "about.help3Text", icon: FileSpreadsheet },
] as const;

const flow = ["about.step1", "about.step2", "about.step3", "about.step4", "about.step5", "about.step6"] as const;

export default async function AboutPage() {
  const tx = await getTranslations();
  return <main className="about-page">

    <section className="about-hero about-wrap" aria-labelledby="about-title">
      <div className="about-hero-copy">
        <p className="about-kicker">{tx("about.kicker")}</p>
        <h1 id="about-title">{tx("about.title")}<br /><em>{tx("about.titleMore")}</em></h1>
        <p className="about-lead">{tx("about.lead")}</p>
        <div className="about-actions"><Link className="about-button about-button-dark" href="#how">{tx("about.how")} <ArrowRight size={15} /></Link><Link className="about-text-link" href="/tour">{tx("about.inside")} <ArrowRight size={14} /></Link></div>
      </div>
      <aside className="partnership-card" aria-label={tx("about.cardLabel")}>
        <span className="partnership-icon"><MailOpen size={21} /></span>
        <p>{tx("about.cardKicker")}</p>
        <h2>{tx("about.cardTitle")}<br /><em>{tx("about.cardMore")}</em></h2>
        <div className="partnership-rule"><span>{tx("about.you")}</span><i aria-hidden="true">↔</i><span>AIASK</span></div>
      </aside>
      <a className="about-scroll" href="#helps" aria-label={tx("about.scrollLabel")}><span>{tx("about.scroll")}</span><ArrowDown size={14} /></a>
    </section>

    <section className="about-section about-beliefs" id="helps">
      <div className="about-wrap">
        <div className="about-section-heading"><p className="about-kicker">{tx("about.helps")}</p><h2>{tx("about.helpsTitle")}<br /><em>{tx("about.helpsMore")}</em></h2></div>
        <div className="principle-grid">{helps.map(({ icon: Icon, ...item }) => <article className="principle-card" key={item.number}><span className="principle-top">{item.number}<Icon size={19} aria-hidden="true" /></span><h3>{tx(item.title)}</h3><p>{tx(item.copy)}</p></article>)}</div>
      </div>
    </section>

    <section className="about-section about-side-by-side">
      <div className="about-wrap side-by-side-layout">
        <div><p className="about-kicker">{tx("about.who")}</p><h2>{tx("about.whoTitle")}<br /><em>{tx("about.whoMore")}</em></h2><p className="section-intro">{tx("about.whoLead")}</p></div>
        <div className="strength-columns"><article><span className="strength-label">{tx("about.who1Label")}</span><h3>{tx("about.who1")}</h3><p>{tx("about.who1Text")}</p></article><article><span className="strength-label">{tx("about.who2Label")}</span><h3>{tx("about.who2")}</h3><p>{tx("about.who2Text")}</p></article></div>
        <p className="agency-note">{tx("about.note")}</p>
      </div>
    </section>

    <section className="about-section about-workflow" id="how">
      <div className="about-wrap workflow-layout"><div><p className="about-kicker">{tx("about.howUpper")}</p><h2>{tx("about.from")}<br /><em>{tx("about.to")}</em></h2><p className="section-intro">{tx("about.howLead")}</p></div>
        <ol className="workflow-list">{flow.map((step, index) => <li key={step}><span>{String(index + 1).padStart(2, "0")}</span><b>{tx(step)}</b>{index < flow.length - 1 && <ArrowRight size={15} aria-hidden="true" />}</li>)}</ol>
        <p className="workflow-footnote">{tx("about.howNote")}</p>
      </div>
    </section>

    <section className="about-section about-trust">
      <div className="about-wrap trust-layout"><div><p className="about-kicker">{tx("about.trust")}</p><h2>{tx("about.support")}<br /><em>{tx("about.supportMore")}</em></h2><p className="section-intro">{tx("about.trustLead")}</p></div><ul className="trust-list"><li><ShieldCheck size={17} />{tx("about.trust1")}</li><li><ShieldCheck size={17} />{tx("about.trust2")}</li><li><ShieldCheck size={17} />{tx("about.trust3")}</li><li><ShieldCheck size={17} />{tx("about.trust4")}</li><li><ShieldCheck size={17} />{tx("about.trust5")}</li></ul></div>
    </section>

    <section className="about-closing"><div className="about-wrap about-closing-copy"><p className="about-kicker">{tx("about.closing")}</p><h2>{tx("about.think")}<br /><em>{tx("about.forward")}</em></h2><p>{tx("about.closingLead")}</p><div className="about-actions"><Link className="about-button about-button-light" href="/tour">{tx("about.inside")} <ArrowRight size={15} /></Link><Link className="about-closing-link" href="/">{tx("about.home")}</Link></div></div></section>
  </main>;
}
