import { useState, type ReactNode } from "react";
import type { ExplanationResult } from "../explanationViewModel";
import Icon, { type IconName } from "./Icon";

import { Copy, LookupAction, Source, SourceTools, Speak, type Lookup, type Phrase } from "./ReadingTools";
import type { ImageMode } from "../reading";
import ImageTranslation from "./ImageTranslation";

type Props = {
  expanded?: boolean;
  reading?: boolean;
  openBlocks?: number[];
  toggleBlock?: (index: number) => void;
  toggle?: () => void;
  lookup?: Lookup;
  back?: () => void;
  imageMode?: ImageMode;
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

export function readingActions(result: ExplanationResult) {
  const long = result.kind === "sentence" || result.kind === "paragraph";
  const output = long ? result.translation || result.sourceText :
    result.reverse ? result.learningTargetText :
      result.contextMeaning || (result.kind === "word" ? result.basicMeanings.join("；") : result.basicMeaning);
  const readSource = !result.targetLanguage || result.targetLanguage.startsWith("zh-");
  const speechText = readSource ? (long ? result.sourceText : result.learningTargetText) : output;
  return { output, speechText };
}

export default function ExplanationResultContent({
  result, highlightText, expanded = true, toggle, lookup, back, imageMode, pin, reading = false,
  openBlocks = [], toggleBlock, activity, previewSpeech,
}: Props) {
  const [phrase, setPhrase] = useState<Phrase>();
  const extract = imageMode === "extract";
  const long = result.kind === "sentence" || result.kind === "paragraph";
  const blocks = result.kind === "sentence" && imageMode === "translate" ? result.blocks : undefined;
  const reader = reading && long && (expanded || extract || !!blocks?.length);
  const sentencePreview = result.kind === "sentence" && !!previewSpeech;
  const label = sentencePreview ? "详细解析" : imageMode ? "识别原文" : long ? "原文" : "详细释义";
  const { output, speechText } = readingActions(result);

  // Keep the same audio control mounted while changing the scroll layout.
  const footer = activity ?? ((!extract || reader) && (
    <div className="result-tools">
      {back && <button className="tool return" data-hint="返回 · Esc" aria-keyshortcuts="Escape" onClick={back}><Icon name="back" />整句</button>}
      {extract ? <SourceTools text={result.sourceText} /> : <>
        <Speak text={previewSpeech ?? speechText} preview={!!previewSpeech} />
        <Copy text={output} label={blocks ? "复制完整译文" : "复制译文"} />
      </>}
      {reader && (expanded || extract) && lookup && <div className="reading-lookup">
        <LookupAction phrase={phrase} text={result.sourceText} lookup={lookup} />
      </div>}
      {!extract && toggle && <button className="tool opener" onClick={toggle} aria-expanded={expanded}>
        {expanded ? "收起" : label}<Icon name="down" size={14} />
      </button>}
    </div>
  ));

  if (long) {
    const sentence = result.kind === "sentence";
    const note = sentence ? result.explanation : result.summary;
    const original = <Source text={result.sourceText} lookup={lookup}
      onPhrase={reader ? setPhrase : undefined} spokenInFooter={extract ? undefined : speechText} />;
    const notes = expanded && <>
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
            <div className="preview-original-tools">
              {pin}
              <Copy text={result.sourceText} label="复制原文" />
            </div>
          </div>
          <p className="translation" lang={result.targetLanguage} aria-label="译文">{result.translation}</p>
          {notes}
        </div>
        {footer}
      </div>;
    }
    const body = (
      <div className="result-body" tabIndex={reader ? 0 : undefined} aria-label={reader ? "阅读内容" : undefined}>
        {extract ? (reader ? original : <Section icon="lines" title={label}>{original}</Section>) : <>
          {blocks && toggleBlock
            ? <ImageTranslation blocks={blocks} language={result.targetLanguage} open={openBlocks} toggle={toggleBlock} />
            : <p className="translation" lang={result.targetLanguage} aria-label="译文"
                data-short={result.translation.length <= 48}>{result.translation}</p>}
          {expanded && <>
            <Section icon="lines" title={label}
              tools={reader && <SourceTools text={result.sourceText} spokenInFooter={speechText} />}>
              {original}
            </Section>
            {notes}
          </>}
        </>}
      </div>
    );
    return (
      <div className={reader ? "explanation reader" : "explanation"}>
        {reader ? <>
          <div className="reading-head">
            <h2><Icon name={extract ? "lines" : "translate"} />{extract ? label : "译文"}</h2>
            {pin}
          </div>
          {body}
        </> : <div className="result-top">{body}{pin}</div>}
        {footer}
      </div>
    );
  }

  const word = result.kind === "word";
  const title = word ? result.headword : result.learningTargetText;
  const meanings = word ? result.basicMeanings : [result.basicMeaning];
  const primary = result.contextMeaning || meanings.join("；");
  const otherMeanings = result.contextMeaning
    ? meanings.filter(meaning => meaning !== primary).join("；")
    : "";

  return (
    <div className="explanation">
      <div className="result-top">
        <header className="result-heading">
          <h1>{title}</h1>
          {word && result.phonetic && <span className="phonetic">{result.phonetic}</span>}
          {word && result.partOfSpeech && <span className="part-of-speech">{result.partOfSpeech}</span>}
        </header>
        {pin}
      </div>
      <div className="result-body">
        {primary !== title && <p className="primary-meaning" lang={result.reverse ? undefined : result.targetLanguage}>{primary}</p>}
        {expanded && <>
        {!lookup && result.sourceSentence && (
          <div className="context">
            <BilingualText en={result.sourceSentence} zh={result.sourceSentenceZh} term={highlightText} />
          </div>
        )}
        {lookup && (!back || result.sourceSentence) && (
          <Section icon="lines" title="原文">
            <Source text={result.sourceSentence || result.sourceText} lookup={lookup} spokenInFooter={speechText} />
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
        </>}
      </div>
      {footer}
    </div>
  );
}
