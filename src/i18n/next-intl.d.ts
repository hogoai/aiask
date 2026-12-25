import type messages from "../../messages/en.json";
import type { AppLocale } from "./config";

// Unknown text keys and languages fail the type check.
declare module "next-intl" {
  interface AppConfig {
    Locale: AppLocale;
    Messages: typeof messages;
  }
}
