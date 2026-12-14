import { useRef, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";

type Grab = { pointer: number; x: number; y: number; started: boolean; moved: boolean; pending?: Promise<void> };

export function dragStarted(x: number, y: number) {
  return Math.hypot(x, y) >= 4;
}

export default function DragHandle({ id, onMoved }: { id: number; onMoved: () => void }) {
  const grab = useRef<Grab | null>(null);
  const handle = useRef<HTMLDivElement>(null);

  function track(e: PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--track", Math.max(18, Math.min(bounds.width - 18, e.clientX - bounds.left)) + "px");
  }

  function release(pointer: number) {
    const held = grab.current;
    if (!held || held.pointer !== pointer) return;
    grab.current = null;
    const el = handle.current;
    if (el) {
      delete el.dataset.held;
      if (el.hasPointerCapture(pointer)) el.releasePointerCapture(pointer);
    }
    // 最后一条移动命令完成后再按当前屏幕的工作区限高。
    void held.pending?.then(() => {
      if (held.moved && handle.current && !grab.current) onMoved();
    });
  }

  // WebView 与宿主切换焦点会产生 blur。只用指针事件结束抓取，切到外部由宿主判断。
  return <div className="drag-handle" ref={handle} aria-hidden="true"
    onPointerEnter={e => { if (!grab.current) track(e); }}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0 || grab.current) return;
      e.preventDefault();
      track(e);
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.held = "";
      grab.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, started: false, moved: false };
    }}
    onPointerMove={e => {
      const held = grab.current;
      if (!held) return track(e);
      if (held.pointer !== e.pointerId) return;
      if (!(e.buttons & 1)) return release(e.pointerId);
      if (!held.started && !dragStarted(e.clientX - held.x, e.clientY - held.y)) return;
      held.started = true;
      held.pending = invoke("move_overlay", { id, grabX: held.x, grabY: held.y })
        .then(() => { held.moved = true; })
        .catch(() => { if (grab.current === held) release(held.pointer); });
    }}
    onPointerUp={e => release(e.pointerId)}
    onPointerCancel={e => release(e.pointerId)}
    onLostPointerCapture={e => release(e.pointerId)}>
    <span><i/><i/><i/></span>
  </div>;
}
