import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { reduceMotion, resizeCard, revealAnswer, type snapshotWaiting } from "./cardMotion";

type Placement = {
  above: boolean; maxHeight: number;
  leftRoom?: number; rightRoom?: number; verticalRoom?: number;
};
type Frame = Placement & { id: number; width: number; height: number; stage?: string; moveRevision: number };
type Content = { stage: string; imageMode?: string };

// 划词结果在选区所在侧展开，超过可用空间就滚动正文，避免展开到一半整张卡开始反向移动。
// 空间过小时只向内挪到能看到标题、正文和工具栏的位置。
export function anchoredHeight(height: number, content: Content | null, room?: number, minimum = 180) {
  if (content?.stage !== "result" || content.imageMode || room === undefined) return height;
  return Math.min(height, Math.max(minimum, Math.floor(room)));
}

export function needsReadingLayout(eligible: boolean, height: number, maxHeight: number) {
  // Allow one logical pixel for fractional DPI and the measurement round-up.
  return eligible && height > maxHeight + 1;
}

// The native window follows the actual visible size. Animate the outline, never scale glyphs.
export function useOverlay(card: RefObject<HTMLElement | null>, id: number, width: number,
  loading: boolean, moveRevision: number, content: Content | null, theme: string, onError: () => void,
  capsule: RefObject<ReturnType<typeof snapshotWaiting>>, motionReduced: boolean, canRead = false) {
  const [readerFor, setReaderFor] = useState<typeof content>(null);
  const reading = canRead && readerFor === content && content !== null;
  const previous = useRef<Frame | undefined>(undefined);
  const captureId = useRef(0);
  useLayoutEffect(() => {
    if (!reading) setReaderFor(null);
    const el = card.current;
    if (!el || !id) {
      captureId.current = content?.stage === "capture" ? id : 0;
      previous.current = undefined;
      return;
    }
    let alive = true;
    let resize = 0;
    let timer = 0;
    let animation: Animation | undefined;
    let stopMotion: (() => void) | undefined;
    let remeasure = false;
    const reset = () => {
      el.style.height = "";
      el.style.paddingBlockStart = "";
      el.style.paddingInline = "";
      el.style.overflow = "";
      el.removeAttribute("data-shrinking");
    };
    const inset = parseFloat(getComputedStyle(document.body).paddingLeft);
    // 从全屏框选切回小窗时，原生 HWND 会比 WebView 先变小。
    // 仍用真实宽度测量，但等到视口切换再显示，避免预览被全屏旧帧闪过。
    const reveal = () => { el.style.visibility = ""; };
    if (captureId.current === id && innerWidth > width + 2 * inset + 1) {
      el.style.visibility = "hidden";
      window.addEventListener("resize", reveal, { once: true });
    }
    captureId.current = 0;
    const old = previous.current;
    const measure = (relayoutOnly = false) => {
      if (!alive) return;
      // 临时解除限高会让 WebView 把 scrollTop 归零，查词等待和松手重测都要保留阅读位置。
      const body = el.querySelector(".result-body");
      const scroll = body?.scrollTop;
      el.style.width = width + "px";
      el.style.maxHeight = "none";
      const height = el.getBoundingClientRect().height;
      const heading = el.querySelector<HTMLElement>(".result-heading")?.offsetHeight ?? 0;
      const minTextRoom = Math.max(180, heading + 136);
      el.style.width = "";
      el.style.maxHeight = "";
      if (body && scroll) body.scrollTop = scroll;
      const before = previous.current;
      const same = before?.id === id;
      if (relayoutOnly && same && before.width === width && Math.abs(before.height - height) < .5) return;
      const sameAnchor = same && before.moveRevision === moveRevision && before.stage !== "probing";
      const placement = sameAnchor ? before : { above: false, maxHeight: Infinity };
      const frame: Frame = { ...placement, id, width, height, stage: content?.stage, moveRevision };
      // 截图阅读布局只判断一次。普通划词的译文始终沿用首次展示的布局。
      const useReader = (limit: number) => needsReadingLayout(canRead && !reading, Math.ceil(height) + 2 * inset, limit);
      if (useReader(frame.maxHeight)) {
        setReaderFor(content);
        return;
      }
      const waiting = capsule.current;
      capsule.current = undefined;
      const animate = sameAnchor && !reduceMotion() && (before.width !== width || Math.abs(before.height - height) > .5);
      const oldHeight = before ? Math.min(before.height, window.innerHeight - 2 * inset) : 0;
      const windowHeight = anchoredHeight(Math.ceil(height) + 2 * inset, content, frame.verticalRoom, minTextRoom);
      const visibleHeight = Math.min(height, Math.min(windowHeight, frame.maxHeight) - 2 * inset);
      const align = () => {
        el.toggleAttribute("data-above", frame.above && content?.stage === "result");
        el.style.setProperty("--vertical-room", frame.verticalRoom === undefined ? null : frame.verticalRoom + "px");
        el.style.setProperty("--left-room", frame.leftRoom === undefined ? null : frame.leftRoom + "px");
        el.style.setProperty("--right-room", frame.rightRoom === undefined ? null : frame.rightRoom + "px");
      };
      align();
      const shrink = animate && content?.stage !== "loading" && before.width >= width && oldHeight > height;
      const present = () => {
        if (!alive) return;
        previous.current = frame;
        void invoke<Placement>("present_overlay", {
          id, width: width + 2 * inset, height: windowHeight, editing: content?.stage === "input", probing: content?.stage === "probing",
          result: content?.stage === "result",
          minTextRoom: content?.stage === "result" && !content.imageMode ? minTextRoom : null,
        }).then(placement => {
          if (!alive || previous.current !== frame) return;
          Object.assign(frame, placement);
          align();
          if (useReader(placement.maxHeight)) setReaderFor(content);
        }).catch(error => {
          if (alive && String(error) !== "selection_cancelled") onError();
        });
      };
      // 原生窗口仅扩展一次，收起则等到动画结束再缩小，避免逐帧跨进程调整窗口。
      if (animate && frame.stage === "result" && oldHeight > 0) {
        const finish = () => {
          stopMotion = undefined;
          if (!alive) return;
          if (shrink) present();
          if (remeasure) { remeasure = false; relayout(); }
        };
        if (before.stage === "loading" && waiting && width > before.width) {
          stopMotion = revealAnswer(el, waiting, before, frame, visibleHeight, finish);
        } else if (before.stage === "result" && before.width === width && Math.abs(visibleHeight - oldHeight) > .5) {
          stopMotion = resizeCard(el, oldHeight, visibleHeight, height > visibleHeight, finish);
        }
        if (stopMotion) {
          if (shrink) previous.current = frame;
          else present();
          return;
        }
      }
      if (animate) {
        const x = Math.max(0, shrink ? before.width - width : width - before.width) / 2;
        // A tall table or diagram scrolls inside the window. Animate only the visible part.
        const y = Math.max(0, shrink ? oldHeight - height : visibleHeight - oldHeight);
        const cut = "inset(" + (before.above ? y : 0) + "px " + x + "px " +
          (before.above ? 0 : y) + "px " + x + "px round " + (loading || before.width < 200 ? 24 : 12) + "px)";
        const full = "inset(0 round " + getComputedStyle(el).borderRadius + ")";
        const keyframes = shrink ? [full,cut] : [cut,full];
        animation = el.animate({ clipPath: keyframes }, {duration: 210, easing: "cubic-bezier(.2,.82,.18,1)"});
      }
      if (shrink) {
        // While the native frame still has its old dimensions, keep the text at
        // the final width and on the edge nearest the selection.
        const style = getComputedStyle(el);
        const top = parseFloat(style.paddingTop);
        const side = parseFloat(style.paddingLeft);
        el.style.height = oldHeight + "px";
        el.style.paddingInline = side + (before.width - width) / 2 + "px";
        el.style.paddingBlockStart = top + (before.above ? oldHeight - height : 0) + "px";
        el.style.overflow = "hidden";
        el.dataset.shrinking = "true";
        timer = window.setTimeout(() => { reset(); present(); }, 195);
      } else present();
    };
    const relayout = () => {
      if (!alive || previous.current?.id !== id) return;
      cancelAnimationFrame(resize);
      resize = requestAnimationFrame(() => {
        if (!alive || el.style.height) return;
        if (stopMotion) { remeasure = true; return; }
        measure(true);
      });
    };
    // Cached answers bypass the capsule entirely.
    if (loading && old?.id !== id) timer = window.setTimeout(() => measure(), 16);
    else measure();
    document.fonts.addEventListener("loadingdone",relayout);
    el.addEventListener("load",relayout,true);
    return () => {
      alive = false;
      if (stopMotion) {
        // 快速反向点击时，下一段从屏幕上的实际高度起步。
        if (previous.current && el.isConnected) previous.current.height = el.getBoundingClientRect().height;
        stopMotion();
      }
      animation?.cancel();
      reset();
      clearTimeout(timer);
      cancelAnimationFrame(resize);
      window.removeEventListener("resize", reveal);
      reveal();
      document.fonts.removeEventListener("loadingdone",relayout);
      el.removeEventListener("load",relayout,true);
    };
  }, [card, id, width, loading, moveRevision, content, theme, onError, canRead, reading, capsule, motionReduced]);
  return reading;
}
