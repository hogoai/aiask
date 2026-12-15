import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import "./globals.css";
import "./login/login.css";
import "./account-state.css";
import "./theme.css";
import "./planner-ai.css";

/** 应用内部的语言代码 → HTML lang 属性（BCP 47）。 */
const HTML_LANG: Record<string, string> = {
  en: "en",
  de: "de",
  zh: "zh-CN",
};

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
  // 跟随 next-intl 当前的语言，浏览器才会选对中文字形、为德语正确断行。
  const locale = await getLocale();
  const lang = HTML_LANG[locale] ?? locale;

  return (
    <html lang={lang} data-scroll-behavior="smooth">
      <body>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
