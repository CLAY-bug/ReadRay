import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { version } from "../../package.json";
import Icon from "./Icon";
import "./about.css";

const ray = "M5.65 9.5C7.2 10.42 9.5 9.35 10.72 7.42Q11.22 6.59 11.68 7.35Q12.4 8.18 13.02 7.07Q13.17 6.62 13.58 6.98C15.1 8.03 17.25 7.51 19.52 5.61Q19.85 5.32 19.86 5.85C19.44 10.11 16.94 11.78 14.18 13.02C12.54 13.8 12.46 15.07 11.51 16.47C10.68 17.65 9.38 18.07 8.15 17.54C7.23 17.13 6.74 16.18 7.16 15.34Q7.4 14.88 7.56 15.34C7.93 16.43 9.34 16.57 10.04 15.61C11.08 14.16 9.67 13.8 8.44 13.32C6.87 12.68 5.53 11.38 5.36 9.75Q5.31 9.32 5.65 9.5Z";

type Action = "sync" | "check" | "download" | "install" | "releases";
type UpdateState = {
  current: string;
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing";
  version?: string | null;
  notes?: string | null;
  canInstall?: boolean;
  progress?: number | null;
  error?: string | null;
};

function useUpdates() {
  const [state, setState] = useState<UpdateState>({ phase: "idle", current: version });
  function run(action: Action) {
    void invoke("update_app", { action }).catch(() => {
      setState(old => ({ ...old, error: action === "releases" ? "无法打开发布页。" : "暂时无法更新，请稍后重试。" }));
    });
  }
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    let timer: number | undefined;
    void getCurrentWindow().listen<UpdateState>("readray://update", ({ payload }) => {
      if (!disposed) setState(payload);
    }).then(unlisten => {
      if (disposed) return unlisten();
      stop = unlisten;
      // 先订阅再获取快照，重开设置也能衔接正在下载的安装包。
      run("sync");
      timer = window.setInterval(() => run("sync"), 12 * 60 * 60 * 1000);
    }).catch(() => setState(old => ({ ...old, error: "请重新打开设置后重试。" })));
    return () => {
      disposed = true;
      stop?.();
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (state.phase !== "current") return;
    const timer = window.setTimeout(() => setState(old =>
      old.phase === "current" ? { ...old, phase: "idle" } : old), 2600);
    return () => window.clearTimeout(timer);
  }, [state.phase]);
  return { state, run };
}

function updateAction({ phase, canInstall, error, progress }: UpdateState): { label: string; action?: Action } {
  switch (phase) {
    case "checking": return { label: "正在检查…" };
    case "current": return { label: "已是最新版本" };
    case "available": return canInstall
      ? { label: error ? "重试下载" : "立即更新", action: "download" }
      : { label: "前往发布页", action: "releases" };
    case "downloading": return { label: progress == null ? "正在下载…" : `正在下载 ${progress}%` };
    case "ready": return { label: "重启并更新", action: "install" };
    case "installing": return { label: "正在启动安装程序…" };
    case "idle": return { label: error ? "重新检查" : "检查更新", action: "check" };
  }
}

export function AboutPanel({ state, run }: { state: UpdateState; run: (action: Action) => void }) {
  const [expanded, setExpanded] = useState(false);
  const { label, action } = updateAction(state);
  const downloading = state.phase === "downloading";
  return (
    <section id="about-readray" className="about-panel" role="dialog" aria-label="关于 ReadRay">
      <div className="about-brand">
        <svg width="23" height="20" viewBox="4 4 17 15" fill="currentColor" aria-hidden="true"><path d={ray} /></svg>
        <strong>ReadRay</strong>
        <span>v{state.current}</span>
      </div>
      {state.version && <>
        <div className="about-release">
          <span>新版本 v{state.version}</span>
          {state.notes && <button aria-expanded={expanded} aria-controls="about-notes" onClick={() => setExpanded(!expanded)}>
            更新内容 <Icon name="down" size={14} />
          </button>}
        </div>
        {state.notes && <div id="about-notes" className="about-notes" aria-hidden={!expanded}>
          <div tabIndex={expanded ? 0 : -1}>{state.notes}</div>
        </div>}
      </>}
      {state.error && <p className="about-error" role="alert">{state.error}</p>}
      <button className={"about-action" + (state.version ? " primary" : "")}
        disabled={!action} onClick={() => action && run(action)} aria-live={downloading ? "off" : "polite"}>
        {downloading && <progress aria-label="下载进度" value={state.progress ?? undefined} max="100" />}
        <span>{label}</span>
      </button>
    </section>
  );
}

export default function About({ disabled }: { disabled: boolean }) {
  const { state, run } = useUpdates();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hint = state.phase === "ready" ? "重启并更新 ReadRay" :
    state.phase === "downloading" ? "正在下载更新" :
    state.version ? "ReadRay 有可用更新" : "关于 ReadRay";
  useEffect(() => {
    if (!open) return;
    const events = new AbortController();
    const { signal } = events;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, { signal, capture: true });
    document.addEventListener("focusin", outside, { signal });
    window.addEventListener("blur", () => setOpen(false), { signal });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
    }, { signal });
    return () => events.abort();
  }, [open]);
  return (
    <div className="about" ref={root}>
      <button ref={trigger} className="about-trigger" disabled={disabled} data-update={state.version ? "" : undefined}
        aria-label={state.version ? "关于 ReadRay，" + hint : hint} data-hint={open ? undefined : hint}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? "about-readray" : undefined}
        onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round">
          <circle cx="12" cy="12" r="9.75" pathLength="100" strokeWidth="1.85" />
          <path className="about-ray" d={ray} fill="currentColor" stroke="none" />
          <path className="about-arrow" d="M12 16.7V7.65M7.8 11.8 12 7.5l4.2 4.3" strokeLinejoin="round" strokeWidth="2.1" />
        </svg>
      </button>
      {open && <AboutPanel key={state.version} state={state} run={run} />}
    </div>
  );
}
