import clips from "virtual:clips";
import type { SpeechStatus } from "../../../src/speech";

let stopCurrent: (() => void) | undefined;
export function silence() {
  stopCurrent?.();
}
export function playSpeech(text: string, update: (status: SpeechStatus, error?: string) => void) {
  silence();
  const url = clips[text.trim().toLowerCase()];
  if (!url) {
    update("error", "此处没有预录音频");
    return () => {};
  }
  const audio = new Audio(new URL(url, document.baseURI).href);
  function stop(error?: string) {
    if (stopCurrent !== cancel) return;
    stopCurrent = undefined;
    audio.onplaying = audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    update(error ? "error" : "idle", error);
  }
  const cancel = () => stop();
  stopCurrent = cancel;
  update("loading");
  audio.onplaying = () => update("playing");
  audio.onended = cancel;
  audio.onerror = () => stop("未能播放，请重试");
  audio.play().catch(() => stop("未能播放，请重试"));
  return cancel;
}
if (typeof window !== "undefined") window.addEventListener("pagehide", silence);
