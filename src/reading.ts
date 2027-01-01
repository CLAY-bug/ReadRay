import type { ResolvedLanguage } from "./language";
import type { SentenceExplanationResult } from "./explanationViewModel";

export type Area = { x: number; y: number; width: number; height: number };
export type Picture = { data: string; width: number; height: number; shot: boolean };
export type ImageBlock =
  | { type: "meta" | "title" | "heading" | "paragraph" | "list" | "menu" | "diagram" | "figure" | "aside"; text: string }
  | { type: "table"; header?: boolean; rows: string[][] };
export type Reading = {
  issue?: string;
  blocks?: ImageBlock[];
  sourceText: string;
  translation?: string;
  targetLanguage?: ResolvedLanguage;
};

// 只有用户确认，或已明确开启直译的首次手动拖选，才能发送图片。
export type CaptureIntent = "confirmed" | "direct";
const directKey = "readray.desktop.directCapture";
export function directCaptureEnabled() {
  try { return window.localStorage.getItem(directKey) === "true"; }
  catch { return false; }
}
export function saveDirectCapture(enabled: boolean) {
  window.localStorage.setItem(directKey, String(enabled));
}
export function shouldTranslateCapture(intent: CaptureIntent) {
  return intent === "confirmed" || (intent === "direct" && directCaptureEnabled());
}

export function imageSentence(reading: Reading): SentenceExplanationResult {
  return {
    kind: "sentence", sourceText: reading.sourceText, targetLanguage: reading.targetLanguage,
    translation: reading.translation ?? "", learningTargetText: "", keyPoints: [],
    blocks: reading.translation && reading.blocks?.length ? reading.blocks : undefined,
  };
}

export function sizeError(width: number, height: number) {
  if (width < 2 || height < 2) return "区域太小，请重新选择。";
  if (width > 8192 || height > 8192 || width * height > 12_000_000) return "图片过大，请限制在 1200 万像素内，单边不超过 8192 像素。";
  return "";
}

function canvasFor(width: number, height: number) {
  const error = sizeError(width, height);
  if (error) throw error;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw "无法处理图片，请缩小范围。";
  return ctx;
}

function picture(ctx: CanvasRenderingContext2D, shot: boolean): Picture {
  const { canvas } = ctx;
  const { width, height } = canvas;
  const data = canvas.toDataURL("image/png");
  canvas.width = 0;
  if (!data.startsWith("data:image/png;base64,") || data.length > 16 * 1024 * 1024 + 22)
    throw "图片编码后超过 12 MiB，请缩小范围。";
  return { width, height, data, shot };
}

export function fromScreen(buffer: ArrayBuffer) {
  const header = new DataView(buffer);
  const width = header.getUint32(0, true);
  const height = header.getUint32(4, true);
  const ctx = canvasFor(width, height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer, 8), width, height), 0, 0);
  return picture(ctx, true);
}

export async function fromFile(blob: Blob) {
  if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(blob.type)) throw "请提供 PNG、JPEG、WebP、GIF 或 BMP 图片。";
  if (blob.size > 12 * 1024 * 1024) throw "图片超过 12 MiB，请缩小后重试。";
  const bitmap = await createImageBitmap(blob).catch(() => { throw "无法解码图片，请换一张图片。"; });
  try {
    // Re-render only visible pixels. No filename, EXIF, other frames or clipboard HTML.
    const ctx = canvasFor(bitmap.width, bitmap.height);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    return picture(ctx, false);
  } finally {
    bitmap.close();
  }
}

export async function readPaste() {
  const items = await navigator.clipboard.read().catch(() => { throw "无法读取剪贴板，请直接按 Ctrl + V。"; });
  for (const item of items) {
    const image = item.types.find(t => t.startsWith("image/"));
    if (image) return fromFile(await item.getType(image));
    if (item.types.includes("text/plain")) return (await item.getType("text/plain")).text();
  }
  throw "剪贴板里没有文字或图片。";
}

// 每个 WebView 按需复用中日文分词器，纯英文和韩文只需要下面的正则。
const segmenters: Partial<Record<"ja" | "zh", Intl.Segmenter>> = {};

// Preserve technical names such as C++, C#, HTTP/2, foo_bar, .NET and round-trip.
export function tokens(text: string) {
  const pattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]+|[\p{Script=Hangul}]+|\.?[\p{Script=Latin}\p{M}0-9_]+(?:[./'’_-][\p{Script=Latin}\p{M}0-9_]+)*(?:\+\+|#)?/gu;
  const words: { text: string; index: number }[] = [];
  const Segmenter = Intl.Segmenter;
  let language: "ja" | "zh" | undefined;
  for (const match of text.matchAll(pattern)) {
    const index = match.index!;
    const token = match[0];
    if (Segmenter && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]/u.test(token)) {
      language ??= /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? "ja" : "zh";
      const segmenter = segmenters[language] ??= new Segmenter(language, { granularity: "word" });
      for (const part of segmenter.segment(token)) {
        if (part.isWordLike) words.push({text: part.segment, index: index + part.index});
      }
    } else if (/[\p{L}\d]/u.test(token)) words.push({text: token, index});
  }
  return words;
}

// 词按位置排列且不重叠。拖动时只定位两个端点，不逐词扫描整段。
function firstStartingAtOrAfter(words: ReturnType<typeof tokens>, offset: number) {
  let lo = 0, hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (words[mid].index < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// DOM Range 和分词位置均使用 UTF-16 偏移。保留词之间原有的空格、换行和标点。
export function wholeWords(words: ReturnType<typeof tokens>, from: number, to: number) {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  if (lo === hi) return;
  let first = firstStartingAtOrAfter(words, lo);
  if (first > 0) {
    const previous = words[first - 1];
    if (previous.index + previous.text.length > lo) first--;
  }
  if (first === words.length || words[first].index >= hi) return;
  const last = firstStartingAtOrAfter(words, hi) - 1;
  return { first, last, start: words[first].index, end: words[last].index + words[last].text.length };
}

export function lookupContext(source: string, term: string, index: number) {
  const end = index + term.length;
  const boundary = /[。！？!?\n]|[.](?=\s|$)/g;
  let from = 0;
  let to = source.length;
  for (const match of source.matchAll(boundary)) {
    if (match.index! < index) from = match.index! + 1;
    if (match.index! >= end) { to = match.index! + 1; break; }
  }
  return source.slice(from, to).trim();
}
