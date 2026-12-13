import { createRoot } from "react-dom/client";
import { installDesktopContextMenuGuard } from "./desktopContextMenu";
import { readTheme } from "./theme";
import "./App.css";

installDesktopContextMenuGuard();
document.documentElement.dataset.theme = readTheme();
const overlay = new URLSearchParams(location.search).get("view") === "overlay";
document.body.className = overlay ? "overlay" : "settings";
const root = createRoot(document.getElementById("root")!);

async function start() {
  if (overlay) {
    const { default: Translation } = await import("./App");
    root.render(<Translation />);
  } else {
    const { default: Settings } = await import("./components/SettingsPage");
    root.render(<Settings />);
  }
}

void start();
