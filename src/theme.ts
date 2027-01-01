import { useCallback, useEffect, useLayoutEffect, useState } from "react";

export const themes = [
  { id: "readray", name: "青岚" },
  { id: "linear", name: "夜泊" },
  { id: "notion", name: "留白" },
  { id: "apple", name: "晴海" },
  { id: "raycast", name: "晚照" },
] as const;

export type Theme = typeof themes[number]["id"];
const storageKey = "readray.desktop.theme";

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

const motionKey = "readray.desktop.reduceMotion";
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
  const saveMotion = useCallback((next: boolean) => {
    window.localStorage.setItem(motionKey,String(next));
    setReduce(next);
  }, []);
  return [reduce, saveMotion] as const;
}
