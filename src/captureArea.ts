import type { Area } from "./reading";

export const strokePixels = 3;
export type Point = { x: number; y: number };
export type CaptureTarget = { bounds: Area; panels: Area[]; resolving?: boolean };
export type CaptureLayout = {
  desktop: Area;
  monitors: Area[];
  cursor: [number, number];
  targets: CaptureTarget[];
};

// 框线、尺寸提示和提交给 Rust 的两端都使用同一对物理像素坐标。
export function screenPoint(desktop: Area, x: number, y: number, width: number, height: number): Point {
  // 先乘再除，避免 150% 缩放时 41 / 800 * 1200 变成 61.499999… 后向下舍入。
  return {
    x: desktop.x + Math.round(clamp(x, 0, width) * desktop.width / Math.max(1, width)),
    y: desktop.y + Math.round(clamp(y, 0, height) * desktop.height / Math.max(1, height)),
  };
}

export function dragArea(a: Point, b: Point): Area {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function contains(a: Area, p: Point) {
  return p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height;
}

export function sameArea(a: Area, b: Area) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function isLargePanel(area: Area, bounds: Area) {
  return area.width >= bounds.width / 2 && area.height >= bounds.height / 2;
}

export function areaKey(a: Area) {
  return [a.x, a.y, a.width, a.height].join(",");
}

function intersect(a: Area, b: Area): Area {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  };
}

export function hasLargerFrame(area: Area, target: CaptureTarget, monitor: Area) {
  return !sameArea(area, intersect(target.bounds, monitor));
}

const bySize = (a: Area, b: Area) => a.width * a.height - b.width * b.height;

// 先选最上层窗口，再在它的原生面板和 UIA 元素中找最小的可见区域。
export function targetAt(layout: CaptureLayout, p: Point) {
  return layout.targets.find(t => contains(t.bounds, p));
}

export function addElements(target: CaptureTarget, elements: Area[]) {
  if (!elements.length) return;
  const seen = new Set(target.panels.map(areaKey));
  const count = target.panels.length;
  for (const area of elements) {
    const key = areaKey(area);
    if (seen.has(key)) continue;
    seen.add(key);
    target.panels.push(area);
  }
  if (count !== target.panels.length) target.panels.sort(bySize);
}

export function hoverArea(layout: CaptureLayout, p: Point, target = targetAt(layout, p)): Area | undefined {
  const screen = layout.monitors.find(m => contains(m, p));
  if (!target || !screen) return;
  const bounds = intersect(target.bounds, screen);
  let area = bounds;
  for (const panel of target.panels) {
    if (!contains(panel, p)) continue;
    const visible = intersect(bounds, panel);
    if (visible.width >= 2 && visible.height >= 2) {
      area = visible;
      break;
    }
  }
  // 首次定位还在进行时，不把整页当作已识别的控件。小框、滚轮和手动拖选无需等待。
  if (target.resolving && isLargePanel(area, bounds)) return;
  if (area.width >= 2 && area.height >= 2) return area;
}

// 平时只查一个命中项。滚轮切换时才收集同一点下的控件、面板和窗口。
export function hoverChoices(layout: CaptureLayout, p: Point): Area[] {
  const target = targetAt(layout, p);
  const screen = layout.monitors.find(m => contains(m, p));
  if (!target || !screen) return [];
  const bounds = intersect(target.bounds, screen);
  const choices = new Map<string, Area>();
  for (const panel of target.panels) {
    if (!contains(panel, p)) continue;
    const area = intersect(bounds, panel);
    if (area.width >= 2 && area.height >= 2) choices.set(areaKey(area), area);
  }
  if (bounds.width >= 2 && bounds.height >= 2) choices.set(areaKey(bounds), bounds);
  return Array.from(choices.values());
}

export const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type Adjustment = typeof handles[number] | "move";

