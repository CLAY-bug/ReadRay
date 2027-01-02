import { useState, type CSSProperties } from "react";
import { themes, type Theme } from "../theme";
import Icon from "./Icon";

type IconOption = { id: string; name: string; src: string };

export type Appearance<T extends IconOption> = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  icon: T;
  setIcon: (icon: T) => void;
};

type Props<T extends IconOption> = Appearance<T> & {
  icons: readonly T[];
  disabled: boolean;
  deferIcons?: boolean;
};

const tabs = [
  { id: "theme", label: "外观主题" },
  { id: "app-icon", label: "应用图标" },
] as const;

export default function AppearanceOptions<T extends IconOption>({
  disabled, theme, setTheme, icon, setIcon, icons, deferIcons = false,
}: Props<T>) {
  const [tab, setTab] = useState<typeof tabs[number]["id"]>("theme");
  const nextTab = tab === "theme" ? "app-icon" : "theme";
  const brandLabel = nextTab === "app-icon" ? "更换应用图标" : "返回外观主题";

  return <>
    <div className="brand">
      <button type="button" aria-label={brandLabel}
        disabled={disabled} onClick={() => setTab(nextTab)}>
        <img src={icon.src} width="42" height="42" fetchPriority={deferIcons ? "low" : undefined} alt="" draggable={false} />
      </button>
      <h1>ReadRay</h1>
      <p>划词、截图或输入，随时回到原文</p>
    </div>

    <fieldset className="theme-picker" disabled={disabled}>
      <div className="appearance-tabs" role="tablist" aria-label="外观">
        {tabs.map(({ id, label }) => (
          <button key={id} type="button" role="tab" id={id + "-tab"} aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1} aria-controls={id + "-panel"} onClick={() => setTab(id)}
            onKeyDown={event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? "theme" : event.key === "End" ? "app-icon"
                : id === "theme" ? "app-icon" : "theme";
              setTab(next);
              document.getElementById(next + "-tab")?.focus();
            }}>{label}</button>
        ))}
      </div>
      <div id="theme-panel" role="tabpanel" aria-labelledby="theme-tab" hidden={tab !== "theme"}>
        <div className="theme-options" style={{
          "--theme-index": themes.findIndex(option => option.id === theme),
          "--theme-count": themes.length,
        } as CSSProperties}>
          {themes.map(option => (
            <label key={option.id}>
              <input type="radio" name="theme" value={option.id} checked={theme === option.id}
                onChange={() => setTheme(option.id)} />
              <span className="theme-preview" data-theme={option.id} aria-hidden="true">
                <span>Aa</span><i /><i />
              </span>
              <span className="theme-name">{option.name}</span>
              {theme === option.id && <span className="theme-check"><Icon name="check" size={12} /></span>}
            </label>
          ))}
        </div>
      </div>
      <div id="app-icon-panel" role="tabpanel" aria-labelledby="app-icon-tab" hidden={tab !== "app-icon"}>
        <div className="theme-options icon-options" style={{ "--theme-count": icons.length } as CSSProperties}>
          {(!deferIcons || tab === "app-icon") && icons.map(option => (
            <label key={option.id}>
              <input type="radio" name="app-icon" value={option.id} checked={icon.id === option.id}
                onChange={() => setIcon(option)} />
              <img src={option.src} loading={tab === "app-icon" ? "eager" : "lazy"} alt="" draggable={false} />
              <span className="theme-name">{option.name}</span>
              {icon.id === option.id && <span className="theme-check"><Icon name="check" size={12} /></span>}
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  </>;
}
