import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { resizeCard, reduceMotion } from "../../../src/cardMotion";
import { previewExample } from "../../../src/components/previewExamples";
import ExplanationResultContent from "../../../src/components/ExplanationResultContent";
import Icon from "../../../src/components/Icon";
import { Source, Speak, Copy } from "../../../src/components/ReadingTools";
import type { ExplanationResult } from "../../../src/explanationViewModel";
import { picture, lexicon, senses } from "./samples";

type Props = { type: "word" | "capture" | "theme"; chosen: number; toast: (message: string) => void };

function lookupResult(text: string): ExplanationResult {
  const meaning = lexicon[text.toLowerCase()];
  const common = { headword: text, sourceText: text, learningTargetText: text, examples: [] };
  if (text.includes(" ")) return { ...common, kind: "phrase", basicMeaning: meaning };
  return { ...common, kind: "word", basicMeanings: [meaning], phrases: [], nearMeanings: [] };
}

// Keep the image translation, original and explanation together in a fixed-height slot.
function Capture({
  open,
  lookup,
  pin,
  toggle,
}: {
  open: boolean;
  lookup: (s: string) => void;
  pin: ReactNode;
  toggle: () => void;
}) {
  return (
    <div className="explanation">
      <div className="result-top">
        <div className="result-body" data-image="true" tabIndex={0} aria-label="截图解析">
          <p className="translation" lang="zh-Hans" data-short="true">
            {picture.translation}
          </p>
          {open && (
            <div className="details">
              <section className="supplement">
                <h2>
                  <Icon name="lines" size={15} />
                  识别原文
                </h2>
                <Source text={picture.sourceText} lookup={lookup} spokenInFooter={picture.sourceText} />
              </section>
              <section className="supplement">
                <h2>
                  <Icon name="link" size={15} />
                  关键表达
                </h2>
                <dl className="terms">
                  {picture.keyPoints.map(({ expression, meaning }) => (
                    <div key={expression}>
                      <dt>{expression}</dt>
                      <dd>{meaning}</dd>
                    </div>
                  ))}
                </dl>
              </section>
              <section className="supplement">
                <h2>
                  <Icon name="quote" size={15} />
                  理解
                </h2>
                <p>{picture.explanation}</p>
              </section>
            </div>
          )}
        </div>
      </div>
      <div className="result-tools">
        <Speak text={picture.sourceText} preview />
        <Copy text={picture.translation} label="复制译文" />
        {pin}
        <button className="tool opener" aria-expanded={open} onClick={toggle}>
          {open ? "收起" : "详细解析"}
          <Icon name="down" size={14} />
        </button>
      </div>
    </div>
  );
}
export function DemoCard({ type, chosen, toast }: Props) {
  const [open, expand] = useState(type !== "theme"),
    [query, drill] = useState(""),
    [pinned, setPinned] = useState(false);
  const card = useRef<HTMLElement>(null),
    start = useRef(0);
  function toggle() {
    start.current = card.current?.offsetHeight || 0;
    expand(!open);
  }
  useLayoutEffect(() => {
    const from = start.current;
    start.current = 0;
    const node = card.current;
    if (!node || !from || node.offsetHeight === from || reduceMotion()) return;
    const body = node.querySelector(".result-body");
    return resizeCard(node, from, node.offsetHeight, !!body && body.scrollHeight > body.clientHeight);
  }, [open]);
  useEffect(() => {
    if (!query) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") drill("");
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [query]);

  const label = pinned ? "取消固定并重置示例" : "固定预览卡片";
  const pin = (
    <button
      className="pin"
      aria-label={label}
      title={label}
      aria-pressed={pinned}
      onClick={() => {
        if (pinned) {
          drill("");
          expand(false);
        }
        setPinned(!pinned);
      }}
    >
      <Icon name="pin" size={18} />
    </button>
  );
  function lookup(term: string) {
    const word = term.trim().replace(/[.,]+$/, "");
    if (Object.prototype.hasOwnProperty.call(lexicon, word.toLowerCase())) drill(word);
    else toast("试试点选 glide，或拖选 through the water");
  }
  const sample = previewExample("en", "word", "zh-Hans");
  const result = query ? lookupResult(query) : type === "theme" ? sample.result : senses[chosen];
  return (
    <article ref={card} className={"card " + type} data-stage="result">
      {type === "capture" && !query ? (
        <Capture {...{ pin, toggle, open, lookup }} />
      ) : (
        <ExplanationResultContent
          key={query || type}
          pin={pin}
          result={result}
          highlightText={type === "theme" ? "serendipity" : chosen ? "passing ray" : "ray of light"}
          previewSpeech={type === "theme" ? sample.speech : result.learningTargetText}
          expanded={!query && open}
          toggle={query ? undefined : toggle}
          back={query ? () => drill("") : undefined}
        />
      )}
    </article>
  );
}
