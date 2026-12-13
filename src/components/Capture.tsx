import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { directCaptureEnabled, sizeError, type Area } from "../reading";

type Point = {x: number; y: number};

export default function Capture({ id, finish, cancel, fail }: {
  id: number; finish: (desktop: Area, points: number[], direct: boolean) => void; cancel: () => void; fail: (message: string) => void;
}) {
  const [desktop,setDesktop] = useState<Area>();
  const [start,setStart] = useState<Point>();
  const [end,setEnd] = useState<Point>();
  const [error,setError] = useState("");
  const [enabled] = useState(directCaptureEnabled);
  const [direct, setDirect] = useState(enabled);
  const done = useRef(false);
  useLayoutEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!enabled || e.code !== "Space" || e.repeat) return;
      e.preventDefault();
      setDirect(value => !value);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
  useLayoutEffect(() => {
    let alive = true;
    void invoke<Area>("begin_capture",{id}).then(d => { if (alive) setDesktop(d); })
      .catch(e => { if (alive) fail(String(e)); });
    return () => { alive = false; };
  }, [id]);
  function point(e: PointerEvent) {
    return { x: Math.max(0, Math.min(innerWidth, e.clientX)), y: Math.max(0, Math.min(innerHeight, e.clientY)) };
  }
  function dimensions(a: Point,b: Point) {
    return [Math.round(Math.abs(b.x-a.x) * desktop!.width / innerWidth),
      Math.round(Math.abs(b.y-a.y) * desktop!.height / innerHeight)] as const;
  }
  const hint = direct ? "松开即发给 DeepSeek 翻译 · 空格改为预览"
    : enabled ? "预览 / 取字 · 空格改为直接翻译" : "拖动框选 · Esc 取消";
  const tip = start && end ? dimensions(start,end).join(" × ") + (direct ? " · 松开翻译" : " · 松开预览") : error || hint;
  return <div className="screen" onPointerDown={e => {
    if (e.button === 2) { cancel(); return; }
    if (!desktop || done.current || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setStart(point(e)); setEnd(point(e)); setError("");
  }} onPointerMove={e => setEnd(point(e))} onPointerCancel={() => setStart(undefined)}
    onPointerUp={e => {
      if (!desktop || done.current || !start || e.button !== 0) return;
      const p = point(e);
      const message = sizeError(...dimensions(start,p));
      if (message) { setError(message); setStart(undefined); return; }
      done.current = true;
      finish(desktop,[start.x/innerWidth,start.y/innerHeight,p.x/innerWidth,p.y/innerHeight],direct);
    }}>
    {start && end && <div className="region" style={{left: Math.min(start.x,end.x),top: Math.min(start.y,end.y),
      width: Math.abs(start.x-end.x),height: Math.abs(start.y-end.y)}}/>}
    <div className="screen-tip" style={end ? {left: Math.max(8,Math.min(end.x+16,innerWidth-330)),
      top: Math.max(8,Math.min(end.y+22,innerHeight-58))} : {left:"45%",top:"42%"}}>
      <i className="fold"/>{tip}
    </div>
  </div>;
}
