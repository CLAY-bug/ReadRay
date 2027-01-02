import { memo } from "react";
import { useAppIcon, appIcons, type AppIcon } from "../appIcon";
import { useTheme, type Theme } from "../theme";
import AppearanceOptions from "./AppearanceOptions";

type Props = {
  disabled: boolean;
  resetFeedback: () => void;
  setError: (message: string) => void;
};

function AppearancePicker({ disabled, resetFeedback, setError }: Props) {
  const [theme, saveTheme] = useTheme();
  const [icon, saveIcon] = useAppIcon();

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

  return <AppearanceOptions disabled={disabled} theme={theme} setTheme={chooseTheme}
    icon={icon} icons={appIcons} setIcon={chooseIcon} />;
}

export default memo(AppearancePicker);
