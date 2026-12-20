export function setupIntro() {
  const root = document.documentElement,
    hero = document.querySelector<HTMLElement>("#intro")!;
  const find = <E extends Element = HTMLElement>(s: string) => hero.querySelector<E>(s)!;
  const logo = document.querySelector<HTMLAnchorElement>(".masthead .logo")!;
  const ocean = find<HTMLImageElement>(".sunwater"),
    first = find(".flow-first"),
    last = find(".flow-last"),
    button = find(".flow-action");
  const glow = find<SVGGElement>(".wake"),
    wakeSize = find<SVGRectElement>("#wake-reveal rect"),
    traveller = find<SVGGElement>(".traveller"),
    art = find(".hero-manta");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const still = () => reduce.matches || root.dataset.motion === "reduce";
  let signalArrival: () => void;
  const arrived = new Promise<void>((resolve) => {
    signalArrival = resolve;
  });
  let fadeOnly = false;
  const mid = () => scrollY < 4;
  const clamp = (n: number) => Math.min(1, Math.max(0, n)),
    ramp = (t: number, start: number, end: number) => clamp((t - start) / (end - start));
  const smooth = (x: number) => x * x * (3 - 2 * x),
    ease = (x: number) => 1 - (1 - x) ** 3;
  const set = (
    node: HTMLElement,
    props: {
      opacity: number;
      transform: string;
      filter?: string;
      maskImage?: string;
      webkitMaskImage?: string;
    },
  ) => Object.assign(node.style, props);
  let task = 0,
    delay = 0,
    previous = 0,
    elapsed = 0,
    inView = true,
    armed = false,
    queuedAt = 0;
  let pending = true,
    ready = false;
  let seed = 1729;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const dust = find(".specks");
  for (let i = 0; i < 33; i++) {
    const point = document.createElement("i"),
      depth = rand();
    point.style.cssText =
      "left:" +
      (34 + 64 * rand()) +
      "%;top:" +
      (11 + 58 * rand()) +
      "%;--diameter:" +
      (0.6 + depth * 1.8) +
      "px;--cycle:" +
      (6 + rand() * 11) +
      "s;--delay:-" +
      rand() * 15 +
      "s;--light:" +
      (0.11 + depth * 0.44) +
      ";--wind:" +
      (-12 + 24 * rand()) +
      "px;--rise:-" +
      (14 + depth * 48) +
      "px";
    dust.append(point);
  }
  // Reuse the browser's chosen picture source, including on a resize or DPR change.
  // Cloning the img alone would also download the WebP fallback on AVIF browsers.
  const layer = new Image();
  layer.alt = "";
  layer.draggable = false;
  layer.decoding = "async";
  function syncLayer() {
    if (!ocean.naturalWidth || layer.src === ocean.currentSrc) return;
    layer.src = ocean.currentSrc;
    if (!layer.isConnected) art.append(layer);
  }
  ocean.addEventListener("load", syncLayer);
  syncLayer();
  function stage(t: number) {
    // Reduced motion keeps the sequence, without the moving light or displacement.
    if (fadeOnly) {
      first.style.opacity = String(smooth(ramp(t, 0, 340)));
      glow.style.opacity = String(smooth(ramp(t, 140, 440)));
      last.style.opacity = String(smooth(ramp(t, 230, 620)));
      button.style.opacity = String(smooth(ramp(t, 450, 820)));
      return;
    }
    const p = ease(ramp(t, 40, 540)),
      a = smooth(ramp(t, 75, 445));
    set(first, {
      opacity: a,
      filter: "blur(" + (1 - p) * 3.6 + "px)",
      transform: "translate3d(0," + (1 - p) * 0.24 + "em,0)",
    });
    const u = ramp(t, 210, 995),
      sweep = u + 0.055 * Math.sin(2 * Math.PI * u);
    const x = 13 + 670 * sweep;
    const y =
      x < 177
        ? 51 + 26 * smooth(clamp((x - 25) / 152))
        : 77 - 13 * Math.sin((Math.PI * (x - 177)) / 506) - (8 * (x - 177)) / 506;
    traveller.setAttribute("transform", "translate(" + x + " " + y + ")");
    traveller.setAttribute("opacity", String(smooth(ramp(t, 215, 370)) * (1 - smooth(ramp(t, 815, 982)))));
    const fade = smooth(ramp(t, 230, 425));
    glow.style.opacity = String(fade);
    wakeSize.setAttribute("width", String(Math.min(235, x + 8)));
    const front = (100 * (x - 143)) / 460;
    const mask = "linear-gradient(to right,#000 " + (front - 16) + "%, transparent " + (front + 6) + "%)";
    const drift = 1 - ease(ramp(t, 310, 910));
    set(last, {
      opacity: smooth(ramp(t, 310, 475)),
      maskImage: mask,
      webkitMaskImage: mask,
      filter: "blur(" + 1.55 * drift + "px)",
      transform: "translateY(" + drift * 0.095 + "em)",
    });
    const c = ease(ramp(t, 785, 1200));
    set(button, {
      opacity: smooth(ramp(t, 790, 1160)),
      transform: "translate3d(0," + (1 - c) * 10 + "px,0)",
    });
  }
  function stop() {
    clearTimeout(delay);
    delay = 0;
    cancelAnimationFrame(task);
    task = 0;
    previous = elapsed = 0;
  }
  function clearFrame() {
    for (const item of [first, last, glow, button]) item.removeAttribute("style");
    traveller.setAttribute("opacity", "0");
    wakeSize.setAttribute("width", "235");
  }
  function finish() {
    stop();
    pending = false;
    hero.classList.add("arrived");
    clearFrame();
    signalArrival();
  }
  function defer() {
    stop();
    pending = true;
    hero.classList.remove("arrived");
    clearFrame();
  }
  function frame(now: number) {
    if (document.hidden) {
      defer();
      return;
    }
    if (!inView) {
      finish();
      return;
    }
    // Advance by visible frames. A long paint must not skip the button's fade.
    if (previous) elapsed += Math.min(64, Math.max(0, now - previous));
    previous = now;
    if (elapsed >= (fadeOnly ? 820 : 1200)) {
      finish();
      return;
    }
    stage(elapsed);
    task = requestAnimationFrame(frame);
  }
  function play(fullReplay = false) {
    armed = false;
    if (!inView) {
      finish();
      return;
    }
    if (document.hidden) {
      defer();
      return;
    }
    stop();
    pending = false;
    fadeOnly = still() && !fullReplay;
    hero.classList.remove("arrived", "css-intro");
    stage(0);
    task = requestAnimationFrame(frame);
  }
  function tryStart() {
    if (!pending || !ready || delay || document.hidden || !inView) return;
    if (!mid() || (location.hash && location.hash !== "#home")) {
      finish();
      return;
    }
    // Leave the foreground tab a moment to paint its first visible frame.
    delay = window.setTimeout(() => {
      delay = 0;
      if (!pending || document.hidden || !inView) return;
      if (!mid()) {
        finish();
        return;
      }
      play();
    }, 180);
  }
  function visibility() {
    hero.classList.toggle("offstage", document.hidden || !inView || still());
    if (document.hidden) {
      if (task || delay) defer();
      return;
    }
    if (!inView) {
      if (!mid() || task) finish();
      return;
    }
    tryStart();
  }
  new MutationObserver(visibility).observe(root, { attributes: true, attributeFilter: ["data-motion"] });
  reduce.addEventListener("change", () => {
    if (reduce.matches && task) finish();
    visibility();
  });
  document.addEventListener("visibilitychange", visibility);
  if ("IntersectionObserver" in window)
    new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      visibility();
    }).observe(hero);
  button.addEventListener("focusin", () => {
    hero.classList.remove("css-intro");
    if (task || pending) finish();
  });
  function arrivedAtTop() {
    if (!armed) return;
    if (performance.now() - queuedAt > 2500) {
      armed = false;
      return;
    }
    if (mid()) {
      inView = true;
      visibility();
      play(true);
    }
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (task || pending || armed)) {
      armed = false;
      finish();
    }
  });
  logo.addEventListener("click", (event) => {
    if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    pending = false;
    if (location.hash) {
      try {
        history.replaceState(null, "", location.href.split("#")[0]);
      } catch {}
    }
    armed = true;
    queuedAt = performance.now();
    if (mid()) arrivedAtTop();
    else {
      window.scrollTo({ top: 0, behavior: still() ? "instant" : "smooth" });
      requestAnimationFrame(arrivedAtTop);
    }
  });
  window.addEventListener("scroll", arrivedAtTop, { passive: true });
  for (const e of ["wheel", "touchstart", "keydown"])
    window.addEventListener(
      e,
      () => {
        armed = false;
      },
      { passive: true },
    );
  // Let an in-progress CSS reveal finish without hiding the copy again.
  let fallback: Promise<void> | undefined;
  if (
    !document.hidden &&
    matchMedia("(scripting: enabled)").matches &&
    Number(getComputedStyle(first).opacity) > 0
  ) {
    hero.classList.add("css-intro");
    fallback = Promise.allSettled(button.getAnimations().map((animation) => animation.finished)).then(() => {
      hero.classList.remove("css-intro");
    });
    finish();
  }
  root.classList.add("flow-ready");
  visibility();
  const background = Promise.race([
    ocean.decode?.().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 450)),
  ]);
  background.then(() => {
    ready = true;
    tryStart();
  });
  return Promise.all([background, arrived, fallback]);
}
