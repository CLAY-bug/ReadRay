import type { Area } from "./reading";

export type Point = { x: number; y: number };
export type CaptureLayout = {
  desktop: Area;
  monitors: Area[];
  cursor: [number, number];
  targets: { bounds: Area; panels: Area[] }[];
};

// 框线、尺寸提示和提交给 Rust 的两端都使用同一对物理像素坐标。
export function screenPoint(desktop: Area, x: number, y: number, width: number, height: number): Point {
  return {
    x: desktop.x + Math.round(Math.max(0, Math.min(1, x / width)) * desktop.width),
    y: desktop.y + Math.round(Math.max(0, Math.min(1, y / height)) * desktop.height),
  };
}

export function dragArea(a: Point, b: Point): Area {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function contains(a: Area, p: Point) {
  return p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height;
}

export function hoverArea(layout: CaptureLayout, p: Point): Area | undefined {
  const target = layout.targets.find(t => contains(t.bounds, p));
  const screen = layout.monitors.find(m => contains(m, p));
  if (!target || !screen) return;
  const panel = target.panels.find(a => contains(a, p)) ?? target.bounds;
  const clip = [screen, target.bounds, panel];
  const x = Math.max(...clip.map(a => a.x));
  const y = Math.max(...clip.map(a => a.y));
  const width = Math.min(...clip.map(a => a.x + a.width)) - x;
  const height = Math.min(...clip.map(a => a.y + a.height)) - y;
  if (width >= 2 && height >= 2) return {x, y, width, height};
}

export function capturePoints(desktop: Area, area: Area) {
  const x = area.x - desktop.x, y = area.y - desktop.y;
  return [x / desktop.width, y / desktop.height, (x + area.width) / desktop.width, (y + area.height) / desktop.height];
}
