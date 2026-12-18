import { useEffect, useState } from "react";

export const languages = {
  auto: "自动",
  "zh-Hans": "简体中文",
  en: "英语",
  ja: "日语",
  ko: "韩语",
} as const;

export type TargetLanguage = keyof typeof languages;
export type ResolvedLanguage = Exclude<TargetLanguage, "auto">;
const key = "readray.desktop.targetLanguage";

export function readTargetLanguage(): TargetLanguage {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved && Object.prototype.hasOwnProperty.call(languages, saved)) return saved as TargetLanguage;
  } catch { /* Storage may be unavailable during startup. */ }
  return "auto";
}

export function useTargetLanguage() {
  const [language, setLanguage] = useState(readTargetLanguage);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setLanguage(readTargetLanguage());
    };
    window.addEventListener("storage", sync);
    setLanguage(readTargetLanguage());
    return () => window.removeEventListener("storage", sync);
  }, []);

  return [language, (next: TargetLanguage) => {
    window.localStorage.setItem(key, next);
    setLanguage(next);
  }] as const;
}
