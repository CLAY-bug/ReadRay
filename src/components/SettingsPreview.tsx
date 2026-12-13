import { useState } from "react";
import { languages, type ResolvedLanguage } from "../language";
import { previewExample, type PreviewLanguage } from "./previewExamples";
import ExplanationResultContent from "./ExplanationResultContent";
import Icon from "./Icon";

const previewLanguages = ["en", "ja", "ko"] as const;

type Props = { target: ResolvedLanguage; motion: boolean; toggleMotion: () => void };

export default function SettingsPreview({ target, motion, toggleMotion }: Props) {
  const [kind, setKind] = useState<"word" | "sentence">("word");
  const [language, setLanguage] = useState<PreviewLanguage>("en");
  const [open, setOpen] = useState({ word: false, sentence: false });
  const [pinned, setPinned] = useState(false);
  const { result, speech } = previewExample(language, kind, target);
  return (
    <aside className="preview" aria-label="实时预览">
      <div className="preview-head">
        <div className="preview-title"><i className="fold" />实时预览</div>
        <div className="preview-modes" role="group" aria-label="预览内容" data-kind={kind}>
          <button type="button" aria-pressed={kind === "word"} onClick={() => setKind("word")}>单词</button>
          <button type="button" aria-pressed={kind === "sentence"} onClick={() => setKind("sentence")}>长难句</button>
        </div>
      </div>
      <div className="preview-stage">
        <article className="card" data-stage="result" data-sample={language} key={language + kind + target}>
          <ExplanationResultContent result={result}
            previewSpeech={speech} highlightText={result.learningTargetText}
            expanded={open[kind]} toggle={() => setOpen(prev => ({ ...prev, [kind]: !prev[kind] }))}
            pin={<button className="pin" type="button" aria-label="预览固定状态" data-hint={pinned ? "取消固定" : "固定预览卡片"}
              aria-pressed={pinned} onClick={() => setPinned(!pinned)}><Icon name="pin" size={18} /></button>} />
        </article>
      </div>
      <div className="preview-foot">
        <label className="motion">
          <input type="checkbox" role="switch" checked={motion} onChange={toggleMotion} />
          减少动态效果
        </label>
        <div className="preview-modes preview-languages" role="group" aria-label="示例语言" data-language={language}>
          {previewLanguages.map(code => (
            <button key={code} type="button" aria-pressed={language === code}
              onClick={() => setLanguage(code)}>{languages[code]}</button>
          ))}
        </div>
      </div>
    </aside>
  );
}
