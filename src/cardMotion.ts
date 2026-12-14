export const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
  document.documentElement.dataset.motion === "reduce";

// 动画只改变容器的边界。工具栏参与正常的弹性布局，文字不做缩放。
const settle = "cubic-bezier(.28,.48,.26,1)";
const ease = "cubic-bezier(.2,.82,.18,1)";

export function heightTransition(from: number, to: number) {
  const distance = to - from;
  const overshoot = Math.sign(distance) * Math.min(4, Math.abs(distance) * .012);
  return {
    duration: distance > 0 ? 280 : 235,
    frames: [
      { height: from + "px", easing: settle },
      { height: to + overshoot + "px", offset: .76, easing: "ease-in-out" },
      { height: to + "px" },
    ],
  };
}

export function resizeCard(el: HTMLElement, from: number, to: number, clipped: boolean, done?: () => void) {
  const { frames, duration } = heightTransition(from, to);
  const body = el.querySelector(".result-body");
  const scrolled = from > to && body && body.scrollTop > 0;
  el.dataset.resizing = scrolled ? "scrolled" : clipped ? "clipped" : "";
  // 上沿随标题一起移动，向上展开时平滑到达目标，不让标题跟随外框回弹。
  const motion = el.hasAttribute("data-above") ? [frames[0], frames[2]] : frames;
  const animation = el.animate(motion, { duration, fill: "both" });
  const cancel = () => {
    animation.onfinish = null;
    animation.cancel();
    delete el.dataset.resizing;
  };
  animation.onfinish = () => { cancel(); done?.(); };
  return cancel;
}

// 仅在已显示的加载条交接前读取一次，保留当前读秒和流光所在的位置。
export function snapshotWaiting(card: HTMLElement | null) {
  const waiting = card?.querySelector<HTMLElement>(":scope > .waiting");
  if (!waiting || !card || reduceMotion() || card.dataset.stage !== "loading") return;
  const sweep = getComputedStyle(waiting, "::after");
  const width = parseFloat(sweep.width);
  const shift = sweep.transform === "none" ? 0 : new DOMMatrixReadOnly(sweep.transform).m41;
  const offset = shift + (width - card.clientWidth) / 2;
  const copy = waiting.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  return { copy, width, offset };
}

type Capsule = NonNullable<ReturnType<typeof snapshotWaiting>>;

type Size = { width: number; height: number };

export function revealAnswer(el: HTMLElement, capsule: Capsule, from: Size, to: Size,
  visibleHeight: number, done: () => void) {
  const { copy, offset } = capsule;
  const style = getComputedStyle(el);
  const radius = style.borderRadius;
  const side = parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
  const block = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 2 * parseFloat(style.borderTopWidth);
  el.style.setProperty("--answer-width", to.width - 2 * side + "px");
  el.style.setProperty("--answer-height", visibleHeight - block + "px");
  el.dataset.arriving = to.height > visibleHeight ? "clipped" : "";
  copy.classList.add("leaving");
  copy.style.width = from.width - 2 * parseFloat(style.borderLeftWidth) + "px";
  el.append(copy);
  const { frames, duration } = heightTransition(from.height, visibleHeight);
  const shell = el.animate([
    { ...frames[0], width: from.width + "px", borderRadius: "26px" },
    { ...frames[1], width: to.width + 2 + "px", borderRadius: radius },
    { ...frames[2], width: to.width + "px", borderRadius: radius },
  ], { duration, fill: "both" });
  const fade = copy.animate([{ opacity: 1, filter: "blur(0)" }, { opacity: 0, filter: "blur(2.5px)" }],
    { duration: 86, fill: "both", easing: "ease-in" });
  const ray = el.animate([
    { width: capsule.width + "px", transform: "translateX(" + offset + "px)", opacity: .65 },
    { width: "34px", transform: "translateX(0)", opacity: 1 },
  ], { pseudoElement: "::after", duration: 260, easing: "cubic-bezier(.3,.15,.18,1)" });
  const incoming: Animation[] = [];
  const show = (selector: string, delay: number) => {
    for (const item of el.querySelectorAll(selector)) {
      incoming.push(item.animate([
        { opacity: 0, filter: "blur(2px)", transform: "translateY(3px)" },
        { opacity: 1, filter: "blur(0)", transform: "none" },
      ], { delay, duration: 155, easing: ease, fill: "backwards" }));
    }
  };
  show(".result-heading h1, .primary-meaning, .result-body > .translation, .image-translation, .reading-head", 78);
  show(".phonetic, .part-of-speech, .pin", 100);
  show(".result-tools", 125);
  const cancel = () => {
    shell.onfinish = null;
    for (const animation of [shell, fade, ray, ...incoming]) animation.cancel();
    copy.remove();
    delete el.dataset.arriving;
    el.style.removeProperty("--answer-width");
    el.style.removeProperty("--answer-height");
  };
  shell.onfinish = () => { cancel(); done(); };
  return cancel;
}
