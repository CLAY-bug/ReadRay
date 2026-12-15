import type { Area } from "./reading";

export const strokePixels = 3;
export type Point = { x: number; y: number };
export type CaptureTarget = { bounds: Area; panels: Area[]; scanned?: boolean };
export type CaptureLayout = {
  desktop: Area;
  monitors: Area[];
  cursor: [number, number];
  targets: CaptureTarget[];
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

// 先选最上层窗口，再在它的原生面板和 UIA 元素中找最小的可见区域。
export function targetAt(layout: CaptureLayout, p: Point) {
  return layout.targets.find(t => contains(t.bounds, p));
}

export function addElements(target: CaptureTarget, elements: Area[]) {
  target.panels.push(...elements);
  target.panels.sort((a,b) => a.width * a.height - b.width * b.height);
}

export function hoverArea(layout: CaptureLayout, p: Point, target = targetAt(layout, p)): Area | undefined {
  const screen = layout.monitors.find(m => contains(m, p));
  if (!target || !screen) return;
  const bounds = target.bounds;
  const panel = target.panels.find(a => contains(a, p)) ?? bounds;
  const x = Math.max(screen.x, bounds.x, panel.x);
  const y = Math.max(screen.y, bounds.y, panel.y);
  const width = Math.min(screen.x + screen.width, bounds.x + bounds.width, panel.x + panel.width) - x;
  const height = Math.min(screen.y + screen.height, bounds.y + bounds.height, panel.y + panel.height) - y;
  if (width >= 2 && height >= 2) return {x, y, width, height};
}

// 框线优先画在选区外。贴边时把线收进当前屏幕，跨屏拖动则以整个桌面为界。
export function frameArea(area: Area, monitor: Area, desktop: Area): Area {
  const right = area.x + area.width, bottom = area.y + area.height;
  const bounds = area.x >= monitor.x && area.y >= monitor.y &&
    right <= monitor.x + monitor.width && bottom <= monitor.y + monitor.height ? monitor : desktop;
  const x = Math.max(bounds.x, area.x - strokePixels);
  const y = Math.max(bounds.y, area.y - strokePixels);
  return {
    x, y,
    width: Math.min(bounds.x + bounds.width, right + strokePixels) - x,
    height: Math.min(bounds.y + bounds.height, bottom + strokePixels) - y,
  };
}

export function capturePoints(desktop: Area, area: Area) {
  const x = area.x - desktop.x, y = area.y - desktop.y;
  return [x / desktop.width, y / desktop.height, (x + area.width) / desktop.width, (y + area.height) / desktop.height];
}
