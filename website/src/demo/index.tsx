import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { hydrateRoot } from "react-dom/client";
import { themes, type Theme } from "../../../src/theme";
import { playSpeech, silence } from "./speech";
import { Trial } from "./Trial";
import { DemoCard } from "./DemoCard";
import { appIcons } from "./icons";

const views = import.meta.glob<string>("../../../src/assets/preview/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const thumbs = import.meta.glob<string>("../images/thumbs/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const view = (id: Theme) => (id === "linear" ? "lakeside" : id);
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;

export function readRay(button: HTMLElement) {
  if (button.getAttribute("aria-pressed") === "true") {
    silence();
    return;
  }
  playSpeech("ray", (s) => button.setAttribute("aria-pressed", String(s === "playing" || s === "loading")));
}
export function setSense(index: number) {
  window.dispatchEvent(new CustomEvent("readray:sense", { detail: index }));
}

type PreviewProps = {
  toast: (s: string) => void;
  onReady?: () => void;
  cardsReady?: Promise<void>;
};

export function Preview({ toast, onReady, cardsReady }: PreviewProps) {
  const [theme, setTheme] = useState<Theme>("readray");
  const [icon, setIcon] = useState<(typeof appIcons)[number]>(appIcons[0]);
  const [motion, setMotion] = useState<boolean | null>(null);
  const [sense, set] = useState(1);
  const [cards, showCards] = useState(false);
  const [landscape, show] = useState(false);
  useLayoutEffect(() => {
    setMotion(matchMedia("(prefers-reduced-motion: reduce)").matches);
    set(find(".ray").getAttribute("aria-pressed") === "true" ? 0 : 1);
    onReady?.();
    const sync = (e: Event) => set((e as CustomEvent<number>).detail);
    window.addEventListener("readray:sense", sync);
    return () => window.removeEventListener("readray:sense", sync);
  }, [onReady]);
  useEffect(() => {
    if (motion !== null) document.documentElement.dataset.motion = motion ? "reduce" : "auto";
  }, [motion]);
  useEffect(() => {
    void cardsReady?.then(() => showCards(true));
  }, [cardsReady]);
  useEffect(() => {
    if (!("IntersectionObserver" in window)) {
      show(true);
      return;
    }
    const o = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          show(true);
          o.disconnect();
        }
      },
      { rootMargin: "450px" },
    );
    o.observe(find("#theme"));
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (landscape)
      find(".themes .scene").style.backgroundImage =
        'url("' + views["../../../src/assets/preview/" + view(theme) + ".webp"] + '")';
  }, [landscape, theme]);
  const wrap = (child: React.ReactNode, settings = false) => (
    <div
      className={settings ? "rr settings" : "rr site-card"}
      data-motion={motion === null ? undefined : motion ? "reduce" : "auto"}
      data-theme={theme}
      style={
        icon.id === "paper" ? undefined : ({ "--app-icon": 'url("' + icon.src + '")' } as React.CSSProperties)
      }
      onPointerOver={(e) => {
        const el = (e.target as Element).closest<HTMLElement>("[data-hint]");
        if (el?.dataset.hint) el.title = el.dataset.hint;
      }}
    >
      {child}
    </div>
  );
  const trial = wrap(<Trial {...{ theme, setTheme, icon, setIcon, setMotion }} motion={motion ?? false} />, true);
  if (!cards) return trial;
  return (
    <>
      {trial}
      {(["word", "capture", "theme"] as const).map((type) =>
        createPortal(
          wrap(<DemoCard type={type} chosen={sense} toast={toast} />),
          find("#" + type + "-card"),
          type,
        ),
      )}
      {createPortal(
        themes.map(({ name, id }) => (
          <button key={id} aria-pressed={theme === id} onClick={() => setTheme(id)}>
            <span
              style={
                landscape
                  ? { backgroundImage: 'url("' + thumbs["../images/thumbs/" + view(id) + ".webp"] + '")' }
                  : undefined
              }
            />
            {name}
          </button>
        )),
        find(".palette"),
      )}
    </>
  );
}
export function mount(toast: PreviewProps["toast"], cardsReady: Promise<void>) {
  return new Promise<void>((resolve, reject) => {
    hydrateRoot(find("#client"), <Preview toast={toast} onReady={resolve} cardsReady={cardsReady} />, {
      onUncaughtError: reject,
    });
  });
}
