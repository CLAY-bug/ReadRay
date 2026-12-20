import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { languages, type TargetLanguage } from "../../../src/language";
import Icon from "../../../src/components/Icon";
import AppearancePicker, { type Appearance } from "./Appearance";
import SettingsPreview from "./Preview";
import { silence } from "./speech";
type Binding = { kind: "modifierDoubleTap"; accelerator?: never } | { kind: "chord"; accelerator: string };
type Props = Appearance & { motion: boolean; setMotion: (v: boolean) => void };
const targetLanguageNames = { ...languages, en: "English", ja: "日本語", ko: "한국어" };

function keycap(label: string, columns = label.length) {
  return (
    <kbd key={label} style={{ "--key-columns": columns } as CSSProperties}>
      {label}
    </kbd>
  );
}

export function Shortcut({ binding }: { binding: Binding }) {
  // “左”占两个半角字符的位置。
  if (binding.kind === "modifierDoubleTap") return <>双击 {keycap("左 Alt", 6)}</>;
  return <>{binding.accelerator.split("+").map((key) => keycap(key === "Super" ? "Win" : key))}</>;
}

export function Trial({ motion, setMotion, ...appearance }: Props) {
  const [language, saveLanguage] = useState<TargetLanguage>("auto"),
    target = language === "auto" ? "zh-Hans" : language;
  const [direct, setDirect] = useState(false);
  const [hidden, hide] = useState(false),
    [message, messageTo] = useState(""),
    [api, showApi] = useState(false);
  const [bindings, setBindings] = useState<{ binding: Binding; captureBinding: Binding }>({
    binding: { kind: "modifierDoubleTap" },
    captureBinding: { kind: "chord", accelerator: "Ctrl+Shift+X" },
  });
  const [recording, setRecording] = useState(false),
    captureKey = useRef(false);
  const settings = bindings,
    disabled = recording;
  const keyPanel = useRef<HTMLElement>(null);
  function showInside(node: Element) {
    const pane = node.closest(".options");
    if (!pane) return;
    const box = pane.getBoundingClientRect(),
      item = node.getBoundingClientRect();
    const delta = Math.min(item.top - box.top - 10, Math.max(0, item.bottom - box.bottom + 10));
    if (Math.abs(delta) > 1)
      pane.scrollTo({ top: pane.scrollTop + delta, behavior: motion ? "instant" : "smooth" });
  }
  useLayoutEffect(() => {
    if (api && keyPanel.current) {
      const privacy = keyPanel.current.nextElementSibling;
      showInside(privacy instanceof HTMLDetailsElement && !privacy.open ? privacy : keyPanel.current);
    }
  }, [api, hidden]);
  function saveDirectCapture(next: boolean) {
    messageTo(next ? "已在示例中开启，网页不会上传图片。" : "已恢复确认后翻译。");
  }
  function resetFeedback() {
    messageTo("");
  }
  function record(shot: boolean) {
    captureKey.current = shot;
    setRecording(!recording);
    resetFeedback();
  }
  useEffect(() => {
    if (!recording) return;
    let prev = -1000;
    function capture(e: KeyboardEvent) {
      if (e.repeat) return;
      if (e.key === "Escape") {
        setRecording(false);
        return;
      }
      if (e.key === "Tab") {
        setRecording(false);
        return;
      }
      e.preventDefault();
      const shot = captureKey.current;
      const alt = e.code === "AltLeft" && !shot;
      if (alt && e.timeStamp - prev > 420) {
        prev = e.timeStamp;
        return;
      }
      if (!alt && (!(e.ctrlKey || e.altKey || e.shiftKey) || !/^([a-z0-9]|F[0-9]{1,2})$/i.test(e.key)))
        return;
      const accelerator = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.key.toUpperCase()]
        .filter(Boolean)
        .join("+");
      if (alt || accelerator !== (shot ? settings.binding : settings.captureBinding).accelerator) {
        setBindings((old) => ({
          ...old,
          [shot ? "captureBinding" : "binding"]: alt
            ? { kind: "modifierDoubleTap" }
            : { kind: "chord", accelerator },
        }));
        setRecording(false);
        messageTo("快捷键仅在此处预览，不会更改系统设置。");
      } else messageTo("请换一组快捷键。");
    }
    const close = () => setRecording(false);
    const timer = window.setTimeout(close, 9000);
    window.addEventListener("keydown", capture);
    window.addEventListener("blur", close);
    window.addEventListener("pointerdown", closeOutside);
    function closeOutside(e: PointerEvent) {
      if (!e.composedPath().some((n) => n instanceof Element && n.classList.contains("shortcut"))) close();
    }
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", capture);
      window.removeEventListener("blur", close);
      window.removeEventListener("pointerdown", closeOutside);
    };
  }, [recording, settings]);
  function collapse() {
    silence();
    hide(true);
    setRecording(false);
  }
  if (hidden)
    return (
      <button className="reopen" onClick={() => hide(false)}>
        <i className="fold" />
        重新打开 ReadRay
      </button>
    );
  return (
    <div className="preferences">
      <header className="titlebar">
        <div>设置</div>
        <button aria-label="最小化示例" onClick={collapse}>
          <Icon name="minus" />
        </button>
        <button aria-label="关闭示例" onClick={collapse}>
          <Icon name="close" />
        </button>
      </header>
      <div className="settings-body">
        <div className="settings-content">
          <AppearancePicker {...appearance} disabled={recording} resetFeedback={resetFeedback} />{" "}
          <div className="options">
            <section className="setting">
              <div className="setting-row">
                <span className="tile service">
                  <Icon name="translate" size={19} />
                </span>
                <div className="service-name">
                  <h2>
                    <label htmlFor="target-language">目标语言</label>
                  </h2>
                  <p id="language-help">
                    {language === "auto"
                      ? "英、日、韩译为简体中文，中文译为英语"
                      : "划词、截图、输入和卡内查词统一生效"}
                  </p>
                </div>
                <div className="language-select">
                  <select
                    id="target-language"
                    aria-describedby="language-help"
                    lang={target}
                    value={language}
                    disabled={recording}
                    onChange={(event) => {
                      resetFeedback();
                      saveLanguage(event.currentTarget.value as TargetLanguage);
                    }}
                  >
                    {Object.entries(targetLanguageNames).map(([code, label]) => (
                      <option
                        key={code}
                        lang={code === "auto" ? "zh-Hans" : code}
                        data-code={code === "auto" ? undefined : code.slice(0, 2).toUpperCase()}
                        value={code}
                      >
                        {label}
                      </option>
                    ))}
                  </select>
                  <Icon name="down" size={14} />
                </div>
              </div>
            </section>

            <section className="setting">
              {[false, true].map((shot) => {
                const id = shot ? "capture-shortcut" : "selection-shortcut";
                const active = recording && captureKey.current === shot;

                return (
                  <div className="hotkey" key={String(shot)}>
                    <div className="setting-row">
                      <span className="tile keyboard">
                        <Icon name={shot ? "scan" : "keyboard"} size={18} />
                      </span>
                      <div className="shortcut-name">
                        <h2 id={id + "-title"}>{shot ? "截图快捷键" : "划词快捷键"}</h2>
                        {active && (
                          <p className="record-help" role="status">
                            按组合键{!shot && "或双击左 Alt"}，按 Esc 取消
                          </p>
                        )}
                      </div>
                      <button
                        className="shortcut"
                        id={id}
                        aria-labelledby={id + "-title " + id}
                        disabled={recording && !active}
                        onClick={() => void record(shot)}
                        aria-pressed={active}
                      >
                        {active ? (
                          <>
                            取消录制 <Icon name="close" />
                          </>
                        ) : (
                          <>
                            {<Shortcut binding={shot ? settings.captureBinding : settings.binding} />}
                            <Icon name="edit" size={14} />
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
              <label className="capture-option">
                <span>
                  <span id="capture-title">手动框选后直接翻译</span>
                  <span id="capture-help">开启后跳过预览，将框选图片发送给 DeepSeek</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-labelledby="capture-title"
                  aria-describedby="capture-help"
                  checked={direct}
                  disabled={disabled}
                  onChange={(e) => {
                    resetFeedback();
                    saveDirectCapture(e.target.checked);
                    setDirect(e.target.checked);
                  }}
                />
              </label>
            </section>

            <section ref={keyPanel} className="setting key-panel">
              <div className="setting-row key-header">
                <span className="tile service">
                  <Icon name="key" size={18} />
                </span>
                <div className="service-name">
                  <h2>DeepSeek API Key</h2>
                  <p>deepseek-flash</p>
                </div>
                <small className="configured">体验模式</small>
                <button
                  className="key-toggle"
                  onClick={() => showApi(!api)}
                  aria-label="查看密钥说明"
                  aria-expanded={api}
                >
                  <Icon name="down" />
                </button>
              </div>
              {api && (
                <div className="offline">在线体验无需密钥。安装后，在这里填入自己的 DeepSeek API Key。</div>
              )}
            </section>
            <details
              className="privacy"
              onToggle={(e) => {
                if (e.currentTarget.open) showInside(e.currentTarget);
              }}
            >
              <summary>
                <Icon name="shield" size={17} />
                <span>数据与隐私</span>
                <span>桌面端说明</span>
                <Icon name="down" />
              </summary>
              <dl>
                <dt>翻译数据</dt>
                <dd>选区与必要语境会发送给 DeepSeek。单击自动选区、粘贴或拖入的图片仅在预览确认后发送。</dd>
                <dt>语音服务</dt>
                <dd>
                  预览示例离线播放。朗读优先使用已有音频，仅在合成时将朗读文字发给 DeepSeek
                  TTS（海星女声），按字符计费。
                </dd>
                <dt>版本更新</dt>
                <dd>通过 GitHub Releases 检查更新，不发送翻译内容或密钥。确认后才下载安装包。</dd>
                <dt>本地存储</dt>
                <dd>安装后，密钥由 Windows 凭据管理器保存。翻译和语音仅在内存中缓存。</dd>
              </dl>
            </details>
          </div>
        </div>
        <SettingsPreview target={target} motion={motion} toggleMotion={() => setMotion(!motion)} />
      </div>
      <footer>
        <Icon name="shield" size={15} />
        <span className="settings-feedback" role="status">
          {message || "设置仅在本页生效。"}
        </span>
      </footer>
    </div>
  );
}
