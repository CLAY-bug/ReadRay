import { useEffect, useRef, useState } from "react";
import artwork from "../assets/settings/connection.png";
import firstLight from "../assets/settings/first-light.mp4";
import Icon from "./Icon";
import "./onboarding.css";

type Props = {
  busy: boolean;
  error: string;
  onEdit: () => void;
  onSave: (key: string) => void;
  onSkip: () => void;
  onGetKey: () => void;
};

// 只取原图的海洋插画和鲸鱼图标，表单和窗口控件均由 React 绘制。
function Artwork({ ocean = false }: { ocean?: boolean }) {
  return (
    <svg className={ocean ? "intro-ocean" : "intro-whale"} aria-hidden="true"
      viewBox={ocean ? "0 0 709 941" : "1259 203 100 100"} preserveAspectRatio="xMidYMid slice">
      <image href={artwork} width="1672" height="941" />
    </svg>
  );
}

export default function Onboarding({ busy, error, onEdit, onSave, onSkip, onGetKey }: Props) {
  const [stage, setStage] = useState<"playing" | "landed" | "skipped">("playing");
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [empty, setEmpty] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const message = empty ? "请先粘贴 DeepSeek API Key" : error;

  useEffect(() => {
    if (stage !== "playing") return;
    const finish = () => setStage("skipped");
    const skip = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
    };
    // 正常播放以 ended 为准。解码或自动播放卡住时也能进入配置。
    const timer = window.setTimeout(finish, 5000);
    window.addEventListener("keydown", skip);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", skip);
    };
  }, [stage]);

  return <>
    <Artwork ocean />
    {/* 原片 150 帧，接续 27 帧落到双栏底图。卸载视频和显示表单在同一次渲染完成。 */}
    {stage === "playing" && (
      <button className="intro-film" type="button" aria-label="跳过开场动画"
        onClick={() => setStage("skipped")}>
        <video src={firstLight} autoPlay muted playsInline disablePictureInPicture
          onEnded={() => setStage("landed")} onError={() => setStage("skipped")} />
      </button>
    )}
    <section className="intro-panel" data-stage={stage} aria-labelledby="intro-title" inert={stage === "playing"}>
      <form className="intro-form" autoComplete="off" onSubmit={event => {
        event.preventDefault();
        if (busy) return;
        if (!key.trim()) {
          setEmpty(true);
          input.current?.focus();
          return;
        }
        setVisible(false);
        onSave(key.trim());
      }}>
        <div className="intro-pair" aria-hidden="true">
          <img src="/branding/readray-startup-icon.png" alt="" draggable={false} />
          <span />
          <Artwork />
        </div>
        <h1 id="intro-title">连接 DeepSeek</h1>
        <div className="intro-field">
          <input type={visible ? "text" : "password"} ref={input} value={key}
            aria-label="DeepSeek API Key" aria-describedby={message ? "intro-message" : undefined}
            placeholder="粘贴 API Key" maxLength={2048} disabled={busy} autoComplete="off"
            spellCheck={false} autoCapitalize="none" onChange={event => {
              setKey(event.target.value);
              setEmpty(false);
              onEdit();
            }} />
          <button type="button" aria-label={visible ? "隐藏密钥" : "显示密钥"} disabled={busy}
            onClick={() => setVisible(!visible)}>
            <Icon name={visible ? "eyeOff" : "eye"} size={21} />
          </button>
        </div>
        <button className="intro-start" type="submit" disabled={busy}>
          {busy ? "验证中…" : <>开始使用 <Icon name="forward" size={21} /></>}
        </button>
        <div className="intro-links">
          <button type="button" disabled={busy} onClick={() => {
            setEmpty(false);
            setVisible(false);
            onGetKey();
          }}>获取密钥 <Icon name="arrow" size={17} /></button>
          <span aria-hidden="true" />
          <button type="button" disabled={busy} onClick={onSkip}>稍后配置</button>
        </div>
        {message && <p id="intro-message" role="alert">{message}</p>}
      </form>
    </section>
  </>;
}
