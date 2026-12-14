import type {
  ExampleItem,
  ExplanationCard,
  KeyPointItem,
  NearMeaningItem,
  PhraseItem,
} from "./types/explanation";
import { sourceSentenceForDisplay } from "./sourceSentenceDisplay";

import type { ResolvedLanguage } from "./language";
import type { ImageBlock } from "./reading";

type SharedResult = {
  targetLanguage?: ResolvedLanguage;
  reverse?: boolean;
  sourceText: string;
  learningTargetText: string;
};

export type WordExplanationResult = SharedResult & {
  kind: "word";
  headword: string;
  partOfSpeech?: string;
  phonetic?: string;
  basicMeanings: string[];
  contextMeaning?: string;
  sourceSentence?: string;
  sourceSentenceZh?: string;
  phrases: PhraseItem[];
  nearMeanings: NearMeaningItem[];
  examples: ExampleItem[];
};

export type PhraseExplanationResult = SharedResult & {
  kind: "phrase";
  basicMeaning: string;
  composition?: string;
  sourceSentence?: string;
  sourceSentenceZh?: string;
  examples: ExampleItem[];
};

export type SentenceExplanationResult = SharedResult & {
  kind: "sentence";
  blocks?: ImageBlock[];
  translation: string;
  keyPoints: KeyPointItem[];
  explanation?: string;
};

export type ParagraphExplanationResult = SharedResult & {
  kind: "paragraph";
  translation: string;
  keyPoints: KeyPointItem[];
  summary?: string;
};

export type ExplanationResult =
  | WordExplanationResult
  | PhraseExplanationResult
  | SentenceExplanationResult
  | ParagraphExplanationResult;

function optionalText(value?: string | null) {
  const normalized = value?.trim();
  return normalized || undefined;
}

// 只去掉明确的讲解套话。保留术语限定、缩写和完整译名，不按字数截断。
const contextIntro = /^(?:该词|这个词)?在?(?:这里|此处|句中|文中|(?:本句|该句|此句|这句话)中?|(?:当前|此|该)?(?:上下文|语境)[中下])[，,]?\s*(?:的意思是|是指|意为|指的是|表示|指|译为|可译为)\s*[：:]?\s*/u;

// 短语和短句只去掉模型额外加在译文前的引导语，不拆分句子或删除正文中的括号。
function selectionTranslation(source: string, value: string) {
  const text = value.trim();
  if (!contextIntro.test(text) || /\b(?:here|context|sentence|passage)\b|这里|此处|句中|文中|语境|上下文/iu.test(source)) return text;
  const body = text.replace(contextIntro, "");
  const quoted = /^(?:“([^”]+)”|"([^"]+)")。?$/u.exec(body);
  return quoted?.[1] ?? quoted?.[2] ?? (body || text);
}

function directGloss(value: string) {
  const gloss = value.trim()
    .replace(/[（(](?:用于|用来|此处|这里|在本句|在上下文|表示|强调|说明)[^()（）]*[）)]。?$/u, "")
    .replace(contextIntro, "")
    .replace(/[，,；;]\s*(?:在?(?:此处|这里|本句|该句|此句|上下文|语境)中?|用于强调|而非|而不是).*$/u, "")
    .trim().replace(/。$/u, "");
  return gloss || value.trim();
}

function wordGlosses(card: Extract<ExplanationCard, {queryType: "word"}>) {
  const senses = card.basicMeanings.map(directGloss).flatMap(value =>
    /[（(]/u.test(value) ? [value] : value.split("；").map(s => s.trim())
  ).filter(Boolean);
  const basicMeanings = senses.length ? [...new Set(senses)] : card.basicMeanings;
  const raw = optionalText(card.contextMeaning);
  if (!raw) return { basicMeanings };
  const gloss = directGloss(raw);
  // 模型有时把整句分析放进语境义。优先选分析中明确提到的已有义项，
  // 找不到时用提示词约定的首选译义，避免把半句话当成译文。
  if ((contextIntro.test(raw) && gloss.length > 16) || /^指.+(?:这个|作为)/u.test(gloss)) {
    const match = basicMeanings.filter(sense => sense.length > 1 && gloss.includes(sense))
      .sort((a, b) => b.length - a.length)[0];
    return { basicMeanings, contextMeaning: match ?? basicMeanings[0] };
  }
  return { basicMeanings, contextMeaning: gloss };
}

export function mapExplanationCard(card: ExplanationCard): ExplanationResult {
  switch (card.queryType) {
    case "word": {
      const sourceSentence = sourceSentenceForDisplay(
        card.sourceSentence,
        card.sourceSentenceZh,
      );
      return {
        kind: "word",
        sourceText: card.sourceText,
        learningTargetText: card.learningTargetText,
        headword: card.headword,
        partOfSpeech: optionalText(card.partOfSpeech),
        phonetic: optionalText(card.phonetic),
        ...wordGlosses(card),
        ...sourceSentence,
        phrases: card.phrases,
        nearMeanings: card.nearMeanings,
        examples: card.examples,
      };
    }
    case "phrase": {
      const sourceSentence = sourceSentenceForDisplay(
        card.sourceSentence,
        card.sourceSentenceZh,
      );
      return {
        kind: "phrase",
        sourceText: card.sourceText,
        learningTargetText: card.learningTargetText,
        basicMeaning: selectionTranslation(card.sourceText, card.basicMeaning),
        composition: optionalText(card.composition),
        ...sourceSentence,
        examples: card.examples,
      };
    }
    case "sentence":
      return {
        kind: "sentence",
        sourceText: card.sourceText,
        learningTargetText: card.learningTargetText,
        translation: selectionTranslation(card.sourceText, card.translation),
        keyPoints: card.keyPoints,
        explanation: optionalText(card.explanation),
      };
    case "paragraph":
      return {
        kind: "paragraph",
        sourceText: card.sourceText,
        learningTargetText: card.learningTargetText,
        translation: card.translation,
        keyPoints: card.keyPoints,
        summary: optionalText(card.summary),
      };
  }
}

export function preferredAnchoredWidth(result: ExplanationResult) {
  switch (result.kind) {
    case "word":
    case "phrase": {
      // 首次展示就按完整内容选宽度，展开时只改变高度。
      const longPair = result.kind === "word" && result.phrases?.some(item => item.phrase.length > 18);
      if (longPair || (result.sourceSentence?.length ?? 0) > 90 || result.examples?.some(item => item.en.length > 40)) {
        return 408;
      }
      return result.kind === "word" ? 344 : 364;
    }
    case "sentence":
      if (result.blocks?.some(b => b.type === "table")) return 520;
      if (result.blocks?.length) return result.translation.length > 72 ? 466 : 396;
      return result.translation.length > 90 ? 466 : 364;
    case "paragraph":
      return 520;
  }
}

export function isLongText(result: SentenceExplanationResult | ParagraphExplanationResult) {
  return result.kind === "paragraph" ||
    [result.sourceText, result.translation].some(text => text.length > 48 || text.split("\n").length >= 4);
}

// 图片内容需要在实测超高时切换至带标题的阅读布局。
export function readingCandidate(result: ExplanationResult, expanded: boolean, extract: boolean) {
  if (result.kind === "sentence" && result.blocks?.length && !extract) return true;
  if ((!expanded && !extract) || (result.kind !== "sentence" && result.kind !== "paragraph")) return false;
  return isLongText(result);
}
