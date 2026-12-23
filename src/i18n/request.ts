import { getRequestConfig } from "next-intl/server";
import messages from "../../messages/en.json";
import { defaultLocale, translationTimeZone } from "./config";

// V0.1 uses one UI locale. Chat language follows the user's message independently.
export default getRequestConfig(async () => ({
  locale: defaultLocale,
  messages,
  timeZone: translationTimeZone,
}));
