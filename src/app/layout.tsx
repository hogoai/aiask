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
  return (
    <html lang={await getLocale()} data-scroll-behavior="smooth">
      <body>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
