import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./tooltip.css";

// 与卡片平级，避免被滚动容器裁切，也不参与浮窗的尺寸测量。
export default function Tooltip() {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const bubble = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    let timer: number | undefined;
    function dismiss() {
      window.clearTimeout(timer);
      setAnchor(undefined);
    }
    function track(event: PointerEvent | FocusEvent) {
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-hint]:not(:disabled)") : null;
      if (!target || (event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) return;
      dismiss();
      if (event.type === "focusin" && target.matches(":focus-visible")) {
        setAnchor(target);
      } else if (event instanceof PointerEvent && event.type === "pointerover" && !event.buttons && event.pointerType !== "touch") {
        timer = window.setTimeout(() => {
          if (target.isConnected && target.matches(":hover:not(:disabled)")) setAnchor(target);
        }, 360);
      }
    }
    document.addEventListener("pointerover", track, { signal });
    document.addEventListener("pointerout", track, { signal });
    document.addEventListener("focusin", track, { signal });
    document.addEventListener("focusout", dismiss, { signal });
    document.addEventListener("pointerdown", dismiss, { signal });
    document.addEventListener("keydown", dismiss, { signal });
    // WebView 聚焦时也可能自动滚动。只收起已有提示，待显示的提示会重新检查悬停位置。
    document.addEventListener("scroll", () => setAnchor(undefined), { signal, capture: true });
    window.addEventListener("resize", dismiss, { signal });
    window.addEventListener("blur", dismiss, { signal });
    return () => {
      window.clearTimeout(timer);
      events.abort();
    };
  }, []);

  useLayoutEffect(() => {
    const tip = bubble.current;
    if (!anchor || !tip) return;
    const rect = anchor.getBoundingClientRect();
    const card = anchor.closest(".card")?.getBoundingClientRect();
    const stage = anchor.closest(".preview-stage")?.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = tip;
    const center = rect.left + rect.width / 2;
    const left = Math.max(10, card?.left ?? 0);
    const right = Math.min(window.innerWidth - 10, card?.right ?? window.innerWidth);
    const bottom = window.innerHeight - 8;
    // 预览的底栏提示放在卡片外，实际浮窗则在窗口内选择有空间的一侧。
    const below = (stage && card && anchor.closest(".result-tools") ? card.bottom : rect.bottom) + 10;
    const above = rect.top - height - 10;
    const fitsBelow = below + height <= Math.min(bottom, stage?.bottom ?? bottom);
    let x = Math.max(left, Math.min(center - width / 2, right - width));
    let y = below;
    let side = "below";
    if (above >= 8 && (!fitsBelow || (!stage && anchor.matches(".pin")))) {
      y = above;
      side = "above";
    } else if (!fitsBelow && rect.left - width - 10 >= left) {
      // 等待胶囊和工具条只有一行高，给最右侧的按钮留出点击空间。
      x = rect.left - width - 10;
      y = rect.top + (rect.height - height) / 2;
      side = "left";
    }
    tip.style.left = x + "px";
    tip.style.top = Math.max(8, Math.min(y, bottom - height)) + "px";
    tip.style.setProperty("--tip-center", center - x + "px");
    tip.dataset.side = side;
    // 朗读结束或复制反馈复位时，不保留过期的状态提示。
    const observer = new MutationObserver(() => setAnchor(undefined));
    observer.observe(anchor, { attributeFilter: ["data-hint", "disabled"] });
    return () => observer.disconnect();
  }, [anchor]);

  if (!anchor) return null;
  return (
    <div className="tooltip" role="tooltip" ref={bubble}>
      <span className="tooltip-text">{anchor.dataset.hint}</span>
    </div>
  );
}
