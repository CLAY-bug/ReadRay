import { addElements, areaKey, contains, isLargePanel, type CaptureTarget, type Point } from "./captureArea";
import type { Area } from "./reading";

type Probe = { target: CaptureTarget; point: Point; key: string };
type WindowScan = { visited: Set<string>; branches: Set<string>; retry?: string };
export type CaptureElements = { areas: Area[]; pending: Area[]; leaves?: number[] };

// 与原生查询的 350 ms 预算配合，留出回传和绘制一帧的时间。细框到达立即显示。
const firstFrameLimit = 400;

// 同一个文档里，不同面板需要分别深入。大面板按位置分区，避免首个落点
// 只命中外框，此后整个窗口都不能细选。已知小控件内部移动不重复查询。
function probeAt(target: CaptureTarget, point: Point) {
  const area = target.panels.find(panel => contains(panel, point)) ?? target.bounds;
  const panel = areaKey(area);
  const key = panel + "/" + Math.floor((point.x - area.x) / 128) + "/" + Math.floor((point.y - area.y) / 96);
  return {panel, key};
}

export class CaptureScanner {
  private readonly windows = new WeakMap<CaptureTarget, WindowScan>();
  private pending?: Probe;
  private timer?: ReturnType<typeof setTimeout>;
  private initial?: {target: CaptureTarget; timer: ReturnType<typeof setTimeout>};
  private busy = false;
  private closed = false;

  constructor(
    private readonly read: (bounds: Area, point: Point, progress?: (areas: Area[]) => void) => Promise<CaptureElements>,
    private readonly redraw: () => void,
  ) {}

  follow(target: CaptureTarget, point: Point) {
    if (this.closed) return;
    const scan = this.windows.get(target);
    // 指针可能先于上个窗口的结果进入新窗口。此时就保护新落点，避免闪出整页。
    if (!scan && (this.initial?.target !== target || (!this.busy && target.resolving))) {
      // 上个窗口的耗时不占用本次查询预算。若排队时已超时，不再隐藏可见的框。
      this.settle();
      target.resolving = true;
      this.initial = {target, timer:setTimeout(() => {
        // 即使应用没有响应，也能选窗口。保留此次记录以免反复启动计时。
        target.resolving = false;
        this.redraw();
      }, firstFrameLimit)};
    }
    // 同时最多一个原生请求。完成后由下一帧按最新指针位置决定是否补查。
    if (this.busy) return;
    const {panel, key} = probeAt(target, point);
    if (this.pending?.target === target && this.pending.key === key) {
      this.pending.point = point;
      return;
    }
    this.pause();
    const needsChildren = scan?.branches.delete(panel);
    if (scan && !needsChildren && (scan.visited.has(key) || scan.visited.has(panel))) return;
    this.pending = {target, point, key};
    if (!scan || needsChildren) void this.scan();
    else this.timer = setTimeout(() => void this.scan(), scan.retry === key ? 48 : 32);
  }

  pause() {
    clearTimeout(this.timer);
    this.pending = undefined;
  }

  close() {
    this.closed = true;
    this.pause();
    this.settle();
  }

  private settle() {
    if (!this.initial) return;
    clearTimeout(this.initial.timer);
    this.initial.target.resolving = false;
    this.initial = undefined;
  }

  private async scan() {
    if (!this.pending) return;
    const {target, point} = this.pending;
    this.pending = undefined;
    this.busy = true;
    const first = !this.windows.has(target);
    const scan: WindowScan = this.windows.get(target) ?? {visited:new Set(), branches:new Set()};
    this.windows.set(target, scan);
    let elements: Area[] = [];
    try {
      const result = await this.read(target.bounds, point, first ? areas => {
        if (this.closed) return;
        addElements(target, areas);
        this.redraw();
      } : undefined);
      elements = result.areas;
      if (first) scan.branches = new Set(result.pending.map(areaKey));
      // 预取到的按钮、文本等已是最小一级，整个控件都可复用。容器仍按落点分区。
      for (const index of result.leaves ?? []) scan.visited.add(areaKey(elements[index]));
    } catch {
      // 继续使用原生面板，仍可手动框选。
    }
    this.busy = false;
    if (this.closed) return;
    addElements(target, elements);
    // 浏览器无障碍树可能还在挂载。首次只有大面板时允许一次延迟重试。
    const {key} = probeAt(target, point);
    if (!first || elements.some(area => contains(area, point) && !isLargePanel(area, target.bounds))) {
      if (this.initial?.target === target) this.settle();
      scan.visited.add(key);
    } else scan.retry = key;
    this.redraw();
  }
}
