import Icon from "./Icon";

export const launcherWidth = 250;

type Props = { capture: () => void; input: () => void; paste: () => void };

export default function Launcher({ capture, input, paste }: Props) {
  return (
    <div className="launcher" role="group" aria-label="翻译工具">
      <svg className="launcher-shell" aria-hidden="true" viewBox="0 0 250 44" preserveAspectRatio="none">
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
        <path fill="url(#launcher-wing)" d="M15 .5H38Q47 .5 44.5 9.5L37.5 36Q35.5 43.5 27.5 43.5H15Q.5 43.5 .5 29V15Q.5 .5 15 .5Z" />
        <path fill="url(#launcher-strip)" d="M60 .5H235Q249.5 .5 249.5 15V29Q249.5 43.5 235 43.5H48Q39 43.5 41.5 34.5L48.5 8Q50.5 .5 60 .5Z" />
      </svg>
      <i aria-hidden="true" className="fold" />
      <button className="tool" onClick={capture}><Icon name="scan" />截图</button>
      <button className="tool" onClick={input}><Icon name="edit" />输入</button>
      <button className="tool" onClick={paste}><Icon name="paste" />粘贴</button>
    </div>
  );
}
