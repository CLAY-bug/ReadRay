export type QueryType = "word" | "phrase" | "sentence" | "paragraph";

export type PhraseItem = {
  phrase: string;
  meaning: string;
};

export type NearMeaningItem = {
  term: string;
  meaning: string;
};

export type ExampleItem = {
  en: string;
  zh: string;
};

export type KeyPointItem = {
  expression: string;
  meaning: string;
};

export type WordExplanationCard = {
  queryType: "word";
  sourceText: string;
  learningTargetText: string;
  headword: string;
  partOfSpeech?: string | null;
  phonetic?: string | null;
  basicMeanings: string[];
  contextMeaning?: string | null;
  sourceSentence?: string | null;
  sourceSentenceZh?: string | null;
  phrases: PhraseItem[];
  nearMeanings: NearMeaningItem[];
  examples: ExampleItem[];
};

export type PhraseExplanationCard = {
  queryType: "phrase";
  sourceText: string;
  learningTargetText: string;
  basicMeaning: string;
  contextMeaning?: string | null;
  composition?: string | null;
  sourceSentence?: string | null;
  sourceSentenceZh?: string | null;
  examples: ExampleItem[];
};

export type SentenceExplanationCard = {
  queryType: "sentence";
  sourceText: string;
  learningTargetText: string;
  translation: string;
  keyPoints: KeyPointItem[];
  explanation?: string | null;
};

export type ParagraphExplanationCard = {
  queryType: "paragraph";
  sourceText: string;
  learningTargetText: string;
  translation: string;
  keyPoints: KeyPointItem[];
  summary?: string | null;
};

export type ExplanationCard =
  | WordExplanationCard
  | PhraseExplanationCard
  | SentenceExplanationCard
  | ParagraphExplanationCard;
