import { headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import messages from "../../messages/en.json";
import chinese from "../../messages/zh.json";
import { defaultLocale, translationTimeZone } from "./config";

export default getRequestConfig(async () => {
  // Localize the interface independently of the existing workflow wire format.
  const language = (await headers()).get("accept-language")?.split(",")[0] ?? "";
  const zh = /^zh\b/i.test(language);
  return {
    locale: zh ? "zh" : defaultLocale,
    messages: zh ? { ...messages, ...chinese } : messages,
    timeZone: translationTimeZone,
  };
});
