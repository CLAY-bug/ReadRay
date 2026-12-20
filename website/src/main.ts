import { setupIntro } from "./hero";
import { examples } from "./examples";
import "../../src/App.css";
import "../../src/components/settings.css";
import "../../src/components/imageTranslation.css";
import "./demo/embed.css";

const select = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const pressed = (el: HTMLElement, value: boolean) => el.setAttribute("aria-pressed", String(value));

let toastTimer: number;
function toast(message: string) {
  const el = select("#toast");
  el.textContent = message;
  el.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("visible"), 2000);
}

function near(element: Element, run: () => void, margin = 400) {
  if (!("IntersectionObserver" in window)) {
    run();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        run();
      }
    },
    { rootMargin: margin + "px 0px" },
  );
  observer.observe(element);
}

const langs = document.querySelectorAll<HTMLButtonElement>(".switch button[aria-pressed]");
let lang = 0,
  example = 0;
function showExample() {
  langs.forEach((b, i) => pressed(b, i === lang));
  const original = select("#sample"),
    answer = select("#answer");
  const row = examples[example];
  original.lang = lang === 1 ? "zh" : "en";
  original.textContent = row[lang === 1 ? 0 : 1];
  answer.lang = ["zh", "en", "ja", "ko"][lang];
  answer.textContent = row[lang];
}
langs.forEach(
  (button, i) =>
    (button.onclick = () => {
      lang = i;
      showExample();
    }),
);
select("#next").onclick = () => {
  example = (example + 1) % examples.length;
  showExample();
};
select('[data-copy="answer"]').onclick = async () => {
  try {
    await navigator.clipboard.writeText(select("#answer").textContent || "");
    toast("已复制");
  } catch {
    toast("请选中文字手动复制");
  }
};
showExample();

for (const selector of [".atlas", ".rain"]) {
  const section = select(selector);
  near(section, () => section.classList.add("ready"));
}

const rays = document.querySelectorAll<HTMLButtonElement>(".ray");
const say = select(".say");
const client = select("#client");
const intro = setupIntro();
// Keep the lower cards out of the intro's first frames, unless we navigate to them.
const cardsReady =
  scrollY > 0 || (location.hash && location.hash !== "#home")
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const onScroll = () => resolve();
        window.addEventListener("scroll", onScroll, { once: true, passive: true });
        intro.then(() => {
          window.removeEventListener("scroll", onScroll);
          resolve();
        });
      });
let demo: Promise<typeof import("./demo")> | undefined;
const pending = new AbortController();
function loadDemo() {
  if (!demo)
    demo = import("./demo")
      .then(async (module) => {
        pending.abort();
        client.hidden = false;
        await module.mount(toast, cardsReady);
        return module;
      })
      .catch((error) => {
        demo = undefined;
        console.error("ReadRay preview unavailable", error);
        client.hidden = true;
        throw error;
      });
  return demo;
}
const prepare = () => {
  void loadDemo().catch(() => {});
};
// Replay early actions on the same DOM nodes once React has attached the handlers.
client.addEventListener(
  "click",
  (event) => {
    const control = (event.target as Element).closest<HTMLElement>("button, input");
    if (!control) return;
    event.preventDefault();
    void loadDemo().then(() => control.click(), () => {});
  },
  { signal: pending.signal },
);
client.addEventListener(
  "change",
  (event) => {
    const field = event.target;
    if (!(field instanceof HTMLSelectElement)) return;
    const value = field.value;
    void loadDemo()
      .then(() => {
        field.value = value;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      })
      .catch(() => {});
  },
  { signal: pending.signal },
);
rays.forEach(
  (button, index) =>
    (button.onclick = () => {
      rays.forEach((b, i) => pressed(b, i === index));
      void loadDemo()
        .then((m) => m.setSense(index))
        .catch(() => toast("请重新加载示例"));
    }),
);
say.onclick = () =>
  void loadDemo()
    .then((m) => m.readRay(say))
    .catch(() => toast("请重新加载示例"));
document.querySelectorAll('a[href="#trial"]').forEach((a) => a.addEventListener("click", prepare));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) pressed(say, false);
});

// The settings are already in the HTML. Activate visible controls alongside the intro.
if (client.getBoundingClientRect().top <= innerHeight + 120) prepare();
else near(client, prepare, 120);
near(select(".atlas"), prepare);
near(select("#theme"), prepare);
