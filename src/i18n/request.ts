import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import en from "../../messages/en.json";
import { localeCookie, pickLocale, translationTimeZone } from "./config";

// Only the interface. Chat language follows the user's message independently.
export default getRequestConfig(async () => {
  const locale = pickLocale((await cookies()).get(localeCookie)?.value, (await headers()).get("accept-language"));
  const messages = locale === "de" ? (await import("../../messages/de.json")).default
    : locale === "zh" ? (await import("../../messages/zh.json")).default : en;
  return { locale, messages, timeZone: translationTimeZone };
});
