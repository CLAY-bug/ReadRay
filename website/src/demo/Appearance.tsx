import { useState, type CSSProperties } from "react";
import { appIcons, type AppIcon } from "./icons";
import { themes, type Theme } from "../../../src/theme";
import Icon from "../../../src/components/Icon";

export type Appearance = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  icon: AppIcon;
  setIcon: (icon: AppIcon) => void;
};
type Props = Appearance & { disabled: boolean; resetFeedback: () => void };

const tabs = [
  { id: "theme", label: "外观主题" },
  { id: "app-icon", label: "应用图标" },
] as const;

export default function AppearancePicker({ disabled, resetFeedback, theme, setTheme, icon, setIcon }: Props) {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("theme");
  const nextTab = tab === "theme" ? "app-icon" : "theme";
  const brandLabel = nextTab === "app-icon" ? "更换应用图标" : "返回外观主题";

  return (
    <>
      <div className="brand">
        <button type="button" aria-label={brandLabel} disabled={disabled} onClick={() => setTab(nextTab)}>
          <img src={icon.src} width="42" height="42" fetchPriority="low" alt="" draggable={false} />
        </button>
        <h1>ReadRay</h1>
        <p>划词、截图或输入，随时回到原文</p>
      </div>

      <fieldset className="theme-picker" disabled={disabled}>
        <div className="appearance-tabs" role="tablist" aria-label="外观">
          {tabs.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={id + "-tab"}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              aria-controls={id + "-panel"}
              onClick={() => setTab(id)}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "theme"
                    : event.key === "End"
                      ? "app-icon"
                      : id === "theme"
                        ? "app-icon"
                        : "theme";
                setTab(next);
                document.getElementById(next + "-tab")?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div id="theme-panel" role="tabpanel" aria-labelledby="theme-tab" hidden={tab !== "theme"}>
          <div
            className="theme-options"
            style={
              {
                "--theme-index": themes.findIndex((option) => option.id === theme),
                "--theme-count": themes.length,
              } as CSSProperties
            }
          >
            {themes.map((option) => (
              <label key={option.id}>
                <input
                  type="radio"
                  name="theme"
                  value={option.id}
                  checked={theme === option.id}
                  onChange={() => {
                    resetFeedback();
                    setTheme(option.id);
                  }}
                />
                <span className="theme-preview" data-theme={option.id} aria-hidden="true">
                  <span>Aa</span>
                  <i />
                  <i />
                </span>
                <span className="theme-name">{option.name}</span>
                {theme === option.id && (
                  <span className="theme-check">
                    <Icon name="check" size={12} />
                  </span>
                )}
              </label>
            ))}
          </div>
        </div>
        <div id="app-icon-panel" role="tabpanel" aria-labelledby="app-icon-tab" hidden={tab !== "app-icon"}>
          <div
            className="theme-options icon-options"
            style={{ "--theme-count": appIcons.length } as CSSProperties}
          >
            {tab === "app-icon" &&
              appIcons.map((option) => (
                <label key={option.id}>
                  <input
                    type="radio"
                    name="app-icon"
                    value={option.id}
                    checked={icon.id === option.id}
                    onChange={() => {
                      resetFeedback();
                      setIcon(option);
                    }}
                  />
                  <img src={option.src} alt="" draggable={false} />
                  <span className="theme-name">{option.name}</span>
                  {icon.id === option.id && (
                    <span className="theme-check">
                      <Icon name="check" size={12} />
                    </span>
                  )}
                </label>
              ))}
          </div>
        </div>
      </fieldset>
    </>
  );
}
