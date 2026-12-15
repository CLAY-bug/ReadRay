import { createRoot } from "react-dom/client";
import { installDesktopContextMenuGuard } from "./desktopContextMenu";
import { readTheme } from "./theme";
import "./App.css";

installDesktopContextMenuGuard();
document.documentElement.dataset.theme = readTheme();
const view = new URLSearchParams(location.search).get("view");
document.body.className = view === "overlay" || view === "tray-menu" ? view : "settings";
const root = createRoot(document.getElementById("root")!);

async function start() {
  if (view === "tray-menu") {
    const { default: TrayMenu } = await import("./components/TrayMenu");
    root.render(<TrayMenu />);
  } else if (view === "overlay") {
    const { default: Translation } = await import("./App");
    root.render(<Translation />);
  } else {
    const { default: Settings } = await import("./components/SettingsPage");
    root.render(<Settings />);
  }
}

void start();
