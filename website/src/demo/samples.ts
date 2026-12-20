import type { WordExplanationResult } from "../../../src/explanationViewModel";
import { imageSentence } from "../../../src/reading";
const rayLine = "A ray of light fell on a passing ray.";
const optical: Omit<WordExplanationResult, "basicMeanings" | "phrases"> = {
  kind: "word",
  headword: "ray",
  phonetic: "/reɪ/",
  partOfSpeech: "n.",
  targetLanguage: "zh-Hans",
  learningTargetText: "ray",
  sourceText: "ray",
  sourceSentence: rayLine,
  sourceSentenceZh: "一束光落在一条游过的鳐鱼身上。",
  nearMeanings: [],
  examples: [],
};
export const senses: WordExplanationResult[] = [
  {
    ...optical,
    basicMeanings: ["光束"],
    phrases: [
      { phrase: "a ray of light", meaning: "一束光" },
      { phrase: "a ray of hope", meaning: "一线希望" },
    ],
  },
  {
    ...optical,
    basicMeanings: ["鳐鱼"],
    phrases: [
      { phrase: "manta ray", meaning: "蝠鲼" },
      { phrase: "eagle ray", meaning: "鲼" },
    ],
  },
];
export const picture = {
  ...imageSentence({
    sourceText: "Manta rays glide through the water with slow, graceful movements.",
    targetLanguage: "zh-Hans",
    translation: "蝠鲼在水中缓缓滑行，姿态优雅。",
  }),
  keyPoints: [
    { expression: "glide", meaning: "平稳、轻盈地滑行" },
    { expression: "through the water", meaning: "在水中穿行" },
  ],
  explanation:
    "Manta rays glide 是主干。with 后的短语描写滑行的姿态，slow 译成「缓缓」，graceful 译成「姿态优雅」。",
};
export const lexicon: Record<string, string> = {
  "manta rays": "蝠鲼",
  "manta rays glide": "蝠鲼滑行",
  "manta rays glide through the water": "蝠鲼在水中滑行",
  "rays glide": "鳐鱼滑行",
  "glide through": "滑行穿过",
  "glide through the water": "在水中滑行",
  "through the water": "在水中穿行",
  "the water": "水中",
  "with slow, graceful movements": "以缓慢而优雅的姿态",
  "slow, graceful movements": "缓慢而优雅的动作",
  "graceful movements": "优雅的动作",
  "slow, graceful": "缓慢而优雅的",
  "glide through the water with slow, graceful movements": "在水中缓缓滑行，姿态优雅",
  "manta rays glide through the water with slow, graceful movements": "蝠鲼在水中缓缓滑行，姿态优雅。",
  manta: "蝠鲼",
  rays: "鳐鱼",
  glide: "滑行",
  through: "穿过",
  the: "定冠词",
  water: "水",
  with: "以……的方式",
  slow: "缓慢的",
  graceful: "优雅的",
  movements: "动作",
};
