import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";

export const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
  document.documentElement.dataset.motion === "reduce";

type Placement = { above: boolean; maxHeight: number };
type Frame = Placement & { id: number; width: number; height: number };

export function needsReadingLayout(eligible: boolean, height: number, maxHeight: number) {
  // Allow one logical pixel for fractional DPI and the measurement round-up.
  return eligible && height > maxHeight + 1;
}

// The native window follows the actual visible size. Animate the outline, never scale glyphs.
export function useOverlay(card: RefObject<HTMLElement | null>, id: number, width: number,
  loading: boolean, moved: boolean, content: {stage: string} | null, theme: string, onError: () => void,
  canRead = false) {
  const [readerFor, setReaderFor] = useState<typeof content>(null);
  const reading = canRead && readerFor === content && content !== null;
  const previous = useRef<Frame | undefined>(undefined);
  useLayoutEffect(() => {
    if (!reading) setReaderFor(null);
    const el = card.current;
    if (!el || !id) { previous.current = undefined; return; }
    let alive = true;
    let resize = 0;
    let timer = 0;
    let animation: Animation | undefined;
    const reset = () => {
      el.style.height = "";
      el.style.paddingBlockStart = "";
      el.style.paddingInline = "";
      el.style.overflow = "";
      el.removeAttribute("data-shrinking");
    };
    const inset = parseFloat(getComputedStyle(document.body).paddingLeft);
    const old = previous.current;
    const measure = () => {
      if (!alive) return;
      el.style.width = width + "px";
      el.style.maxHeight = "none";
      const height = Math.ceil(el.getBoundingClientRect().height);
      el.style.width = "";
      el.style.maxHeight = "";
      const before = previous.current;
      const same = before?.id === id;
      const frame: Frame = { id, width, height, above: before?.above ?? false,
        maxHeight: same && !moved ? before.maxHeight : Infinity };
      // Test the ordinary layout once, before paint when the monitor limit is already known.
      // Keep the decision for this expansion even if the wider lines then fit.
      const useReader = (limit: number) => needsReadingLayout(canRead && !reading, height + 2 * inset, limit);
      if (useReader(frame.maxHeight)) {
        setReaderFor(content);
        return;
      }
      const animate = same && !reduceMotion() && (before.width !== width || before.height !== height);
      const oldHeight = before ? Math.min(before.height, window.innerHeight - 2 * inset) : 0;
      const shrink = animate && content?.stage !== "loading" && before.width >= width && oldHeight > height;
      const present = () => {
        if (!alive) return;
        previous.current = frame;
        void invoke<Placement>("present_overlay", {
          id, width: width + 2 * inset, height: height + 2 * inset, editing: content?.stage === "input", probing: content?.stage === "probing", moved,
        }).then(placement => {
          if (!alive || previous.current !== frame) return;
          Object.assign(frame, placement);
          if (useReader(placement.maxHeight)) setReaderFor(content);
        }).catch(error => {
          if (alive && String(error) !== "selection_cancelled") onError();
        });
      };
      if (animate) {
        const x = Math.max(0, shrink ? before.width - width : width - before.width) / 2;
        // A tall table or diagram scrolls inside the window. Animate only the visible part.
        const visibleHeight = Math.min(height, before.maxHeight - 2 * inset);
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
    // Cached answers bypass the capsule entirely.
    if (loading && old?.id !== id) timer = window.setTimeout(measure, 16);
    else measure();
    const relayout = () => {
      if (!alive || previous.current?.id !== id) return;
      cancelAnimationFrame(resize);
      resize = requestAnimationFrame(() => {
        if (!alive || el.style.height) return;
        measure();
      });
    };
    document.fonts.addEventListener("loadingdone",relayout);
    el.addEventListener("load",relayout,true);
    return () => {
      alive = false;
      animation?.cancel();
      reset();
      clearTimeout(timer);
      cancelAnimationFrame(resize);
      document.fonts.removeEventListener("loadingdone",relayout);
      el.removeEventListener("load",relayout,true);
    };
  }, [card, id, width, loading, moved, content, theme, onError, canRead, reading]);
  return reading;
}
