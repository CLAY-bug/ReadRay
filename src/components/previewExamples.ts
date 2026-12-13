import type { SentenceExplanationResult, WordExplanationResult } from "../explanationViewModel";
import type { ResolvedLanguage } from "../language";
import wordEn from "../assets/preview/word.txt?raw";
import sentenceEn from "../assets/preview/sentence.txt?raw";
import readingJa from "../assets/preview/word-ja.txt?raw";
import sentenceJa from "../assets/preview/sentence-ja.txt?raw";
import wordKo from "../assets/preview/word-ko.txt?raw";
import sentenceKo from "../assets/preview/sentence-ko.txt?raw";

export type PreviewLanguage = Exclude<ResolvedLanguage, "zh-Hans">;
type Translations = Record<ResolvedLanguage, string>;
type Example = {
  word: Pick<WordExplanationResult, "headword" | "phonetic" | "partOfSpeech" | "phrases" | "nearMeanings" | "examples">;
  meanings: Translations;
  translations: Translations;
  sentence: Pick<SentenceExplanationResult, "keyPoints" | "explanation">;
};

const examples: Record<PreviewLanguage, Example> = {
  en: {
    word: {
      headword: wordEn.trim(), phonetic: "/ˌserənˈdɪpəti/", partOfSpeech: "n.",
      phrases: [
        { phrase: "by serendipity", meaning: "机缘巧合之下" },
        { phrase: "pure serendipity", meaning: "纯属意外之喜" },
      ],
      nearMeanings: [
        { term: "coincidence", meaning: "强调事情碰巧同时发生，未必是好事。" },
        { term: "serendipity", meaning: "强调无意间发现了美好或有用的东西。" },
      ],
      examples: [{ en: "Finding that bookshop was pure serendipity.", zh: "能发现那家书店，纯属意外之喜。" }],
    },
    meanings: {
      "zh-Hans": "机缘巧合；意外之喜",
      en: "a happy discovery made by chance",
      ja: "思いがけない幸運な発見",
      ko: "우연히 찾아온 뜻밖의 행운",
    },
    translations: {
      "zh-Hans": "要是当时没错过末班车，我们就永远不会发现湖边的那家小书店。小镇早已进入梦乡，书店的窗户却还透着灯光。",
      en: sentenceEn.trim(),
      ja: "終電に乗り遅れていなければ、湖畔の小さな書店には出会えなかっただろう。町が寝静まって久しいのに、店の窓にはまだ明かりがともっていた。",
      ko: "막차를 놓치지 않았더라면 호숫가의 작은 서점을 발견하지 못했을 것이다. 마을이 잠든 지 한참이 지나도록 서점 창문에서는 여전히 불빛이 새어 나왔다.",
    },
    sentence: {
      keyPoints: [
        { expression: "Had we not …", meaning: "要不是……，相当于 If we had not …" },
        { expression: "long after", meaning: "在……很久之后" },
      ],
      explanation: "前半句假设我们赶上了末班车，事实恰好相反。whose 指回小书店，补充描写夜里仍亮着灯的窗户。",
    },
  },
  ja: {
    word: {
      headword: "名残惜しい", phonetic: readingJa.trim(), partOfSpeech: "形容詞",
      phrases: [
        { phrase: "別れが名残惜しい", meaning: "临别时依依不舍" },
        { phrase: "名残惜しそうに", meaning: "一副恋恋不舍的样子" },
      ],
      nearMeanings: [
        { term: "惜しい", meaning: "觉得可惜，或惋惜只差一点就能成功。" },
        { term: "名残惜しい", meaning: "美好的时光快结束了，还想再多留一会儿。" },
      ],
      examples: [{ en: "この本屋を離れるのが名残惜しい。", zh: "真舍不得离开这家书店。" }],
    },
    meanings: {
      "zh-Hans": "依依不舍的；令人留恋的",
      en: "reluctant to say goodbye",
      ja: "別れたり、立ち去ったりするのがつらい",
      ko: "헤어지거나 떠나기가 아쉽다",
    },
    translations: {
      "zh-Hans": "我舍不得离开湖边的那家小书店，想着再看一本就走。就这么一本接一本地翻着，不知不觉间，末班公交车已经开走了。",
      en: "I was so reluctant to leave the little bookshop by the lake that I kept reaching for just one more book, until the last bus had gone without my noticing.",
      ja: sentenceJa.trim(),
      ko: "호숫가의 작은 서점을 떠나기가 아쉬워 딱 한 권만 더 보자며 책을 집어 들다 보니 어느새 막차가 떠난 뒤였다.",
    },
    sentence: {
      keyPoints: [
        { expression: "名残惜しくて", meaning: "因为舍不得离开，引出后面的举动。" },
        { expression: "〜ているうちに", meaning: "正做着某事时，另一件事悄然发生了。" },
      ],
      explanation: "「あと一冊だけ」是心里的自言自语。读到句末的「出てしまっていた」才知道，等回过神来，车早就走了。",
    },
  },
  ko: {
    word: {
      headword: wordKo.trim(), phonetic: "[어렴푸시]", partOfSpeech: "부사",
      phrases: [
        { phrase: "어렴풋이 기억나다", meaning: "依稀记得" },
        { phrase: "어렴풋이 보이다", meaning: "隐约可见" },
      ],
      nearMeanings: [
        { term: "희미하게", meaning: "侧重光线、声音或印象很微弱。" },
        { term: "어렴풋이", meaning: "虽然不清楚，仍能隐约辨认或回想起来。" },
      ],
      examples: [{ en: "안개 너머로 서점의 불빛이 어렴풋이 보였다.", zh: "隔着雾，依稀可见书店的灯光。" }],
    },
    meanings: {
      "zh-Hans": "依稀；隐隐约约地",
      en: "faintly; vaguely",
      ja: "おぼろげに；かすかに",
      ko: "뚜렷하지 않고 흐릿하게",
    },
    translations: {
      "zh-Hans": "那天买了什么书，我只依稀记得。可走出湖边书店时，初雪落在我肩头的那一刻，至今仍清清楚楚地印在脑海里。",
      en: "I can only vaguely recall which book I bought that day, but I still vividly remember the moment the first snow settled on my shoulders as I left the lakeside bookshop.",
      ja: "あの日どんな本を買ったかはおぼろげにしか覚えていないのに、湖畔の書店を出たとき、肩に初雪が舞い降りた瞬間は今も鮮明に覚えている。",
      ko: sentenceKo.trim(),
    },
    sentence: {
      keyPoints: [
        { expression: "〜ㄹ 뿐이지만", meaning: "虽然只是……，用来引出对比。" },
        { expression: "아직도 생생하다", meaning: "至今仍历历在目。" },
      ],
      explanation: "「나서던」修饰走出书店的“我”，「내려앉던」修饰雪落下的“瞬间”。买了什么书已经模糊，落雪的画面却格外清晰。",
    },
  },
};

// 沿用原有英语预览的方向：目标恰好是示例语言时，展示中文译入该语言。
export function previewExample(language: PreviewLanguage, kind: "word" | "sentence", targetLanguage: ResolvedLanguage) {
  const { word, meanings, sentence, translations } = examples[language];
  const reverse = language === targetLanguage;
  if (kind === "word") {
    const result: WordExplanationResult = {
      ...word, kind, targetLanguage, reverse, basicMeanings: [meanings[targetLanguage]],
      sourceText: reverse ? meanings["zh-Hans"] : word.headword, learningTargetText: word.headword,
    };
    // 日语录音使用假名，避免将单独的汉字词读成中文。
    return { result, speech: language === "ja" ? readingJa.trim() : word.headword };
  }
  const result: SentenceExplanationResult = {
    ...sentence, kind, targetLanguage, translation: translations[targetLanguage],
    sourceText: reverse ? translations["zh-Hans"] : translations[language], learningTargetText: translations[language],
  };
  return { result, speech: translations[language] };
}