// 用实际选区而非框线计算命中。热区比可见控制点稍大，小选区仍留出中间可移动的部分。
export function adjustmentAt(area: Area, p: Point, radius: number): Adjustment | undefined {
  const x = p.x - area.x, y = p.y - area.y;
  if (x < -radius || x > area.width + radius || y < -radius || y > area.height + radius) return;
  const dx = Math.min(radius, area.width / 3), dy = Math.min(radius, area.height / 3);
  const horizontal = x <= dx ? "w" : x >= area.width - dx ? "e" : "";
  const vertical = y <= dy ? "n" : y >= area.height - dy ? "s" : "";
  return (vertical + horizontal || "move") as Adjustment;
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(value, high));
}

// 全程相对按下时的框计算，避免小数 DPI 下逐帧取整累积漂移。缩放时对边不动。
export function adjustArea(area: Area, kind: Adjustment, start: Point, end: Point, desktop: Area): Area {
  const dx = end.x - start.x, dy = end.y - start.y;
  const maxX = desktop.x + desktop.width, maxY = desktop.y + desktop.height;
  if (kind === "move") {
    return {...area, x:clamp(area.x + dx, desktop.x, maxX - area.width),
      y:clamp(area.y + dy, desktop.y, maxY - area.height)};
  }
  const right = area.x + area.width, bottom = area.y + area.height;
  const x = kind.includes("w") ? clamp(area.x + dx, desktop.x, right - 2) : area.x;
  const y = kind.includes("n") ? clamp(area.y + dy, desktop.y, bottom - 2) : area.y;
  return {x, y,
    width:(kind.includes("e") ? clamp(right + dx, x + 2, maxX) : right) - x,
    height:(kind.includes("s") ? clamp(bottom + dy, y + 2, maxY) : bottom) - y,
  };
}

// 跨屏选区的工具条跟随右下角。如果该角恰好在显示器之间的空隙，落在交集最大的一屏。
export function selectionMonitor(layout: CaptureLayout, area: Area) {
  const corner = {x:area.x + area.width - 1, y:area.y + area.height - 1};
  const screen = layout.monitors.find(m => contains(m, corner));
  if (screen) return screen;
  return layout.monitors.reduce((best, m) => bySize(intersect(m, area), intersect(best, area)) > 0 ? m : best);
}

// 以下三个参数均用同一 WebView 的逻辑像素。先贴右下，贴底时翻到上方；
// 贯穿整屏时尽量让到侧边，最后才放进选区。
export function toolbarPosition(area: Area, screen: Area, toolbar: {width: number; height: number}): Point {
  const gap = 10, inset = 6;
  const left = screen.x + inset, top = screen.y + inset;
  const maxX = screen.x + screen.width - inset - toolbar.width;
  const maxY = screen.y + screen.height - inset - toolbar.height;
  const right = area.x + area.width, bottom = area.y + area.height;
  const x = clamp(right - toolbar.width, left, maxX);
  const above = area.y - gap - toolbar.height;
  if (bottom + gap <= maxY) return {x, y:bottom + gap};
  if (above >= top) return {x, y:above};
  const y = clamp(bottom - toolbar.height - gap, top, maxY);
  if (right + gap <= maxX) return {x:right + gap, y};
  if (area.x - gap - toolbar.width >= left) return {x:area.x - gap - toolbar.width, y};
  return {x:clamp(right - toolbar.width - gap, left, maxX), y};
}

export function tipPosition(area: Area, screen: Area, width: number, toolbar?: Area): Point {
  const left = screen.x + 6, top = screen.y + 6;
  const maxX = screen.x + screen.width - width - 6, maxY = screen.y + screen.height - 30;
  const x = clamp(area.x, left, maxX);
  // 全屏或贴边时，优先保证按钮和尺寸提示都在可见屏幕内，且互不覆盖。
  for (const y of [area.y - 34, area.y + area.height + 10, (toolbar?.y ?? top) - 30, area.y + 10, top, maxY]) {
    if (y < top || y > maxY) continue;
    if (!toolbar || x + width + 6 <= toolbar.x || x >= toolbar.x + toolbar.width + 6 ||
        y + 30 <= toolbar.y || y >= toolbar.y + toolbar.height + 6) return {x, y};
  }
  return {x, y:top};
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
