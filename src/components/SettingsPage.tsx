import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Icon from "./Icon";
import About from "./About";
import { useMotion } from "../theme";
import AppearancePicker from "./AppearancePicker";
import Onboarding from "./Onboarding";
import SettingsPreview from "./SettingsPreview";
import Tooltip from "./Tooltip";
import { directCaptureEnabled, saveDirectCapture } from "../reading";
import { languages, useTargetLanguage, type TargetLanguage } from "../language";
import "./settings.css";

type Binding =
  | { kind: "modifierDoubleTap"; version: 2; modifier: "Alt"; side: "left" }
  | { kind: "chord"; version: 2; accelerator: string };
type Settings = {
  binding: Binding;
  shortcutError: string | null;
  captureBinding: Binding;
  captureError: string | null;
  model: string;
  keySource: "credential" | "environment" | "none";
};
type Recording = { binding: Binding | null; error: string | null };
type Action = "set_shortcut" | "save_api_key" | "clear_api_key";

const targetLanguageNames = { ...languages, en: "English", ja: "日本語", ko: "한국어" };

function keycap(label: string, columns = label.length) {
  return <kbd key={label} style={{ "--key-columns": columns } as CSSProperties}>{label}</kbd>;
}

export function Shortcut({ binding }: { binding: Binding }) {
  // “左”占两个半角字符的位置。
  if (binding.kind === "modifierDoubleTap") return <>双击 {keycap("左 Alt", 6)}</>;
  return <>{binding.accelerator.split("+").map(key => keycap(key === "Super" ? "Win" : key))}</>;
}

function TitleBar({ onboarding = false }: { onboarding?: boolean }) {
  return (
    <header className="titlebar">
      <div onMouseDown={event => {
        if (event.button === 0) void getCurrentWindow().startDragging().catch(console.error);
      }}>{!onboarding && "设置"}</div>
      <button aria-label="最小化" onClick={() => void getCurrentWindow().minimize().catch(console.error)}>
        <Icon name="minus" />
      </button>
      <button aria-label="关闭设置" onClick={() => void getCurrentWindow().close().catch(console.error)}>
        <Icon name="close" />
      </button>
    </header>
  );
}

const introDone = "readray.desktop.onboardingDone";

