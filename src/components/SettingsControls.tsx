import type { CSSProperties } from "react";
import { languages, type TargetLanguage } from "../language";
import Icon from "./Icon";

type ShortcutBinding = { kind: "modifierDoubleTap" } | { kind: "chord"; accelerator: string };

const targetLanguageNames = { ...languages, en: "English", ja: "日本語", ko: "한국어" };

function keycap(label: string, columns = label.length) {
  return <kbd key={label} style={{ "--key-columns": columns } as CSSProperties}>{label}</kbd>;
}

export function Shortcut({ binding }: { binding: ShortcutBinding }) {
  // “左”占两个半角字符的位置。
  if (binding.kind === "modifierDoubleTap") return <>双击 {keycap("左 Alt", 6)}</>;
  return <>{binding.accelerator.split("+").map(key => keycap(key === "Super" ? "Win" : key))}</>;
}

type LanguageProps = {
  language: TargetLanguage;
  disabled: boolean;
  onChange: (next: TargetLanguage) => void;
};

export function TargetLanguageSetting({ language, disabled, onChange }: LanguageProps) {
  const target = language === "auto" ? "zh-Hans" : language;
  return (
    <section className="setting">
      <div className="setting-row">
        <span className="tile service"><Icon name="translate" size={19} /></span>
        <div className="service-name">
          <h2><label htmlFor="target-language">目标语言</label></h2>
          <p id="language-help">{language === "auto"
            ? "英、日、韩译为简体中文，中文译为英语"
            : "划词、截图、输入和卡内查词统一生效"}</p>
        </div>
        <div className="language-select">
          <select id="target-language" aria-describedby="language-help" lang={target} value={language} disabled={disabled}
            onChange={event => onChange(event.currentTarget.value as TargetLanguage)}>
            {Object.entries(targetLanguageNames).map(([code, label]) => (
              <option key={code} lang={code === "auto" ? "zh-Hans" : code}
                data-code={code === "auto" ? undefined : code.slice(0, 2).toUpperCase()} value={code}>
                {label}
              </option>
            ))}
          </select>
          <Icon name="down" size={14} />
        </div>
      </div>
    </section>
  );
}
