import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Icon from "./Icon";
import { themes, useTheme, type Theme } from "../theme";
import ExplanationResultContent from "./ExplanationResultContent";
import { useMotion } from "../theme";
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
// Local examples only. Changing a setting must never trigger a translation.
const preview = {
  "zh-Hans": {source:"make it", meaning:"成功到达", example:"We made it to the top.", translation:"我们成功登顶了。"},
  en: {source:"成功到达", meaning:"make it", example:"我们成功登顶了。", translation:"We made it to the top."},
  ja: {source:"成功到达", meaning:"たどり着く", example:"我们成功登顶了。", translation:"私たちは山頂にたどり着きました。"},
  ko: {source:"成功到达", meaning:"무사히 도착하다", example:"我们成功登顶了。", translation:"우리는 정상에 무사히 도착했습니다."},
};
type Recording = { binding: Binding | null; error: string | null };
type Action = "set_shortcut" | "save_api_key" | "clear_api_key";

export function Shortcut({ binding }: { binding: Binding }) {
  if (binding.kind === "modifierDoubleTap") return <>双击 <kbd>左 Alt</kbd></>;
  return <>{binding.accelerator.split("+").map(key =>
    <kbd key={key}>{key === "Super" ? "Win" : key}</kbd>)}</>;
}

function TitleBar() {
  return (
    <header className="titlebar">
      <div onMouseDown={event => {
        if (event.button === 0) void getCurrentWindow().startDragging().catch(console.error);
      }}>设置</div>
      <button aria-label="最小化" onClick={() => void getCurrentWindow().minimize().catch(console.error)}>
        <Icon name="minus" />
      </button>
      <button aria-label="关闭设置" onClick={() => void getCurrentWindow().close().catch(console.error)}>
        <Icon name="close" />
      </button>
    </header>
  );
}

