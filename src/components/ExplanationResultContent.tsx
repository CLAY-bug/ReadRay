import { useLayoutEffect, useState, type ReactNode } from "react";
import { isLongText, type ExplanationResult, type WordExplanationResult } from "../explanationViewModel";
import Icon, { type IconName } from "./Icon";

import { Copy, LookupAction, Source, SourceTools, Speak, type Lookup, type Phrase } from "./ReadingTools";
import ImageTranslation from "./ImageTranslation";
import { reduceMotion } from "../cardMotion";

type Props = {
  expanded?: boolean;
  reading?: boolean;
  openBlocks?: number[];
  toggleBlock?: (index: number) => void;
  toggle?: () => void;
  lookup?: Lookup;
  back?: () => void;
  imageResult?: boolean;
  pin?: ReactNode;
  activity?: ReactNode;
  previewSpeech?: string;
  result: ExplanationResult;
  highlightText?: string;
};

function highlight(text: string, term?: string): ReactNode {
  if (!term) return text;
  const start = text.toLowerCase().indexOf(term.toLowerCase());
  if (start < 0) return text;
  return (
    <>
      {text.slice(0, start)}
      <strong>{text.slice(start, start + term.length)}</strong>
      {text.slice(start + term.length)}
    </>
  );
}

function BilingualText({ en, zh, term }: { en: string; zh?: string; term?: string }) {
  return (
    <div className="bilingual">
      <p>{highlight(en, term)}</p>
      {zh && <p className="gloss">{zh}</p>}
    </div>
  );
}

function Section({ icon, title, children, tools }: { icon: IconName; title: string; children: ReactNode; tools?: ReactNode }) {
  const heading = <h2><Icon name={icon} size={15} />{title}</h2>;
  return (
    <section className="supplement">
      {tools ? <div className="reading-section">{heading}{tools}</div> : heading}
      {children}
    </section>
  );
}

