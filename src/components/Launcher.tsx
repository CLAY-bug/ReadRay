import Icon from "./Icon";

export const launcherWidth = 250;

// 截图工具条随目标语言变宽，只有右侧直线段伸长，图标和斜切间隙保持原尺寸。
export function LauncherShell({ captureWidth }: { captureWidth?: number }) {
  const compact = captureWidth !== undefined;
  const viewBox = compact ? `0 0 ${captureWidth} 34` : `0 0 ${launcherWidth} 44`;
  return (
    <>
      <svg className="launcher-shell" aria-hidden="true" viewBox={viewBox} preserveAspectRatio="none">
        <defs>
          <linearGradient id="launcher-wing" x2="1" y2="1">
            <stop stopColor="var(--wing-light)" />
            <stop offset=".52" stopColor="var(--wing-mid)" />
            <stop offset="1" stopColor="var(--wing-end)" />
          </linearGradient>
          <linearGradient id="launcher-strip" y1=".1" x2="1" y2=".25">
            <stop stopColor="var(--strip-start)" />
            <stop offset=".52" stopColor="var(--strip-mid)" />
            <stop offset="1" stopColor="var(--strip-end)" />
          </linearGradient>
          <linearGradient id="launcher-rim" x2=".08" y2="1">
            <stop stopColor="var(--rim)" />
            <stop offset=".74" stopColor="var(--edge)" />
          </linearGradient>
        </defs>
        <path fill="url(#launcher-wing)" d={compact
          ? "M12 .5H29Q36 .5 34 7.5L28.8 27.5Q27 33.5 21 33.5H12Q.5 33.5 .5 22V12Q.5 .5 12 .5Z"
          : "M15 .5H38Q47 .5 44.5 9.5L37.5 36Q35.5 43.5 27.5 43.5H15Q.5 43.5 .5 29V15Q.5 .5 15 .5Z"} />
        <path fill="url(#launcher-strip)" d={compact
          ? `M46.5 .5H${captureWidth - 12}q11.5 0 11.5 11.5V22q0 11.5 -11.5 11.5H37Q30 33.5 32 26.5L37.3 6.5Q39 .5 46.5 .5Z`
          : "M60 .5H235Q249.5 .5 249.5 15V29Q249.5 43.5 235 43.5H48Q39 43.5 41.5 34.5L48.5 8Q50.5 .5 60 .5Z"} />
      </svg>
      <i aria-hidden="true" className="fold" />
    </>
  );
}

type Props = { capture: () => void; input: () => void; paste: () => void };

export default function Launcher({ capture, input, paste }: Props) {
  return (
    <div className="launcher" role="group" aria-label="翻译工具">
      <LauncherShell />
      <button className="tool" onClick={capture}><Icon name="scan" />截图</button>
      <button className="tool" onClick={input}><Icon name="edit" />输入</button>
      <button className="tool" onClick={paste}><Icon name="paste" />粘贴</button>
    </div>
  );
}
