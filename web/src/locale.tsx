import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { UiManifest } from "./api";
import { english } from "./translations";

export type Locale = "zh-CN" | "en";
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

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(() => {
    try {
      return localStorage.getItem(localeKey) === "en" ? "en" : "zh-CN";
    } catch {
      return "zh-CN";
    }
  });
  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      localStorage.setItem(localeKey, locale);
    } catch {
      /* The current tab can still switch languages. */
    }
  }, [locale]);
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
  pack?: UiManifest["packs"][number],
) {
  const labels = pack?.translations?.en;
  return locale === "en" && labels && Object.hasOwn(labels, text)
    ? labels[text]!
    : text;
}