function Terms({ title, icon, items }: { title: string; icon: IconName; items: [string, string][] }) {
  if (!items.length) return null;
  return (
    <Section icon={icon} title={title}>
      <dl className="terms">
        {items.map(([term, meaning], index) => (
          <div key={index}>
            <dt>{term}</dt>
            <dd>{meaning}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

// 收起时立即退出布局和键盘导航，保留原节点完成退场。再次展开可直接反向。
function Details({ open, children }: { open: boolean; children: ReactNode }) {
  const [visible, setVisible] = useState(open);
  useLayoutEffect(() => {
    if (open === visible) return;
    if (open || reduceMotion()) { setVisible(open); return; }
    const timer = window.setTimeout(() => setVisible(false), 110);
    return () => clearTimeout(timer);
  }, [open, visible]);
  if (!open && !visible) return null;
  return <div className="details" inert={!open}>{children}</div>;
}

function primaryMeaning(result: Extract<ExplanationResult, {kind: "word" | "phrase"}>) {
  return result.kind === "word" ? result.contextMeaning || result.basicMeanings[0] : result.basicMeaning;
}

function wordSpeech({ learningTargetText: text, headword, partOfSpeech = "", examples }: WordExplanationResult) {
  if (!/^(?:[A-Z]{2,}|[A-Z][a-z]+)$/.test(text)) return text;
  if (/abbr|acronym|initialism|identifier|缩写|缩略|标识符/i.test(partOfSpeech)) return text;
  const lower = text.toLowerCase();
  // 只借用同一拼写的大小写。选中 CATS 时即使词头是 cat，也要读 cats。
  if (headword !== text && headword.toLowerCase() === lower && /[a-z]/.test(headword)) return headword;
  if (/proper|专名|专有/i.test(partOfSpeech)) return text;
  if (/^[a-z]+$/.test(headword) || /[a-z]/.test(text)) return lower;
  // 固定目标语言时词头沿用原文。短词先看词性和例句，单凭名词标签不能区分 CPU 和 DOG。
  if (/\b(v|verb|adj|adjective|adv|adverb|pronoun|preposition|conjunction)\b|动词|形容词|副词|代词|介词|连词/i.test(partOfSpeech)) return lower;
  if (examples.some(({ en }) => en.match(/\w+/g)?.includes(lower))) return lower;
  return text.length >= 5 && /[AEIOU]/.test(text) ? lower : text;
}

export function readingActions(result: ExplanationResult) {
  const long = result.kind === "sentence" || result.kind === "paragraph";
  const output = long ? result.translation || result.sourceText :
    result.reverse ? result.learningTargetText : primaryMeaning(result);
  const readSource = !result.targetLanguage || result.targetLanguage.startsWith("zh-");
  const speechText = !readSource ? output : long ? result.sourceText :
    result.kind === "word" ? wordSpeech(result) : result.learningTargetText;
  return { output, speechText };
}

export default function ExplanationResultContent({
  result, highlightText, expanded = true, toggle, lookup, back, imageResult, pin, reading = false,
  openBlocks = [], toggleBlock, activity, previewSpeech,
}: Props) {
  const [phrase, setPhrase] = useState<Phrase>();
  const long = result.kind === "sentence" || result.kind === "paragraph";
  const blocks = result.kind === "sentence" && imageResult ? result.blocks : undefined;
  const sentencePreview = result.kind === "sentence" && !!previewSpeech;
  // 长句和段落在收展前后共用同一块译文。图钉和查词操作留在滚动区外。
  const passage = long && !imageResult && !sentencePreview && isLongText(result);
  const reader = !!imageResult && reading && long && (expanded || !!blocks?.length);
  const separateTools = reader || passage;
  const label = sentencePreview ? "详细解析" : imageResult ? "识别原文" : long ? "原文" : "详细释义";
  const { output, speechText } = readingActions(result);

  // Keep the same audio control mounted while changing the scroll layout.
  const footer = activity ? <div className="lookup-tools">{pin}{activity}</div> : (
    <div className="result-tools">
      {back && <button className="tool return" data-hint="返回 · Esc" aria-keyshortcuts="Escape" onClick={back}><Icon name="back" />整句</button>}
      <Speak text={previewSpeech ?? speechText} preview={!!previewSpeech} />
      <Copy text={output} label={blocks ? "复制完整译文" : "复制译文"} />
      {pin}
      {separateTools && expanded && lookup && <div className="reading-lookup">
        <LookupAction phrase={phrase} text={result.sourceText} lookup={lookup} />
      </div>}
      {toggle && <button className="tool opener" onClick={toggle} aria-expanded={expanded}>
        <span className="opener-label">
          <span aria-hidden={expanded}>{label}</span>
          <span aria-hidden={!expanded}>收起</span>
        </span>
        <Icon name="down" size={14} />
      </button>}
    </div>
  );

  if (long) {
    const sentence = result.kind === "sentence";
    const note = sentence ? result.explanation : result.summary;
    const original = <Source text={result.sourceText} lookup={lookup}
      onPhrase={separateTools ? setPhrase : undefined} spokenInFooter={speechText} />;
    const notes = <>
      <Terms title="关键表达" icon="link"
        items={result.keyPoints.map(item => [item.expression, item.meaning])} />
      {note && <Section icon="quote" title={sentence ? "理解" : "概括"}><p>{note}</p></Section>}
    </>;
    // 设置页要让示例语言始终可见，只有解析随开关折叠。
    if (sentencePreview) {
      return <div className="explanation preview-sentence">
        <div className="result-body" tabIndex={0} aria-label="双语预览">
          <div className="preview-original" role="group" aria-label="原文">
            {original}
          </div>
          <p className="translation" lang={result.targetLanguage} aria-label="译文">{result.translation}</p>
          <Details open={expanded}>{notes}</Details>
        </div>
        {footer}
      </div>;
    }
    const body = (
      <div className="result-body" data-image={imageResult || undefined}
        tabIndex={separateTools ? 0 : undefined} aria-label={separateTools ? "阅读内容" : undefined}>
        {blocks && toggleBlock
          ? <ImageTranslation blocks={blocks} language={result.targetLanguage} open={openBlocks} toggle={toggleBlock} />
          : <p className="translation" lang={result.targetLanguage} aria-label="译文"
              data-short={result.translation.length <= 48}>{result.translation}</p>}
        <Details open={expanded}>
          <Section icon="lines" title={label}
            tools={separateTools && <SourceTools text={result.sourceText} spokenInFooter={speechText} />}>
            {original}
          </Section>
          {notes}
        </Details>
      </div>
    );
    if (passage) return <div className="explanation passage">{body}{footer}</div>;
    return (
      <div className={reader ? "explanation reader" : "explanation"}>
        {reader ? <>
          <div className="reading-head">
            <h2><Icon name="translate" />译文</h2>
          </div>
          {body}
        </> : <div className="result-top">{body}</div>}
        {footer}
      </div>
    );
  }

  const word = result.kind === "word";
  const title = word ? result.headword : result.learningTargetText;
  const primary = primaryMeaning(result);
  const original = result.sourceSentence || result.sourceText;
  const otherMeanings = word && result.basicMeanings.filter(meaning => meaning !== primary).join("；");

  return (
    <div className="explanation">
      <div className="result-top">
        <header className="result-heading">
          <h1>{title}</h1>
          {word && result.phonetic && <span className="phonetic">{result.phonetic}</span>}
          {word && result.partOfSpeech && <span className="part-of-speech">{result.partOfSpeech}</span>}
        </header>
      </div>
      <div className="result-body">
        {primary !== title && <p className="primary-meaning" lang={result.reverse ? undefined : result.targetLanguage}>{primary}</p>}
        <Details open={expanded}>
        {!lookup && result.sourceSentence && (
          <div className="context">
            <BilingualText en={result.sourceSentence} zh={result.sourceSentenceZh} term={highlightText} />
          </div>
        )}
        {lookup && (!back || result.sourceSentence) && (
          <Section icon="lines" title="原文">
            <Source text={original} lookup={lookup} spokenInFooter={speechText}
              speechText={word && original === result.learningTargetText ? wordSpeech(result) : original} />
          </Section>
        )}
        {lookup && result.sourceSentenceZh && <p className="gloss">{result.sourceSentenceZh}</p>}
        {otherMeanings && otherMeanings !== title && <p className="meanings">{otherMeanings}</p>}
        {word ? (
          <>
            <Terms title="常见搭配" icon="link" items={result.phrases.map(item => [item.phrase, item.meaning])} />
            <Terms title="近义辨析" icon="compare" items={result.nearMeanings.map(item => [item.term, item.meaning])} />
          </>
        ) : result.composition && (
          <Section icon="link" title="结构"><p>{result.composition}</p></Section>
        )}
        {result.examples.length > 0 && (
          <Section icon="quote" title="例句">
            {result.examples.map((item, index) =>
              <BilingualText key={index} en={item.en} zh={item.zh} term={highlightText} />)}
          </Section>
        )}
        </Details>
      </div>
      {footer}
    </div>
  );
}
