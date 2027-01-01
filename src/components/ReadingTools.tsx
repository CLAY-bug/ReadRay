import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { lookupContext, tokens, wholeWords } from "../reading";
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

export function SourceTools({ text, spokenInFooter, speechText = text }: {text: string; spokenInFooter?: string; speechText?: string}) {
  return <>
    {spokenInFooter !== speechText && <Speak text={speechText} />}
    <Copy text={text} label="复制原文" />
  </>;
}

function textOffset(el: HTMLElement, node: Node, offset: number) {
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(node, offset);
  return before.toString().length;
}

// 查词、选中短语或固定卡片时复用原文节点。事件交给段落处理，
// 让每次操作都能使用当前卡片的 lookup，避免为每个词保存一组回调。
const SourceWords = memo(function SourceWords({ text, words }: {
  text: string; words: ReturnType<typeof tokens>;
}) {
  let end = 0;
  const spans = words.map(({text: term, index}, i) => {
    const gap = text.slice(end, index);
    end = index + term.length;
    return <Fragment key={index}>
      {gap}
      {/\p{L}/u.test(term) ? <span role="button" tabIndex={0} data-word={i}>{term}</span>
        : <span data-word={i}>{term}</span>}
    </Fragment>;
  });
  return <>{spans}{text.slice(end)}</>;
});

export function Source({ text, lookup, spokenInFooter, speechText, onPhrase }: {
  text: string; lookup?: Lookup; spokenInFooter?: string; speechText?: string; onPhrase?: (phrase?: Phrase) => void;
}) {
  const [phrase, setPhrase] = useState<Phrase>();
  const update = onPhrase ?? setPhrase;
  const source = useRef<HTMLParagraphElement>(null);
  const drag = useRef<{ x: number; y: number; start: number; end: number; first?: number; last?: number } | null>(null);
  const words = useMemo(() => lookup ? tokens(text) : [], [text, !!lookup]);
  const lang = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? "ja" :
    /\p{Script=Hangul}/u.test(text) ? "ko" : undefined;

  // 落在词内就取整词，落在空白或标点上则只记边界，向哪侧拖就选哪侧。
  function hit(e: MouseEvent) {
    const el = source.current;
    if (!el || !(e.target instanceof HTMLElement) || !el.contains(e.target)) return;
    const word = words[Number(e.target.dataset.word)];
    if (word) return {start: word.index, end: word.index + word.text.length};
    const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (!caret || !el.contains(caret.offsetNode)) return;
    const offset = textOffset(el, caret.offsetNode, caret.offset);
    return {start: offset, end: offset};
  }

  function selected() {
    const selection = window.getSelection();
    const el = source.current;
    if (!el || !selection || selection.isCollapsed || !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) return;
    const range = selection.getRangeAt(0);
    const from = textOffset(el, range.startContainer, range.startOffset);
    const raw = range.toString();
    const term = raw.trim();
    if (term.length <= 4096 && /\p{L}/u.test(term)) return { term, start: from + raw.indexOf(term) };
  }
  useEffect(() => {
    if (!lookup) return;
    const change = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !source.current?.contains(selection.anchorNode) ||
          !source.current?.contains(selection.focusNode)) update(undefined);
    };
    const finish = () => {
      if (!drag.current) return;
      drag.current = null;
      update(selected());
    };
    const move = (e: MouseEvent) => {
      const held = drag.current;
      if (!held) return;
      if (!(e.buttons & 1)) return finish();
      if (held.first === undefined && Math.hypot(e.clientX - held.x, e.clientY - held.y) < 4) return;
      const el = source.current;
      const focus = hit(e);
      if (!el || !focus) return;
      const bounds = wholeWords(words, Math.min(held.start, focus.start), Math.max(held.end, focus.end));
      if (held.first === bounds?.first && held.last === bounds?.last) return;
      held.first = bounds?.first;
      held.last = bounds?.last;
      // 每个词对应一个 span。直接调整原生选区，让高亮、复制和查词完全一致。
      const selection = window.getSelection();
      if (!bounds) return selection?.removeAllRanges();
      const left = el.children[bounds.first].firstChild!;
      const right = el.children[bounds.last].firstChild!;
      const length = words[bounds.last].text.length;
      if (held.start <= focus.start) {
        selection?.setBaseAndExtent(left, 0, right, length);
      } else {
        selection?.setBaseAndExtent(right, length, left, 0);
      }
    };
    document.addEventListener("selectionchange", change);
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", finish);
    window.addEventListener("blur", finish);
    return () => {
      drag.current = null;
      document.removeEventListener("selectionchange", change);
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", finish);
      window.removeEventListener("blur", finish);
      update(undefined);
    };
  }, [update, text, words]);
  if (!lookup) return <p className="source" lang={lang}>{text}</p>;
  function drill(target: EventTarget) {
    if (!(target instanceof HTMLElement) || target.getAttribute("role") !== "button") return;
    const word = words[Number(target.dataset.word)];
    if (word) lookup?.(word.text, lookupContext(text, word.text, word.index));
  }
  return <div className="drill">
    <p className="source" lang={lang} ref={source} onMouseDown={e => {
      if (e.button !== 0) return;
      const anchor = hit(e.nativeEvent);
      if (!anchor || !words.length) return;
      drag.current = { x: e.clientX, y: e.clientY, ...anchor };
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
    }} onMouseUp={() => { if (!drag.current) update(selected()); }}
      onKeyUp={() => update(selected())}
      onKeyDown={e => {
        if (!e.repeat && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          drill(e.target);
        }
      }}
      onClick={e => { if (window.getSelection()?.isCollapsed) drill(e.target); }}>
      <SourceWords text={text} words={words} />
    </p>
    {!onPhrase && <div className="source-actions">
      <LookupAction phrase={phrase} text={text} lookup={lookup} />
      <SourceTools text={text} spokenInFooter={spokenInFooter} speechText={speechText} />
    </div>}
  </div>;
}
