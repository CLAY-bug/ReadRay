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
  contextMeaning?: string;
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
        basicMeanings: card.basicMeanings,
        contextMeaning: optionalText(card.contextMeaning),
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
        basicMeaning: card.basicMeaning,
        contextMeaning: optionalText(card.contextMeaning),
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
        translation: card.translation,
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
      return 344;
    case "phrase":
      return 364;
    case "sentence":
      if (result.blocks?.some(b => b.type === "table")) return 520;
      if (result.blocks?.length) return result.translation.length > 72 ? 466 : 396;
      return result.translation.length > 90 ? 466 : 364;
    case "paragraph":
      return 520;
  }
}

// Short sentences keep their original layout even when they have many notes.
export function readingCandidate(result: ExplanationResult, expanded: boolean, extract: boolean) {
  if (result.kind === "sentence" && result.blocks?.length && !extract) return true;
  if ((!expanded && !extract) || (result.kind !== "sentence" && result.kind !== "paragraph")) return false;
  return [result.sourceText, result.translation].some(text => text.length > 48 || text.split("\n").length >= 4);
}
