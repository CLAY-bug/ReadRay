import { useState, type CSSProperties } from "react";
import { appIcons, useAppIcon, type AppIcon } from "../appIcon";
import { themes, useTheme, type Theme } from "../theme";
import Icon from "./Icon";

type Props = {
  disabled: boolean;
  resetFeedback: () => void;
  setError: (message: string) => void;
};

const tabs = [
  { id: "theme", label: "外观主题" },
  { id: "app-icon", label: "应用图标" },
] as const;

export default function AppearancePicker({ disabled, resetFeedback, setError }: Props) {
  const [tab, setTab] = useState<typeof tabs[number]["id"]>("theme");
  const [theme, saveTheme] = useTheme();
  const [icon, saveIcon] = useAppIcon();
  const nextTab = tab === "theme" ? "app-icon" : "theme";
  const brandLabel = nextTab === "app-icon" ? "更换应用图标" : "返回外观主题";

  function chooseTheme(next: Theme) {
    resetFeedback();
    try {
      saveTheme(next);
    } catch {
      setError("无法保存外观，请检查应用的本地存储。");
    }
  }

  async function chooseIcon(next: AppIcon) {
    resetFeedback();
    try {
      await saveIcon(next);
    } catch (e) {
      setError(typeof e === "string" ? e : "无法保存应用图标。");
    }
  }

  return <>
    <div className="brand">
      <button type="button" aria-label={brandLabel}
        disabled={disabled} onClick={() => setTab(nextTab)}>
        <img src={icon.src} width="42" height="42" alt="" draggable={false} />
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
                onChange={() => chooseTheme(option.id)} />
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
        <div className="theme-options icon-options" style={{ "--theme-count": appIcons.length } as CSSProperties}>
          {appIcons.map(option => (
            <label key={option.id}>
              <input type="radio" name="app-icon" value={option.id} checked={icon.id === option.id}
                onChange={() => void chooseIcon(option)} />
              <img src={option.src} alt="" draggable={false} />
              <span className="theme-name">{option.name}</span>
              {icon.id === option.id && <span className="theme-check"><Icon name="check" size={12} /></span>}
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  </>;
}
