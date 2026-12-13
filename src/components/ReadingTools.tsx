import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { lookupContext, tokens } from "../reading";
import Icon from "./Icon";
import { playSpeech, type SpeechStatus } from "../speech";

export function Copy({ text, label }: {text: string; label: string}) {
  const [status, setStatus] = useState("");
  const sequence = useRef(0);
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    setStatus("");
    return () => { sequence.current++; clearTimeout(reset.current); };
  }, [text]);
  async function copy() {
    const n = ++sequence.current;
    clearTimeout(reset.current);
    setStatus("正在复制");
    reset.current = setTimeout(() => {
      if (sequence.current !== n) return;
      sequence.current++;
      setStatus("复制失败");
      reset.current = setTimeout(() => setStatus(""), 1600);
    }, 4000);
    let outcome = "已复制";
    try { await navigator.clipboard.writeText(text); }
    catch { outcome = "复制失败"; }
    if (sequence.current !== n) return;
    clearTimeout(reset.current);
    setStatus(outcome);
    reset.current = setTimeout(() => setStatus(""), 1600);
  }
  return <button type="button" className="tool copy" aria-label={status || label} data-hint={status || label}
    disabled={status === "正在复制"} onClick={copy}>
    <Icon name={status === "已复制" ? "check" : status === "复制失败" ? "alert" : "copy"} />
    {status === "复制失败" && <span role="alert">失败</span>}
  </button>;
}

export function Speak({ text, preview = false }: { text: string; preview?: boolean }) {
  const [status, setStatus] = useState<SpeechStatus>("idle");
  const [error, setError] = useState("");
  const stop = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    setStatus("idle");
    setError("");
    return () => stop.current?.();
  }, [text]);
  const busy = status === "loading" || status === "playing";
  function toggle() {
    if (busy) { stop.current?.(); return; }
    stop.current = playSpeech(text, (next, message) => {
      setStatus(next);
      setError(message ?? "");
    });
  }
  const hint = status === "loading" ? (preview ? "取消加载" : "取消合成") :
    status === "playing" ? "停止朗读" : error || (preview ? "试听示例" : "点击朗读");
  const description = busy || error ? undefined : preview ? "海星女声，离线播放" :
    "海星女声，未缓存时将朗读文字发送给 DeepSeek TTS，按字符计费";
  return <button type="button" className="tool speech" aria-label={hint} aria-description={description} data-hint={hint}
    aria-pressed={busy} data-status={status} onClick={toggle}>
    <Icon name={status === "loading" ? "retry" : status === "playing" ? "stop" : error ? "alert" : "sound"} />
    {error && <span role="alert">重试</span>}
  </button>;
}

export type Lookup = (query: string, context: string) => void;

export type Phrase = {term: string; start: number};

export function LookupAction({ phrase, text, lookup }: {phrase?: Phrase; text: string; lookup: Lookup}) {
  if (!phrase) return <small>点词查义<span> · 拖选查短语</span></small>;
  return <button className="tool drill-action" onMouseDown={e => e.preventDefault()}
    onClick={() => lookup(phrase.term, lookupContext(text, phrase.term, phrase.start))}>
    查词 <em>{phrase.term}</em><Icon name="arrow" size={13} />
  </button>;
}

export function SourceTools({ text, spokenInFooter }: {text: string; spokenInFooter?: string}) {
  return <>
    {spokenInFooter !== text && <Speak text={text} />}
    <Copy text={text} label="复制原文" />
  </>;
}

export function Source({ text, lookup, spokenInFooter, onPhrase }: {
  text: string; lookup?: Lookup; spokenInFooter?: string; onPhrase?: (phrase?: Phrase) => void;
}) {
  const [phrase, setPhrase] = useState<Phrase>();
  const update = onPhrase ?? setPhrase;
  const source = useRef<HTMLParagraphElement>(null);
  const words = useMemo(() => lookup ? tokens(text) : [], [text, !!lookup]);
  const lang = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? "ja" :
    /\p{Script=Hangul}/u.test(text) ? "ko" : undefined;
  function selected() {
    const range = window.getSelection();
    const el = source.current;
    if (!el || !range || range.isCollapsed || !el.contains(range.anchorNode) || !el.contains(range.focusNode)) return;
    const term = range.toString().trim();
    if (!term || term.length > 4096 || !/\p{L}/u.test(term)) return;
    const before = range.getRangeAt(0).cloneRange();
    before.selectNodeContents(el);
    const start = range.getRangeAt(0);
    before.setEnd(start.startContainer, start.startOffset);
    const offset = text.indexOf(term, before.toString().length);
    if (offset >= 0) return {term, start: offset};
  }
  useEffect(() => {
    const clear = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !source.current?.contains(selection.anchorNode) ||
          !source.current?.contains(selection.focusNode)) update(undefined);
    };
    document.addEventListener("selectionchange", clear);
    return () => {
      document.removeEventListener("selectionchange", clear);
      update(undefined);
    };
  }, [update, text]);
  if (!lookup) return <p className="source" lang={lang}>{text}</p>;
  function drill(term: string, index: number) {
    if (index >= 0) lookup?.(term, lookupContext(text, term, index));
  }
  return <div className="drill">
    <p className="source" lang={lang} ref={source} onMouseUp={() => update(selected())} onKeyUp={() => update(selected())}>
      {words.map(({text: term, index},i) =>
        <Fragment key={index}>
          {text.slice(i ? words[i-1].index + words[i-1].text.length : 0, index)}
          <span role="button" tabIndex={0}
            onKeyDown={e => {
              if (!e.repeat && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); drill(term, index); }
            }}
            onClick={() => { if (window.getSelection()?.isCollapsed) drill(term,index); }}>{term}</span>
        </Fragment>)}
      {text.slice(words.length ? words[words.length-1].index + words[words.length-1].text.length : 0)}
    </p>
    {!onPhrase && <div className="source-actions">
      <LookupAction phrase={phrase} text={text} lookup={lookup} />
      <SourceTools text={text} spokenInFooter={spokenInFooter} />
    </div>}
  </div>;
}
