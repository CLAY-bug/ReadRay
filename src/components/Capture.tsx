import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { languages, type TargetLanguage } from "../language";
import { directCaptureEnabled, sizeError, type Area, type CaptureIntent } from "../reading";
import {
  adjustArea, capturePoints, contains, frameArea, handles, hasLargerFrame, sameArea, screenPoint, selectionMonitor,
  strokePixels, targetAt, tipPosition, toolbarPosition, type CaptureLayout, type Point,
} from "../captureArea";
import { CaptureScanner, type CaptureElements } from "../captureScan";
import { CaptureSelection } from "../captureSelection";
import Icon from "./Icon";
import { LauncherShell } from "./Launcher";

type Props = {
  id: number; language: TargetLanguage;
  finish: (desktop: Area, points: number[], intent: CaptureIntent) => void;
  cancel: () => void; fail: (message: string) => void;
};

const translate = ({x, y}: Point) => "translate(" + x + "px," + y + "px)";

export default function Capture({ id, language, finish, cancel, fail }: Props) {
  const screen = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const [barWidth, setBarWidth] = useState(140);
  const confirm = useRef<HTMLButtonElement>(null);
  const pendingFrame = useRef(0);
  const lastHover = useRef<Area | undefined>(undefined);
  const viewport = useRef({width:innerWidth, height:innerHeight});
  const session = useRef<CaptureSelection | null>(null);
  const scanner = useRef<CaptureScanner | null>(null);
  const done = useRef(false);
  const enabled = useRef(directCaptureEnabled());
  const direct = useRef(enabled.current);

  function submit(area: Area, intent: CaptureIntent) {
    const state = session.current;
    if (!state || done.current || state.held || sizeError(area.width, area.height)) return;
    done.current = true;
    scanner.current?.close();
    if (screen.current) screen.current.style.visibility = "hidden";
    const {desktop} = state.layout;
    finish(desktop, capturePoints(desktop, area), intent);
  }

  function accept() {
    const area = session.current?.selected;
    if (area) submit(area, "confirmed");
  }

  function schedule() {
    if (!pendingFrame.current) pendingFrame.current = requestAnimationFrame(() => {
      pendingFrame.current = 0;
      draw(undefined, true);
    });
  }

  function follow(state: CaptureSelection) {
    const {layout, point, held, selected, choice} = state;
    const target = !held && !selected && !choice ? targetAt(layout, point) : undefined;
    if (target) scanner.current?.follow(target, point);
    else scanner.current?.pause();
    return target;
  }

  function draw(message?: string, moved = false) {
    const state = session.current, el = screen.current, box = region.current, tip = label.current;
    const masks = shade.current?.children, bar = actions.current;
    if (!state || !el || !box || !tip || !masks || !bar || done.current) return;
    state.resolveTap();
    const {layout, point, held, selected, choice} = state;
    const {desktop} = layout;
    const {width, height} = viewport.current;
    const sx = width / desktop.width, sy = height / desktop.height;
    const editing = !!selected && !held;
    const handle = state.adjustment(1 / sx);
    const cursor = handle ? handle === "move" ? "move" : handle + "-resize" : "crosshair";
    if (el.style.cursor !== cursor) el.style.cursor = cursor;
    if (moved && editing && el.dataset.mode === "selected") return;

    const target = follow(state);
    const area = state.area();
    const last = lastHover.current;
    if (moved && !held && area && last && sameArea(area, last)) return;
    lastHover.current = target && !message ? area : undefined;
    const monitor = editing ? selectionMonitor(layout, selected) :
      layout.monitors.find(m => contains(m, held?.start ?? point)) ?? desktop;
    const toView = (a: Area): Area => ({x:(a.x - desktop.x) * sx, y:(a.y - desktop.y) * sy,
      width:a.width * sx, height:a.height * sy});
    const bounds = toView(monitor);
    const rect = area ? toView(area) : {...bounds, width:0, height:0};
    const {x:left, y:top, width:w, height:h} = rect;
    const mode = editing ? "selected" : held?.adjustment ? "adjust" : held?.manual ? "manual" : area ? "auto" : "idle";
    if (el.dataset.mode !== mode) el.dataset.mode = mode;
    if (area) {
      // 四块遮罩只改变合成位置和比例，不随拖动反复重新布局全屏图层。
      const mask = (index: number, x: number, y: number, scale = 1) => {
        (masks[index] as HTMLElement).style.transform = translate({x,y}) + " scaleY(" + scale + ")";
      };
      mask(0, 0, top - height);
      mask(1, 0, top + h);
      mask(2, left - width, top, h / height);
      mask(3, left + w, top, h / height);
      const frame = toView(frameArea(area, monitor, desktop));
      box.style.transform = translate(frame);
      box.style.width = frame.width + "px";
      box.style.height = frame.height + "px";
    }

    let toolbar: Area | undefined;
    const size = area ? area.width + " × " + area.height : "拖动框选";
    let hint = message || size;
    if (editing) {
      const error = sizeError(selected.width, selected.height);
      if (confirm.current) confirm.current.disabled = !!error;
      if (selected.width >= monitor.width && selected.height >= monitor.height) hint += " · Shift 拖动重选";
      hint += error ? " · 图片过大，请缩小选区" : " · 图片将发送给 DeepSeek";
      const dimensions = {width:bar.offsetWidth, height:bar.offsetHeight};
      setBarWidth(dimensions.width);
      toolbar = {...toolbarPosition(rect, bounds, dimensions), ...dimensions};
      bar.style.transform = translate(toolbar);
    } else if (!message && direct.current && !selected) {
      hint = !area ? "拖动翻译 · 空格预览" :
        size + (held?.manual ? " · 松开翻译" : " · 拖动翻译") + " · 空格预览";
    }
    if (choice) hint += " · " + choice.label;
    else if (!message && !direct.current && target && area && hasLargerFrame(area, target, monitor)) {
      hint += " · 滚轮切换";
    }
    if (tip.textContent !== hint) tip.textContent = hint;
    // 只在选区静止时测量按钮和提示，鼠标拖动路径不读取布局。
    const tipWidth = editing ? tip.offsetWidth : message || direct.current ? 280 : mode === "auto" ? 178 : 110;
    tip.style.transform = translate(tipPosition(rect, bounds, tipWidth, toolbar));
  }

  useLayoutEffect(() => {
    let alive = true;
    scanner.current = new CaptureScanner((bounds, point, progress) =>
      invoke<CaptureElements>("capture_elements", {id, bounds, point:[point.x, point.y],
        progress:progress ? new Channel(progress) : null}), schedule);
    void invoke<CaptureLayout>("begin_capture", {id}).then(data => {
      if (!alive) return;
      session.current = new CaptureSelection(data);
      resize();
    }).catch(e => { if (alive) fail(String(e)); });
    function onKey(e: KeyboardEvent) {
      const state = session.current;
      if (!state || done.current || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      if (state.selected) {
        if (state.held) return;
        if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          if (!e.repeat) accept();
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        const x = e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
        const y = e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0;
        if (!x && !y) return;
        e.preventDefault();
        state.selected = adjustArea(state.selected, "move", {x:0,y:0}, {x,y}, state.layout.desktop);
      } else {
        if (!enabled.current || e.code !== "Space" || e.repeat) return;
        e.preventDefault();
        direct.current = !direct.current;
      }
      draw();
    }
    function resize() {
      viewport.current = {width:innerWidth, height:innerHeight};
      if (region.current) region.current.style.borderWidth = strokePixels / devicePixelRatio + "px";
      draw();
    }
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      session.current = null;
      scanner.current?.close();
      cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = 0;
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKey);
    };
  }, [id]);

  useLayoutEffect(() => { if (session.current?.selected) draw(); }, [language]);

  function track(e: PointerEvent) {
    const state = session.current;
    if (!state || done.current || !e.isPrimary || (state.held && state.held.pointer !== e.pointerId)) return;
    const {width, height} = viewport.current;
    const {desktop} = state.layout;
    state.move(screenPoint(desktop, e.clientX, e.clientY, width, height), desktop.width / width);
    return state;
  }
  function release(e: PointerEvent) {
    const state = session.current;
    if (state?.held?.pointer !== e.pointerId || done.current) return;
    state.held = undefined;
    draw();
  }
  return <div className="screen" ref={screen} onPointerDown={e => {
    if (done.current) return;
    if (e.button === 2) { cancel(); return; }
    if (actions.current?.contains(e.target as Node) || session.current?.held || e.button !== 0) return;
    const state = track(e);
    if (!state) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // 跨窗后可能还没有绘制下一帧。先更新命中窗口，再保存按下时的选框。
    follow(state);
    state.press(e.pointerId, state.layout.desktop.width / viewport.current.width, e.shiftKey);
    draw();
  }} onPointerMove={e => {
    if (session.current?.held && !(e.buttons & 1)) return release(e);
    if (track(e)) schedule();
  }} onPointerCancel={release} onLostPointerCapture={release}
    onWheel={e => {
      const state = session.current;
      if (!state || done.current || state.held || state.selected || e.ctrlKey) return;
      scanner.current?.pause();
      state.cycle(e.deltaY);
      draw();
    }}
    onPointerUp={e => {
      if (e.button !== 0 || !session.current?.held) return;
      const state = track(e);
      if (!state) return;
      cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = 0;
      const {send, message} = state.release(direct.current && directCaptureEnabled());
      if (send) submit(send, "direct");
      else draw(message);
    }}>
    <div className="shade" ref={shade}><i/><i/><i/><i/></div>
    <div className="region" ref={region} aria-hidden="true">{handles.map(side => <i key={side} data-side={side}/>)}</div>
    <div className="screen-tip" ref={label}/>
    <div className="launcher capture-actions" role="group" aria-label="截图操作" ref={actions}>
      <LauncherShell captureWidth={barWidth} />
      <button className="tool" ref={confirm} onClick={accept} aria-keyshortcuts="Enter" aria-description="图片将发送给 DeepSeek">
        <Icon name="translate" size={15}/>
        {language === "auto" ? "翻译" : "译为" + languages[language]}
      </button>
      <span className="capture-divider" aria-hidden="true"/>
      <button className="tool capture-close" onClick={cancel} aria-label="关闭" aria-keyshortcuts="Escape"><Icon name="close" size={14}/></button>
    </div>
  </div>;
}
