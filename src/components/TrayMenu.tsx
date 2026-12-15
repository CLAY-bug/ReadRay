import { useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMotion, useTheme } from "../theme";
import Icon from "./Icon";
import "./trayMenu.css";

type Action = "capture" | "input" | "settings" | "exit" | "dismiss";

function activate(action: Action) {
  void invoke("tray_action", { action }).catch(console.error);
}

export default function TrayMenu() {
  useTheme();
  useMotion();
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = menu.current!;
    const items = Array.from(panel.querySelectorAll("button"));
    let index = -1;
    function clear() {
      if (index >= 0) delete items[index].dataset.current;
      index = -1;
    }
    function reset() {
      clear();
      panel.focus({ preventScroll: true });
    }
    function resumePointer() {
      if (index >= 0) reset();
    }
    function navigate(event: KeyboardEvent) {
      let next: number;
      switch (event.key) {
        case "Escape": event.preventDefault(); activate("dismiss"); return;
        case "Enter":
        case " ":
          event.preventDefault();
          if (!event.repeat) items[Math.max(index, 0)].click();
          return;
        case "Home": next = 0; break;
        case "End": next = items.length - 1; break;
        case "ArrowUp": next = index - 1; break;
        case "ArrowDown": next = index + 1; break;
        case "Tab": next = index + (event.shiftKey ? -1 : 1); break;
        default: return;
      }
      event.preventDefault();
      clear();
      index = next < 0 ? items.length - 1 : next % items.length;
      // 系统托盘保留焦点时 :focus-visible 不生效。
      items[index].dataset.current = "";
      items[index].focus();
    }
    reset();
    window.addEventListener("tray-open", reset);
    window.addEventListener("keydown", navigate);
    panel.addEventListener("pointermove", resumePointer);
    return () => {
      window.removeEventListener("tray-open", reset);
      window.removeEventListener("keydown", navigate);
      panel.removeEventListener("pointermove", resumePointer);
    };
  }, []);

  return <div className="tray-panel" role="menu" aria-label="ReadRay" ref={menu} tabIndex={-1}>
    <button role="menuitem" onClick={() => activate("capture")}>
      <Icon name="scan" />截图翻译
    </button>
    <button role="menuitem" onClick={() => activate("input")}>
      <Icon name="edit" />输入或粘贴
    </button>
    <div role="separator" />
    <button role="menuitem" onClick={() => activate("settings")}>
      <Icon name="settings" />设置
    </button>
    <button role="menuitem" className="tray-exit" onClick={() => activate("exit")}>
      <Icon name="power" />退出
    </button>
  </div>;
}