export default function SettingsPage() {
  const [language, saveLanguage] = useTargetLanguage();
  const target = language === "auto" ? "zh-Hans" : language;
  const [settings, setSettings] = useState<Settings>();
  const [firstRun, setFirstRun] = useState(() => {
    if (!isTauri()) return false;
    try { return window.localStorage.getItem(introDone) !== "true"; }
    catch { return true; }
  });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<Action>();
  const [recording, setRecording] = useState(false);
  const captureKey = useRef(false);
  const [motion, setMotion] = useMotion();
  const [direct, setDirect] = useState(directCaptureEnabled);
  useEffect(() => {
    const sync = () => setDirect(directCaptureEnabled());
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const [keyMode, setKeyMode] = useState<"collapsed" | "saved" | "edit" | "remove">("collapsed");
  const keyPanel = useRef<HTMLElement>(null);
  const keyToggle = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const configured = settings && settings.keySource !== "none";
  const fromEnvironment = settings?.keySource === "environment";
  const keyExpanded = !configured || keyMode !== "collapsed";

  const finishIntro = useCallback(() => {
    setFirstRun(false);
    try { localStorage.setItem(introDone, "true"); }
    catch { /* 本次仍然可以进入设置。 */ }
  }, []);

  useEffect(() => {
    // 已有凭据的用户以后主动移除密钥时，仍留在设置页。
    if (firstRun && configured) finishIntro();
  }, [firstRun, configured, finishIntro]);

  useLayoutEffect(() => {
    if (keyMode === "saved") keyPanel.current?.scrollIntoView({ block: "nearest" });
  }, [keyMode]);

  const refresh = useCallback(async () => {
    setSettings(await invoke<Settings>("get_settings"));
  }, []);

  function resetFeedback() {
    setError("");
    setStatus("");
  }

  const change = useCallback(async (command: Action, args: Record<string, unknown>, message: string) => {
    setBusy(command);
    resetFeedback();
    try {
      await invoke(command, args);
      if (command !== "set_shortcut") {
        setKey("");
        setKeyMode("collapsed");
      }
      await refresh();
      setStatus(message);
    } catch (e) {
      setError(String(e));
      await refresh().catch(() => {});
    } finally {
      setBusy(undefined);
    }
  }, [refresh]);

  useEffect(() => {
    void refresh().catch(e => setError(String(e)));
    const off = getCurrentWindow().listen<Recording>("readray://shortcut-recorded", ({ payload }) => {
      setRecording(false);
      if (payload.error) setError(payload.error);
      if (payload.binding) void change("set_shortcut", { binding: payload.binding, capture: captureKey.current }, "新快捷键已生效");
    });
    return () => { void off.then(unlisten => unlisten()); };
  }, [change, refresh]);

  useEffect(() => {
    if (!recording) return;
    function capture(e: KeyboardEvent) {
      e.preventDefault();
      void invoke("submit_shortcut_recording_key_event", {
        code: e.code, keyDown: e.type === "keydown",
      }).catch(e => setError(String(e)));
    }
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keyup", capture, true);
    return () => {
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keyup", capture, true);
    };
  }, [recording]);

  async function record(capture: boolean) {
    resetFeedback();
    if (keyMode === "remove") setKeyMode("saved");
    try {
      if (recording) {
        await invoke("cancel_shortcut_recording");
        setRecording(false);
      } else {
        captureKey.current = capture;
        setRecording(true);
        await invoke("begin_shortcut_recording");
      }
    } catch (e) {
      setRecording(false);
      setError(String(e));
    }
  }

  function showKeyActions(mode: "collapsed" | "saved") {
    setKeyMode(mode);
    setKey("");
    resetFeedback();
    keyToggle.current?.focus({ preventScroll: true });
  }

  const disabled = Boolean(busy) || recording;
  if (firstRun && !settings && !error) return <TitleBar onboarding />;
  if (firstRun && settings?.keySource === "none") {
    return (
      <div className="onboarding">
        <TitleBar onboarding />
        <Onboarding busy={disabled} error={error} onEdit={resetFeedback}
          onSave={apiKey => void change("save_api_key", { apiKey }, "验证通过，密钥已保存")}
          onSkip={() => { resetFeedback(); finishIntro(); }}
          onGetKey={() => {
            resetFeedback();
            void invoke("open_deepseek_keys").catch(e => setError(String(e)));
          }} />
      </div>
    );
  }
  return (
    <div className="preferences">
      <TitleBar />
      <div className="settings-body">
        <div className="settings-content" data-setup={settings?.keySource === "none" || undefined}>
          <AppearancePicker disabled={recording} resetFeedback={resetFeedback} setError={setError} />

          <section className="setting">
            <div className="setting-row">
              <span className="tile service"><Icon name="translate" size={19} /></span>
              <div className="service-name">
                <h2><label htmlFor="target-language">目标语言</label></h2>
                <p id="language-help">{language === "auto"
                  ? "英、日、韩译为简体中文，中文译为英语"
                  : "划词、截图、输入和卡内查词统一生效"}</p>
              </div>
              <div className="language-select">
                <select id="target-language" aria-describedby="language-help" lang={target} value={language} disabled={recording}
                  onChange={event => {
                    resetFeedback();
                    try { saveLanguage(event.currentTarget.value as TargetLanguage); }
                    catch { setError("无法保存目标语言，请检查应用的本地存储。"); }
                  }}>
                  {Object.entries(targetLanguageNames).map(([code, label]) => (
                    <option key={code} lang={code === "auto" ? "zh-Hans" : code}
                      data-code={code === "auto" ? undefined : code.slice(0, 2).toUpperCase()} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
                <Icon name="down" size={14} />
              </div>
            </div>
          </section>

          <section className="setting">
            {[false, true].map(shot => {
              const id = shot ? "capture-shortcut" : "selection-shortcut";
              const active = recording && captureKey.current === shot;
              const problem = shot ? settings?.captureError : settings?.shortcutError;
              return <div className="hotkey" key={String(shot)}>
                <div className="setting-row">
                  <span className="tile keyboard"><Icon name={shot ? "scan" : "keyboard"} size={18} /></span>
                  <div className="shortcut-name">
                    <h2 id={id + "-title"}>{shot ? "截图快捷键" : "划词快捷键"}</h2>
                    {active && <p className="record-help" role="status">按组合键{!shot && "或双击左 Alt"}，按 Esc 取消</p>}
                  </div>
                  <button className="shortcut" id={id} aria-labelledby={id + "-title " + id}
                    disabled={!!busy || !settings || (recording && !active)}
                    onClick={() => void record(shot)} aria-pressed={active}>
                    {active ? <>取消录制 <Icon name="close" /></> :
                      <>{settings && <Shortcut binding={shot ? settings.captureBinding : settings.binding} />}<Icon name="edit" size={14} /></>}
                  </button>
                </div>
                {problem && !active && <p className="shortcut-error">{problem}</p>}
              </div>;
            })}
            <label className="capture-option">
              <span>
                <span id="capture-title">手动框选后直接翻译</span>
                <span id="capture-help">开启后跳过预览，将框选图片发送给 DeepSeek</span>
              </span>
              <input type="checkbox" role="switch" aria-labelledby="capture-title" aria-describedby="capture-help"
                checked={direct} disabled={disabled} onChange={e => {
                  resetFeedback();
                  try { saveDirectCapture(e.target.checked); setDirect(e.target.checked); }
                  catch { setError("无法保存截图偏好。"); }
                }} />
            </label>
          </section>

          <section className="setting key-panel" ref={keyPanel} aria-labelledby="api-title"
            onKeyDown={e => {
              if (e.key === "Escape" && configured && keyExpanded && !disabled) {
                showKeyActions(keyMode === "saved" ? "collapsed" : "saved");
              }
            }}>
            <div className="setting-row key-header">
              <span className="tile service"><Icon name="key" size={18} /></span>
              <div className="service-name">
                <h2 id="api-title">DeepSeek API Key</h2>
                <p>{settings?.model}</p>
              </div>
              <small className={configured ? "configured" : ""}>
                {!settings ? "读取中" : fromEnvironment ? "环境变量" : configured ? "已配置" : "未配置"}
              </small>
              {configured && <button className="key-toggle" ref={keyToggle} disabled={disabled}
                aria-label="管理 DeepSeek API Key" aria-expanded={keyExpanded} aria-controls="key-controls"
                onClick={() => showKeyActions(keyExpanded ? "collapsed" : "saved")}>
                <Icon name="down" />
              </button>}
            </div>
            <div className="key-controls" id="key-controls" hidden={!keyExpanded || !settings}>
              {configured && (keyMode === "saved" || keyMode === "collapsed") ? (
                <>
                  <span className="saved-key" aria-label="密钥已隐藏">
                    <Icon name="key" /><span aria-hidden="true">••••••••••••</span>
                  </span>
                  <button disabled={disabled} onClick={() => { resetFeedback(); setKeyMode("edit"); }}>更换密钥</button>
                  <button className="delete" disabled={disabled} aria-label="移除密钥" data-hint={fromEnvironment ? "停用环境密钥" : "移除密钥"}
                    onClick={() => { resetFeedback(); setKeyMode("remove"); }}>
                    <Icon name="trash" />
                  </button>
                </>
              ) : configured && keyMode === "remove" ? (
                <>
                  <span>{fromEnvironment ? "停用环境密钥？" : "移除已保存的密钥？"}</span>
                  <button disabled={disabled} onClick={() => showKeyActions("saved")}>取消</button>
                  <button className="danger" disabled={disabled} onClick={() =>
                    void change("clear_api_key", {}, fromEnvironment ? "已停用环境密钥" : "已移除密钥")
                  }>确认移除</button>
                </>
              ) : (
                <form onSubmit={e => {
                  e.preventDefault();
                  if (!disabled && key.trim()) void change("save_api_key", { apiKey: key }, "验证通过，密钥已保存");
                }}>
                  <label className="key-input">
                    <Icon name="key" />
                    <input type="password" aria-labelledby="api-title" autoComplete="off" spellCheck={false}
                      maxLength={2048} autoFocus={keyMode === "edit"} disabled={disabled}
                      placeholder={configured ? "粘贴新密钥" : "粘贴 API Key"} value={key}
                      onChange={e => { setKey(e.target.value); resetFeedback(); }} />
                  </label>
                  {configured && <button type="button" disabled={disabled} onClick={() => showKeyActions("saved")}>取消</button>}
                  <button className="primary" disabled={!key.trim() || disabled}>
                    {busy === "save_api_key" ? "验证中…" : "验证并保存"}
                  </button>
                </form>
              )}
            </div>
          </section>

          <details className="privacy" onToggle={e => {
            if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest" });
          }}>
            <summary>
              <Icon name="shield" size={17} />
              <span>数据与隐私</span>
              <span>DeepSeek 在线翻译 · 语音合成按字符计费</span>
              <Icon name="down" />
            </summary>
            <dl>
              <dt>翻译数据</dt>
              <dd>选区与必要语境会发送给 DeepSeek。单击自动选区、粘贴或拖入的图片仅在预览确认后发送。</dd>
              <dt>语音服务</dt>
              <dd>预览示例离线播放。朗读优先使用已有音频，仅在合成时将朗读文字发给 DeepSeek TTS（海星女声），按字符计费。</dd>
              <dt>版本更新</dt>
              <dd>通过 GitHub Releases 检查更新，不发送翻译内容或密钥。确认后才下载安装包。</dd>
              <dt>本地存储</dt>
              <dd>{fromEnvironment ? "当前使用环境密钥" : "密钥由 Windows 凭据管理器保存"}。翻译和语音仅缓存在内存中，退出时清空。</dd>
            </dl>
          </details>
        </div>
        <SettingsPreview target={target} motion={motion} toggleMotion={() => {
          try { setMotion(!motion); } catch { setError("无法保存动画设置。"); }
        }} />
      </div>
      <footer>
        <About disabled={disabled} />
        <span className="settings-feedback" aria-live="polite">
          {error ? <span className="error" role="alert"><Icon name="alert" />{error}</span> :
            status ? <span className="success"><Icon name="check" />{status}</span> :
            "关闭设置后，ReadRay 仍在系统托盘运行"}
        </span>
      </footer>
      <Tooltip />
    </div>
  );
}
