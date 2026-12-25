"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import Link from "next/link";
import { Menu, Plus, Sparkles, X } from "lucide-react";
import AccountControl from "./AccountControl";
import LanguageSwitcher from "./LanguageSwitcher";
import { isSupabaseConfigured } from "../lib/supabase/config";
import { tourUrl } from "./tour/tour-data";
import "./site-navigation.css";

const links = [
  { view: "workspace", label: "navWorkspace", home: "/workspace" },
  { view: "calendar", label: "calendarTitle", home: "/?view=calendar" },
  { view: "todos", label: "todosTitle", home: "/?view=todos" },
  { view: "inbox", label: "inboxTitle", home: "/?view=inbox" },
  { view: "documents", label: "documentsTitle", home: "/?view=documents" },
] as const;

export default function SiteNavigation() {
  const ui = useTranslations("simple");
  const t = useTranslations("shell");
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  // Only visitors see this bar. The private pages need an account, so it leads to their public examples.
  const visitor = isSupabaseConfigured();

  return <header className="nav wrap shared-site-nav">
    <Link className="brand" href="/" aria-label={t("homeLink")} onClick={closeMenu}>
      <span className="brand-mark"><Sparkles size={17} /></span>aiask<span className="brand-dot">.</span>
    </Link>
    <button className="mobile-menu" type="button" aria-label={t(menuOpen ? "closeNavigation" : "openNavigation")} aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}>
      {menuOpen ? <X size={21} /> : <Menu size={21} />}
    </button>
    <nav className={menuOpen ? "nav-links open" : "nav-links"} aria-label={t("mainNavigation")}>
      {links.map(({ view, label, home }) => <Link key={view} href={visitor ? tourUrl(view) : home} onClick={closeMenu}>{ui(label)}</Link>)}
      {!visitor && <Link className="nav-cta share-cta" href="/?capture=1" onClick={closeMenu}>{ui("capture")} <Plus size={16} /></Link>}
      <LanguageSwitcher />
      <AccountControl />
    </nav>
  </header>;
}
