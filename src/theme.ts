import { useEffect, useLayoutEffect, useState } from "react";

export const themes = [
  { id: "readray", name: "ReadRay" },
  { id: "linear", name: "Linear" },
  { id: "notion", name: "Notion" },
  { id: "apple", name: "Apple" },
  { id: "raycast", name: "Raycast" },
] as const;

export type Theme = typeof themes[number]["id"];
const storageKey = "readray.focus.theme";

export function readTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(storageKey);
    return themes.find(theme => theme.id === saved)?.id ?? "readray";
  } catch {
    return "readray";
  }
}

export function useTheme() {
  const [theme, setTheme] = useState(readTheme);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // 设置、预加载浮窗和已固定的卡片共用同源 WebView 存储。
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setTheme(readTheme());
    }
    window.addEventListener("storage", sync);
    setTheme(readTheme());
    return () => window.removeEventListener("storage", sync);
  }, []);

  function saveTheme(next: Theme) {
    window.localStorage.setItem(storageKey, next);
    setTheme(next);
  }

  return [theme, saveTheme] as const;
}

const motionKey = "readray.focus.reduceMotion";
function readMotion() {
  try { return window.localStorage.getItem(motionKey) === "true"; }
  catch { return false; }
}
export function useMotion() {
  const [reduce, setReduce] = useState(readMotion);
  useLayoutEffect(() => {
    document.documentElement.dataset.motion = reduce ? "reduce" : "auto";
  }, [reduce]);
  useEffect(() => {
    const sync = () => setReduce(readMotion());
    window.addEventListener("storage",sync);
    return () => window.removeEventListener("storage",sync);
  }, []);
  return [reduce, (next: boolean) => {
    window.localStorage.setItem(motionKey,String(next));
    setReduce(next);
  }] as const;
}
