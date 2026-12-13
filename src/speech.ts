import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type SpeechStatus = "idle" | "loading" | "playing" | "error";
type Update = (status: SpeechStatus, error?: string) => void;
const RATE = 24_000;
let sequence = 0;
let current: { stop: () => void } | undefined;

// Web Audio 使用浮点采样。只转换马上要播的片段，不在各个 WebView 再保留音频副本。
export function fillSamples(bytes: ArrayBuffer, output: Float32Array) {
  const input = new DataView(bytes);
  for (let i = 0; i < output.length; i++) output[i] = input.getInt16(2 * i, true) / 32768;
}

export function playSpeech(text: string, update: Update) {
  const token = ++sequence;
  let audio: AudioContext | undefined;
  let unlisten: (() => void) | undefined;
  let closed = false;
  let ended = false;
  let queued = 0;
  let next = 0;
  let started = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  // Bound silence, not total playback duration. Renew on each playable frame.
  function watch() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => stop("语音响应超时，请重试。"), 15_000);
  }

  function stop(error?: string) {
    if (closed) return;
    closed = true;
    clearTimeout(watchdog);
    unlisten?.();
    if (audio) void audio.close().catch(() => {});
    if (started) void invoke("stop_speech", {token}).catch(() => {});
    if (current === control) current = undefined;
    update(error ? "error" : "idle", error);
  }

  async function play() {
    try {
      watch();
      audio = new AudioContext({sampleRate: RATE});
      await audio.resume();
      if (closed) return;
      const off = await getCurrentWindow().listen<number>("readray://speech-stop", event => {
        if (event.payload === token) stop();
      });
      if (closed) { off(); return; }
      unlisten = off;
      await invoke("begin_speech", {token, text});
      started = true;
      if (closed) { void invoke("stop_speech", {token}).catch(() => {}); return; }
      while (!closed) {
        // 将播放队列控制在约 1.5 秒内。长文也不需要解码整段后才开始播放。
        const wait = next - audio.currentTime - 1;
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait * 1000));
        if (closed) return;
        const bytes = await invoke<ArrayBuffer>("speech_frame", {token});
        if (closed) return;
        if (bytes.byteLength === 0) {
          ended = true;
          if (!queued) stop();
          return;
        }
        watch();
        const buffer = audio.createBuffer(1, bytes.byteLength / 2, RATE);
        fillSamples(bytes, buffer.getChannelData(0));
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(audio.destination);
        node.onended = () => {
          node.disconnect();
          queued--;
          if (ended && !queued) stop();
        };
        const at = Math.max(next, audio.currentTime + (queued ? 0 : 0.05));
        node.start(at);
        queued++;
        if (!next) update("playing");
        next = at + buffer.duration;
      }
    } catch (error) {
      if (closed || error === "speech_stopped") { stop(); return; }
      stop(typeof error === "string" ? error : "无法播放语音，请检查音频输出设备。");
    }
  }

  const control = { stop: () => stop() };
  current?.stop();
  current = control;
  update("loading");
  void play();
  return control.stop;
}
