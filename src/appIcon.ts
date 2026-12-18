import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useState } from "react";

export const appIcons = [
  { id: "paper", name: "纸鳐", src: "/branding/readray-startup-icon.png" },
  { id: "blue", name: "蓝印", src: "/branding/paper-ray-blue.png" },
  { id: "vermilion", name: "朱笺", src: "/branding/paper-ray-vermilion.png" },
  { id: "moon", name: "捧月", src: "/branding/paper-ray-moon.png" },
  { id: "reader", name: "小书迷", src: "/branding/paper-ray-reader.png" },
] as const;

export type AppIcon = typeof appIcons[number];

export function resolveIcon(id: unknown): AppIcon {
  return appIcons.find(option => option.id === id) ?? appIcons[0];
}

// 桌面端以启动时加载的原生配置为准。仅在独立浏览器预览时使用本地存储。
const previewKey = "readray.desktop.appIcon";
function initialIcon() {
  try {
    if (!isTauri()) return resolveIcon(window.localStorage.getItem(previewKey));
  } catch { /* 本地存储不可用时仍可预览。 */ }
  return appIcons[0];
}

export function useAppIcon() {
  const [icon, setIcon] = useState<AppIcon>(initialIcon);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--app-icon", `url("${icon.src}")`);
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon) favicon.href = icon.src;
  }, [icon]);

  useEffect(() => {
    if (!isTauri()) {
      const sync = (event: StorageEvent) => {
        if (event.key === previewKey || event.key === null) setIcon(initialIcon());
      };
      window.addEventListener("storage", sync);
      return () => window.removeEventListener("storage", sync);
    }
    // 先订阅再读初值，新建浮窗时不会错过同时发生的切换。
    let stale = false;
    const off = listen<string>("readray://app-icon-changed", ({ payload }) => {
      stale = true;
      setIcon(resolveIcon(payload));
    });
    void off.then(() => invoke<string>("get_app_icon")).then(id => {
      if (!stale) setIcon(resolveIcon(id));
    }).catch(() => {});
    return () => {
      stale = true;
      void off.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);

  async function saveIcon(next: AppIcon) {
    if (isTauri()) await invoke("set_app_icon", { icon: next.id });
    else window.localStorage.setItem(previewKey, next.id);
    setIcon(next);
  }
  return [icon, saveIcon] as const;
}
