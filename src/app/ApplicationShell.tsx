"use client";

import { createContext, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import { CalendarDays, CheckSquare, CircleUserRound, Files, House, LayoutGrid, Menu, Plus, Sparkles, StickyNote, X } from "lucide-react";
import { getHomeView } from "../lib/home-navigation";
import { useCloudTasks } from "../lib/tasks/client";
import { useWorkspaceAccount } from "./workspace/useWorkspaceAccount";
import { useConversation, type Source } from "./home/useConversation";
import AccountControl from "./AccountControl";
import { AccountLanguage } from "./LanguageSwitcher";
import SiteNavigation from "./SiteNavigation";
import { CloudReminder } from "./Reminder";

type Account = ReturnType<typeof useWorkspaceAccount>;
type Tasks = ReturnType<typeof useCloudTasks>;
const Application = createContext<{ account: Account; owner: string | null; tasks: Tasks } | null>(null);
export function useApplication() {
  const app = useContext(Application);
  if (!app) throw new Error("Missing application shell");
  return app;
}

export function HomeLink({ children, className }: { children: ReactNode; className?: string }) {
  const { owner } = useApplication();
  return <Link href={owner ? "/home" : "/"} className={className}>{children}</Link>;
}

// Keep private drafts and pending requests in this tab, never in URLs or browser storage.
const Draft = createContext<ReturnType<typeof useDraft> | null>(null);
function useDraft(owner: string | null) {
  const chat = useConversation(owner);
  const [text, setText] = useState("");
  const [sources, setSources] = useState<Source[]>([]);
  return { chat, text, setText, sources, setSources };
}
export function useHomeDraft() {
  const draft = useContext(Draft);
  if (!draft) throw new Error("Missing home draft");
  return draft;
}

export default function ApplicationShell({ children }: { children: ReactNode }) {
  const account = useWorkspaceAccount();
  const owner = account.status === "ready" ? account.userId : null;
  const tasks = useCloudTasks(owner, Boolean(owner));
  return <Application.Provider value={{ account, owner, tasks }}>
    <Session key={owner ?? account.status}>
      {children}
    </Session>
  </Application.Provider>;
}

function Session({ children }: { children: ReactNode }) {
  const { owner, account, tasks } = useApplication();
  const t = useTranslations("shell");
  const path = usePathname();
  const draft = useDraft(owner);
  const home = path === "/home";
  function reset() {
    if (draft.chat.busy) return false;
    if ((draft.text.trim() || draft.sources.length > 0 || draft.chat.failure) && !window.confirm(t("discard"))) return false;
    draft.setText("");
    draft.setSources([]);
    draft.chat.reset();
    return true;
  }
  const chat = home && draft.chat.messages.length > 0;
  const application = path !== "/login" && (Boolean(owner) || home);
  const shell = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    const element = shell.current;
    if (!viewport || !element || !application) return;
    const resize = () => {
      const keyboard = viewport.scale === 1 && window.innerHeight - viewport.height > 120;
      element.toggleAttribute("data-keyboard", keyboard);
      element.style.setProperty("--app-height", keyboard ? viewport.height + "px" : "100dvh");
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, [application]);

  return <Draft.Provider value={draft}>
    <div ref={shell} className={application ? "app-shell" + (home ? " app-home" : "") + (chat ? " app-chat" : "") : undefined}>
      {application ? <AppHeader key={path} chat={chat} reset={reset}/> :
        path !== "/login" && account.status !== "loading" && <SiteNavigation/>}
      {owner && <AccountLanguage owner={owner}/>}
      {application && owner && <CloudReminder tasks={tasks}/>}
      {children}
      {application && <Suspense fallback={null}><Navigation/></Suspense>}
    </div>
  </Draft.Provider>;
}

function AppHeader({ chat, reset }: { chat: boolean; reset: () => boolean }) {
  const { owner } = useApplication();
  const t = useTranslations("shell");
  const { chat: conversation } = useHomeDraft();
  const [account, setAccount] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  function open(showAccount: boolean) {
    setAccount(showAccount);
    dialog.current?.showModal();
  }
  return <header className="app-header">
    <Link href={owner ? "/home" : "/"} className="brand" aria-label={t("homeLink")}><span className="brand-mark"><Sparkles size={17}/></span>aiask<span className="brand-dot">.</span></Link>
    {chat && <button className="app-new" disabled={conversation.busy} onClick={reset}><Plus size={16}/>{t("newConversation")}</button>}
    <button aria-label={t("account")} onClick={() => open(true)}><CircleUserRound/></button>
    <button aria-label={t("menu")} onClick={() => open(false)}><Menu/></button>
    <dialog ref={dialog} className="app-dialog" aria-label={t(account ? "account" : "menu")}>
      <div><strong>{t(account ? "account" : "menu")}</strong><button aria-label={t("close")} onClick={() => dialog.current?.close()}><X/></button></div>
      {account ? <AccountControl/> : <>
        <Link href="/home" aria-disabled={conversation.busy} onClick={event => {
          if (!reset()) { event.preventDefault(); return; }
          dialog.current?.close();
        }}>{t("newConversation")}</Link>
        <Link href="/workspace?tab=conversations" onClick={() => dialog.current?.close()}>{t("conversations")}</Link>
      </>}
      <Link href="/settings" onClick={() => dialog.current?.close()}>{t("settings")}</Link>
      {!account && <Link href="/about" onClick={() => dialog.current?.close()}>{t("help")}</Link>}
    </dialog>
  </header>;
}

function Navigation() {
  const t = useTranslations("shell");
  const ui = useTranslations("simple");
  const path = usePathname();
  const params = useSearchParams();
  const active = path === "/" ? getHomeView(params) : path;
  const planner = useRef<HTMLDialogElement>(null);
  return <>
    <nav className="app-nav" aria-label={t("mainNavigation")}>
      <Link href="/home" aria-current={path === "/home" ? "page" : undefined}><House/>{t("home")}</Link>
      <Link href="/?view=inbox" aria-current={active === "inbox" ? "page" : undefined}><StickyNote/>{ui("inboxTitle")}</Link>
      <Link href="/?view=documents" aria-current={active === "documents" ? "page" : undefined}><Files/>{ui("documentsTitle")}</Link>
      <button aria-current={active === "calendar" || active === "todos" ? "page" : undefined} onClick={() => planner.current?.showModal()}><CalendarDays/>{t("planner")}</button>
      <Link href="/workspace" aria-current={path === "/workspace" ? "page" : undefined}><LayoutGrid/>{ui("navWorkspace")}</Link>
    </nav>
    <dialog ref={planner} className="app-dialog" aria-label={t("planner")}>
      <div><strong>{t("planner")}</strong><button aria-label={t("close")} onClick={() => planner.current?.close()}><X/></button></div>
      <Link href="/?view=calendar" onClick={() => planner.current?.close()}><CalendarDays/>{ui("calendarTitle")}</Link>
      <Link href="/?view=todos" onClick={() => planner.current?.close()}><CheckSquare/>{ui("todosTitle")}</Link>
    </dialog>
  </>;
}
