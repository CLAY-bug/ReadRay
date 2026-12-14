import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { directCaptureEnabled, sizeError, type Area } from "../reading";
import { capturePoints, contains, dragArea, hoverArea, screenPoint, type CaptureLayout, type Point } from "../captureArea";

type Grab = { pointer: number; start: Point; target?: Area; manual: boolean };

export default function Capture({ id, finish, cancel, fail }: {
  id: number; finish: (desktop: Area, points: number[], direct: boolean) => void; cancel: () => void; fail: (message: string) => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const layout = useRef<CaptureLayout | null>(null);
  const cursor = useRef<Point>({x:0, y:0});
  const grab = useRef<Grab | null>(null);
  const done = useRef(false);
  const enabled = useRef(directCaptureEnabled());
  const direct = useRef(enabled.current);

  // 不让每个指针采样触发 React 渲染，也不对框线做缓动。只更新蒙层边界和尺寸标签。
  function draw(message?: string) {
    const data = layout.current, el = screen.current;
    if (!data || !el || !label.current || done.current) return;
    const { desktop } = data;
    const sx = innerWidth / desktop.width, sy = innerHeight / desktop.height;
    const p = cursor.current, held = grab.current;
    const manual = held?.manual;
    const area = held ? held.manual ? dragArea(held.start, p) : held.target : hoverArea(data, p);
    const monitor = data.monitors.find(m => contains(m, held?.start ?? p)) ?? desktop;
    const left = ((area?.x ?? monitor.x) - desktop.x) * sx;
    const top = ((area?.y ?? monitor.y) - desktop.y) * sy;
    el.dataset.mode = manual ? "manual" : area ? "auto" : "idle";
    if (area) {
      el.style.setProperty("--x", left + "px");
      el.style.setProperty("--y", top + "px");
      el.style.setProperty("--w", area.width * sx + "px");
      el.style.setProperty("--h", area.height * sy + "px");
    }
    const hint = area && manual
      ? area.width + " × " + area.height + (direct.current ? " · 松开翻译" : " · 松开预览")
      : (area ? "单击预览 · " : "") + (direct.current ? "拖动翻译" : "拖动框选") +
        (enabled.current ? " · 空格切换" : " · Esc 取消");
    if (label.current.textContent !== (message || hint)) label.current.textContent = message || hint;
    // 尺寸标签靠在框外，正向拖选时不追逐鼠标。
    const mx = (monitor.x - desktop.x) * sx, my = (monitor.y - desktop.y) * sy;
    const below = top + (area?.height ?? 0) * sy + 8;
    const ty = top - my >= 42 ? top - 38 : below + 36 < my + monitor.height * sy ? below : my + 10;
    el.style.setProperty("--tip-x", Math.max(mx + 8, Math.min(left, mx + monitor.width * sx - 304)) + "px");
    el.style.setProperty("--tip-y", Math.max(my + 4, Math.min(ty, my + monitor.height * sy - 36)) + "px");
  }

  useLayoutEffect(() => {
    let alive = true;
    void invoke<CaptureLayout>("begin_capture", { id }).then(data => {
      if (!alive) return;
      layout.current = data;
      cursor.current = {x: data.cursor[0], y: data.cursor[1]};
      draw();
    }).catch(e => { if (alive) fail(String(e)); });
    function onKey(e: KeyboardEvent) {
      if (!enabled.current || e.code !== "Space" || e.repeat || done.current) return;
      e.preventDefault();
      direct.current = !direct.current;
      draw();
    }
    const resize = () => draw();
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKey);
    };
  }, [id]);

  function track(e: PointerEvent) {
    const data = layout.current, held = grab.current;
    if (!data || done.current || !e.isPrimary || (held && held.pointer !== e.pointerId)) return;
    const p = screenPoint(data.desktop, e.clientX, e.clientY, innerWidth, innerHeight);
    cursor.current = p;
    if (held && !held.manual) {
      const distance = Math.max(Math.abs(p.x - held.start.x), Math.abs(p.y - held.start.y));
      held.manual = distance >= 3 * data.desktop.width / innerWidth;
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
    if (track(e)) draw();
  }} onPointerCancel={release} onLostPointerCapture={release}
    onPointerUp={e => {
      const data = layout.current, held = grab.current;
      if (!data || !held || e.button !== 0) return;
      const end = track(e);
      if (!end) return;
      grab.current = null;
      const area = held.manual ? dragArea(held.start, end) : held.target;
      if (!area) return draw();
      const message = sizeError(area.width, area.height);
      if (message) return draw(message);
      done.current = true;
      e.currentTarget.style.visibility = "hidden";
      // 单击自动框始终先预览，快捷直译只适用于用户主动拖出的选区。
      finish(data.desktop, capturePoints(data.desktop, area), held.manual && direct.current);
    }}>
    <div className="shade"><i/><i/><i/><i/></div>
    <div className="region" />
    <div className="screen-tip"><span ref={label}/></div>
  </div>;
}
