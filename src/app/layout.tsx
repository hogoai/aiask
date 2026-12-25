import ApplicationShell from "./ApplicationShell";
import "./application-shell.css";
import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import "./globals.css";
import "./login/login.css";
import "./account-state.css";
import "./theme.css";
import "./planner-ai.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("title"), description: t("description") };
}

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
