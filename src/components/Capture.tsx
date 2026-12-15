import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { directCaptureEnabled, sizeError, type Area } from "../reading";
import {
  addElements, capturePoints, contains, dragArea, frameArea, hoverArea, screenPoint, strokePixels,
  targetAt, type CaptureLayout, type CaptureTarget, type Point,
} from "../captureArea";

type Grab = { pointer: number; start: Point; target?: Area; manual: boolean };

export default function Capture({ id, finish, cancel, fail }: {
  id: number; finish: (desktop: Area, points: number[], direct: boolean) => void; cancel: () => void; fail: (message: string) => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const pendingFrame = useRef(0);
  const scanning = useRef(false);
  const lastHover = useRef<Area | undefined>(undefined);
  const viewport = useRef({ width: innerWidth, height: innerHeight });
  const layout = useRef<CaptureLayout | null>(null);
  const cursor = useRef<Point>({x:0, y:0});
  const grab = useRef<Grab | null>(null);
  const done = useRef(false);
  const enabled = useRef(directCaptureEnabled());
  const direct = useRef(enabled.current);

  // 只取当前窗口的几何信息。跨窗口快速移动时不排队，完成后只检查最新的指针位置。
  function scan(data: CaptureLayout, target: CaptureTarget, p: Point) {
    if (target.scanned || scanning.current) return;
    target.scanned = scanning.current = true;
    void invoke<Area[]>("capture_elements", { id, bounds:target.bounds, point:[p.x, p.y] }).then(areas => {
      if (layout.current === data && !done.current) addElements(target, areas);
    }).catch(() => {
      // 不支持 UIA 的窗口仍可选中原生面板或自由拖选。
    }).finally(() => {
      scanning.current = false;
      if (layout.current === data && !grab.current && !done.current) schedule();
    });
  }

  function schedule() {
    if (!pendingFrame.current) pendingFrame.current = requestAnimationFrame(() => {
      pendingFrame.current = 0;
      draw(undefined, true);
    });
  }

  function draw(message?: string, moved = false) {
    const data = layout.current, el = screen.current, box = region.current, tip = label.current;
    const masks = shade.current?.children;
    if (!data || !el || !box || !tip || !masks || done.current) return;
    const { desktop } = data;
    const { width, height } = viewport.current;
    const sx = width / desktop.width, sy = height / desktop.height;
    const p = cursor.current, held = grab.current;
    const target = held ? undefined : targetAt(data, p);
    if (target) scan(data, target, p);
    // 轻微抖动在松手时仍算单击，但从第一个移动像素就开始画手动框。
    const dragging = held && (held.manual || p.x !== held.start.x || p.y !== held.start.y);
    const area = dragging ? dragArea(held.start, p) : held ? held.target : hoverArea(data, p, target);
    // 同一控件内部移动时保持现有图层，切换控件或手动拖动时再更新。
    const last = lastHover.current;
    if (moved && !held && area && last && last.x === area.x && last.y === area.y &&
        last.width === area.width && last.height === area.height) return;
    lastHover.current = !held && !message ? area : undefined;
    const monitor = data.monitors.find(m => contains(m, held?.start ?? p)) ?? desktop;
    const left = ((area?.x ?? monitor.x) - desktop.x) * sx;
    const top = ((area?.y ?? monitor.y) - desktop.y) * sy;
    const w = (area?.width ?? 0) * sx, h = (area?.height ?? 0) * sy;
    const mode = dragging ? "manual" : area ? "auto" : "idle";
    if (el.dataset.mode !== mode) el.dataset.mode = mode;
    if (area) {
      // 四块遮罩只改变合成位置和比例，不随拖动反复重新布局全屏图层。
      const mask = (index: number, x: number, y: number, scale = 1) => {
        (masks[index] as HTMLElement).style.transform = 'translate(' + x + 'px,' + y + 'px) scaleY(' + scale + ')';
      };
      mask(0, 0, top - height);
      mask(1, 0, top + h);
      mask(2, left - width, top, h / height);
      mask(3, left + w, top, h / height);
      const frame = frameArea(area, monitor, desktop);
      const x = (frame.x - desktop.x) * sx, y = (frame.y - desktop.y) * sy;
      box.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      box.style.width = frame.width * sx + "px";
      box.style.height = frame.height * sy + "px";
    }
    const size = area ? area.width + " × " + area.height : "拖动框选";
    const hint = !direct.current ? size : !area ? "拖动翻译 · 空格预览"
      : size + (dragging ? " · 松开翻译" : " · 拖动翻译") + " · 空格预览";
    if (tip.textContent !== (message || hint)) tip.textContent = message || hint;
    const mx = (monitor.x - desktop.x) * sx, my = (monitor.y - desktop.y) * sy;
    const below = top + h + 8;
    const ty = top - my >= 36 ? top - 32 : below + 28 < my + monitor.height * sy ? below : my + 10;
    const tx = Math.max(mx + 8, Math.min(left, mx + monitor.width * sx - (message || direct.current ? 268 : 110)));
    tip.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
  }

  useLayoutEffect(() => {
    let alive = true;
    void invoke<CaptureLayout>("begin_capture", { id }).then(data => {
      if (!alive) return;
      layout.current = data;
      cursor.current = {x: data.cursor[0], y: data.cursor[1]};
      resize();
    }).catch(e => { if (alive) fail(String(e)); });
    function onKey(e: KeyboardEvent) {
      if (!enabled.current || e.code !== "Space" || e.repeat || done.current) return;
      e.preventDefault();
      direct.current = !direct.current;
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
      layout.current = null;
      cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = 0;
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKey);
    };
  }, [id]);

  function track(e: PointerEvent) {
    const data = layout.current, held = grab.current;
    if (!data || done.current || !e.isPrimary || (held && held.pointer !== e.pointerId)) return;
    const { width, height } = viewport.current;
    const p = screenPoint(data.desktop, e.clientX, e.clientY, width, height);
    cursor.current = p;
    if (held && !held.manual) {
      const distance = Math.max(Math.abs(p.x - held.start.x), Math.abs(p.y - held.start.y));
      held.manual = distance >= 2 * data.desktop.width / width;
    }
    return p;
  }
  function release(e: PointerEvent) {
    if (grab.current?.pointer !== e.pointerId || done.current) return;
    grab.current = null;
    draw();
  }
  return <div className="screen" ref={screen} onPointerDown={e => {
    if (done.current) return;
    if (e.button === 2) { cancel(); return; }
    if (!layout.current || grab.current || e.button !== 0) return;
    const start = track(e);
    if (!start) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = {pointer:e.pointerId, start, target:hoverArea(layout.current, start), manual:false};
    draw();
  }} onPointerMove={e => {
    if (grab.current && !(e.buttons & 1)) return release(e);
    if (track(e)) schedule();
  }} onPointerCancel={release} onLostPointerCapture={release}
    onPointerUp={e => {
      const data = layout.current, held = grab.current;
      if (!data || !held || e.button !== 0) return;
      const end = track(e);
      if (!end) return;
      grab.current = null;
      const area = held.manual ? dragArea(held.start, end) : held.target;
      if (!area) return draw();
      cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = 0;
      const message = sizeError(area.width, area.height);
      if (message) return draw(message);
      done.current = true;
      e.currentTarget.style.visibility = "hidden";
      // 单击自动框始终先预览，快捷直译只适用于用户主动拖出的选区。
      finish(data.desktop, capturePoints(data.desktop, area), held.manual && direct.current);
    }}>
    <div className="shade" ref={shade}><i/><i/><i/><i/></div>
    <div className="region" ref={region}/>
    <div className="screen-tip" ref={label}/>
  </div>;
}