export default function SettingsPage() {
  const [theme, saveTheme] = useTheme();
  const [language, saveLanguage] = useTargetLanguage();
  const target = language === "auto" ? "zh-Hans" : language;
  const sample = preview[target];
  const [settings, setSettings] = useState<Settings>();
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
  const [expanded, setExpanded] = useState(false);
  const [keyMode, setKeyMode] = useState<"saved" | "edit" | "remove">("saved");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const configured = settings && settings.keySource !== "none";
  const fromEnvironment = settings?.keySource === "environment";

  const refresh = useCallback(async () => {
    setSettings(await invoke<Settings>("get_settings"));
  }, []);

  function resetFeedback() {
    setError("");
    setStatus("");
  }

  function chooseTheme(next: Theme) {
    resetFeedback();
    try {
      saveTheme(next);
    } catch {
      setError("无法保存外观，请检查应用的本地存储。");
    }
  }

  const change = useCallback(async (command: Action, args: Record<string, unknown>, message: string) => {
    setBusy(command);
    resetFeedback();
    try {
      await invoke(command, args);
      if (command !== "set_shortcut") {
        setKey("");
        setKeyMode("saved");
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

  function cancelKeyChange() {
    setKeyMode("saved");
    setKey("");
    resetFeedback();
  }

  const disabled = Boolean(busy) || recording;
  return (
    <div className="preferences">
      <TitleBar />
      <div className="settings-body">
        <div className="settings-content">
          <div className="brand">
            <img src="/branding/readray-startup-icon.png" width="56" height="56" alt="" />
            <h1>ReadRay</h1>
            <p>划词、截图或输入，随时回到原文</p>
          </div>

          <fieldset className="theme-picker" disabled={recording}>
            <legend>外观主题</legend>
            <div className="theme-options">
              {themes.map(option => (
                <label key={option.id}>
                  <input type="radio" name="theme" value={option.id} checked={theme === option.id}
                    onChange={() => chooseTheme(option.id)} />
                  <span className="theme-preview" data-theme={option.id} aria-hidden="true">
                    <span>Aa</span><i /><i />
                  </span>
                  <span className="theme-name">{option.name}</span>
                  {theme === option.id && <span className="theme-check"><Icon name="check" size={12} /></span>}
                </label>
              ))}
            </div>
          </fieldset>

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
                <select id="target-language" aria-describedby="language-help" value={language} disabled={recording}
                  onChange={event => {
                    resetFeedback();
                    try { saveLanguage(event.currentTarget.value as TargetLanguage); }
                    catch { setError("无法保存目标语言，请检查应用的本地存储。"); }
                  }}>
                  {Object.entries(languages).map(([code, label]) => <option value={code} key={code}>{label}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </div>
          </section>

          <section className="setting">
            {[false,true].map(shot => {
              const active = recording && captureKey.current === shot;
              const problem = shot ? settings?.captureError : settings?.shortcutError;
              return <div className="hotkey" key={String(shot)}>
                <div className="setting-row">
                  <span className="tile keyboard"><Icon name={shot ? "scan" : "keyboard"} size={18} /></span>
                  <h2>{shot ? "截图快捷键" : "划词快捷键"}</h2>
                  <button className="shortcut" disabled={!!busy || !settings || (recording && !active)}
                    onClick={() => void record(shot)} aria-pressed={active} title={active ? "取消录制" : "点击录制新的快捷键"}>
                    {active ? <>取消录制 <Icon name="close" /></> :
                      <>{settings && <Shortcut binding={shot ? settings.captureBinding : settings.binding} />}<Icon name="edit" size={14} /></>}
                  </button>
                </div>
                {active && <p className="record-help" role="status">按组合键{!shot && "或双击左 Alt"}，按 Esc 取消。</p>}
                {problem && !active && <p className="shortcut-error">{problem}</p>}
              </div>;
            })}
          </section>

          <section className="setting" aria-labelledby="api-title">
            <div className="setting-row">
              <span className="tile service"><Icon name="key" size={18} /></span>
              <div className="service-name">
                <h2 id="api-title">DeepSeek API Key</h2>
                <p>{settings?.model}</p>
              </div>
              <small className={configured ? "configured" : ""}>
                {!settings ? "读取中" : fromEnvironment ? "环境变量" : configured ? "已配置" : "未配置"}
              </small>
            </div>
            <div className="key-controls">
              {configured && keyMode === "saved" ? (
                <>
                  <span className="saved-key" aria-label="密钥已隐藏">
                    <Icon name="key" /><span aria-hidden="true">••••••••••••</span>
                  </span>
                  <button disabled={disabled} onClick={() => { resetFeedback(); setKeyMode("edit"); }}>更换密钥</button>
                  <button className="delete" disabled={disabled} aria-label="移除密钥" title="移除密钥"
                    onClick={() => { resetFeedback(); setKeyMode("remove"); }}>
                    <Icon name="trash" />
                  </button>
                </>
              ) : configured && keyMode === "remove" ? (
                <>
                  <span>{fromEnvironment ? "停用环境密钥？" : "移除已保存的密钥？"}</span>
                  <button disabled={disabled} onClick={cancelKeyChange}>取消</button>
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
                      onChange={e => { setKey(e.target.value); resetFeedback(); }}
                      onKeyDown={e => { if (e.key === "Escape" && configured) cancelKeyChange(); }} />
                  </label>
                  {configured && <button type="button" disabled={disabled} onClick={cancelKeyChange}>取消</button>}
                  <button className="primary" disabled={!key.trim() || disabled}>
                    {busy === "save_api_key" ? "验证中…" : "验证并保存"}
                  </button>
                </form>
              )}
            </div>
          </section>

          <label className="direct-option">
            <input type="checkbox" checked={direct} disabled={disabled} onChange={e => {
              try { saveDirectCapture(e.target.checked); setDirect(e.target.checked); }
              catch { setError("无法保存截图偏好。"); }
            }}/>
            手动框选后直接发送给 DeepSeek 翻译
          </label>
          <div className="privacy">
            <Icon name="shield" />
            <p>选区与必要语境会发送给 DeepSeek。固定区域、粘贴或拖入的图片仅在预览确认后发送。<br />
              点击朗读时优先播放已有音频。需要合成时，只将朗读文字发给 DeepSeek TTS（海星女声），按字符计费。<br />
              {fromEnvironment ? "当前使用环境密钥" : "密钥由 Windows 凭据管理器保存"}，翻译和语音仅缓存在内存中，退出时清空。</p>
          </div>
        </div>
        <aside className="preview">
          <div className="preview-title"><i className="fold"/>实时预览</div>
          <div className="preview-stage">
            <article className="card" data-stage="result" key={theme}>
              <ExplanationResultContent pin={<span className="pin" aria-hidden="true"><Icon name="pin" size={18}/></span>}
                expanded={expanded} toggle={() => setExpanded(!expanded)} highlightText={sample.source}
                result={{kind:"phrase",sourceText:sample.source,learningTargetText:sample.source,
                  targetLanguage:target, basicMeaning:sample.meaning,
                  examples:[{en:sample.example,zh:sample.translation}]}}/>
            </article>
          </div>
          <label className="motion"><input type="checkbox" checked={motion}
            onChange={() => {try {setMotion(!motion);} catch {setError("无法保存动画设置。");}}}/>减少动态效果</label>
        </aside>
      </div>
      <footer aria-live="polite">
        {error ? <span className="error" role="alert"><Icon name="alert" />{error}</span> :
          status ? <span className="success"><Icon name="check" />{status}</span> :
          <span><Icon name="tray" />关闭设置后，ReadRay 仍在系统托盘运行</span>}
      </footer>
    </div>
  );
}
