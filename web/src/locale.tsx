import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { UiManifest } from "./api";
import { english } from "./translations";

import type { Locale } from "@loom/plugin-sdk";
export type { Locale } from "@loom/plugin-sdk";
const localeKey = "nas-hub:locale";
type Translate = (text: string) => string;
const LocaleContext = createContext<{
  locale: Locale;
  toggleLocale: () => void;
  t: Translate;
}>({
  locale: "zh-CN",
  toggleLocale: () => {},
  t: (text) => text,
});
const toEnglish = (text: string) =>
  Object.hasOwn(english, text) ? english[text]! : text;

export function LocaleProvider({
  children,
  locale: controlledLocale,
}: {
  children: ReactNode;
  locale?: Locale;
}) {
  const [storedLocale, setLocale] = useState<Locale>(() => {
    try {
      return localStorage.getItem(localeKey) === "en" ? "en" : "zh-CN";
    } catch {
      return "zh-CN";
    }
  });
  const locale = controlledLocale ?? storedLocale;
  useEffect(() => {
    document.documentElement.lang = locale;
    if (controlledLocale !== undefined) return;
    try {
      localStorage.setItem(localeKey, locale);
    } catch {
      /* The current tab can still switch languages. */
    }
  }, [locale, controlledLocale]);
  return (
    <LocaleContext.Provider
      value={{
        locale,
        toggleLocale: () =>
          setLocale((current) => (current === "en" ? "zh-CN" : "en")),
        t: locale === "en" ? toEnglish : (text) => text,
      }}
    >
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale() {
  return useContext(LocaleContext);
}

export function localizePack(
  locale: Locale,
  text: string,
  pack?: Pick<UiManifest["packs"][number], "translations">,
  plugin?: Pick<UiManifest["plugins"][number], "translations">,
) {
  if (locale === "en") {
    for (const labels of [plugin?.translations?.en, pack?.translations?.en])
      if (labels && Object.hasOwn(labels, text)) return labels[text]!;
  }
  return text;
}
