"use client";

import { useApplication } from "../ApplicationShell";
import LanguageSwitcher from "../LanguageSwitcher";

export default function LanguageSetting() {
  const { owner } = useApplication();
  return <LanguageSwitcher owner={owner}/>;
}
