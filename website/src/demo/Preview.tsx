import { useLayoutEffect, useRef, useState } from "react";
import { reduceMotion, resizeCard } from "../../../src/cardMotion";
import { languages, type ResolvedLanguage } from "../../../src/language";
import { previewExample, type PreviewLanguage } from "../../../src/components/previewExamples";
import ExplanationResultContent from "../../../src/components/ExplanationResultContent";
import Icon from "../../../src/components/Icon";

const previewLanguages = ["en", "ja", "ko"] as const;

type Props = { target: ResolvedLanguage; motion: boolean; toggleMotion: () => void };

export default function SettingsPreview({ target, motion, toggleMotion }: Props) {
  const [kind, setKind] = useState<"word" | "sentence">("sentence");
  const [language, setLanguage] = useState<PreviewLanguage>("en");
  const [open, setOpen] = useState({ word: false, sentence: false });
  const [pinned, setPinned] = useState(false);
  const [sample, setSample] = useState(0);
  const pinLabel = pinned ? "关闭固定卡片并重置预览" : "固定预览卡片";
  const { result, speech } = previewExample(language, kind, target);
  const card = useRef<HTMLElement>(null);
  const startHeight = useRef<number | undefined>(undefined);
  const expanded = open[kind];

  function toggleDetails() {
    startHeight.current = card.current?.getBoundingClientRect().height;
    setOpen((prev) => ({ ...prev, [kind]: !prev[kind] }));
  }
  useLayoutEffect(() => {
    const from = startHeight.current;
    startHeight.current = undefined;
    if (!card.current || from === undefined || motion || reduceMotion()) return;
    const to = card.current.getBoundingClientRect().height;
    if (Math.abs(to - from) <= 0.5) return;
    const body = card.current.querySelector(".result-body");
    return resizeCard(card.current, from, to, !!body && body.scrollHeight > body.clientHeight);
  }, [expanded, kind, language, target, motion]);

  return (
    <aside className="preview" aria-label="实时预览">
      <div className="preview-head">
        <div className="preview-title">
          <i className="fold" />
          实时预览
        </div>
        <div className="preview-modes" role="group" aria-label="预览内容" data-kind={kind}>
          <button type="button" aria-pressed={kind === "word"} onClick={() => setKind("word")}>
            单词
          </button>
          <button type="button" aria-pressed={kind === "sentence"} onClick={() => setKind("sentence")}>
            长难句
          </button>
        </div>
      </div>
      <div className="preview-stage">
        <article
          ref={card}
          className="card"
          data-stage="result"
          data-sample={language}
          key={language + kind + target + sample}
        >
          <ExplanationResultContent
            result={result}
            previewSpeech={speech}
            highlightText={result.learningTargetText}
            expanded={expanded}
            toggle={toggleDetails}
            pin={
              <button
                className="pin"
                type="button"
                aria-label={pinLabel}
                data-hint={pinLabel}
                aria-pressed={pinned}
                onClick={() => {
                  if (pinned) {
                    setOpen((prev) => ({ ...prev, [kind]: false }));
                    setSample((value) => value + 1);
                  }
                  setPinned(!pinned);
                }}
              >
                <Icon name="pin" size={18} />
              </button>
            }
          />
        </article>
      </div>
      <div className="preview-foot">
        <label className="motion">
          <input type="checkbox" role="switch" checked={motion} onChange={toggleMotion} />
          减少动态效果
        </label>
        <div
          className="preview-modes preview-languages"
          role="group"
          aria-label="示例语言"
          data-language={language}
        >
          {previewLanguages.map((code) => (
            <button
              key={code}
              type="button"
              aria-pressed={language === code}
              onClick={() => setLanguage(code)}
            >
              {languages[code]}
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}
