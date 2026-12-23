import ApplicationShell from "./ApplicationShell";
import "./application-shell.css";
import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import "./globals.css";
import "./login/login.css";
import "./account-state.css";
import "./theme.css";
import "./planner-ai.css";

export const metadata: Metadata = {
  title: "AIASK — Make your next move",
  description: "A proactive AI partner to help you capture ideas, plan your days, and follow through on what matters.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#7364ed",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  const preview = process.env.VERCEL_ENV === "preview" && sha && /^[a-f0-9]{7,64}$/i.test(sha);
  return (
    <html lang={await getLocale()} data-scroll-behavior="smooth">
      <body>
        <NextIntlClientProvider><ApplicationShell>{children}</ApplicationShell></NextIntlClientProvider>
        {preview && <footer className="preview-build">AIASK V0.1 · DEV Preview · {sha.slice(0, 8)}</footer>}
      </body>
    </html>
  );
}
