import {
  adjustArea, adjustmentAt, contains, dragArea, hoverArea, hoverChoices, sameArea, targetAt,
  type Adjustment, type CaptureLayout, type Point,
} from "./captureArea";
import { sizeError, type Area } from "./reading";

type Grab = { pointer: number; start: Point; target?: Area; adjustment?: Adjustment; manual: boolean };

// 一个截图会话只保留当前落点、按下时的快照和最后一次松手后可编辑的选区。
// 自动吸附可以异步补充，已按下、滚轮选定或正在编辑的框不随返回结果跳动。
export class CaptureSelection {
  point: Point;
  selected?: Area;
  held?: Grab;
  choice?: {origin: Point; area: Area; label: string};
  private pendingTap?: Point;

  constructor(readonly layout: CaptureLayout) {
    const [x, y] = layout.cursor;
    this.point = {x, y};
  }

  move(p: Point, scale: number) {
    this.point = p;
    const distance = (start: Point) => Math.max(Math.abs(p.x - start.x), Math.abs(p.y - start.y));
    if (this.pendingTap && distance(this.pendingTap) >= 2 * scale) this.pendingTap = undefined;
    if (this.choice && (!contains(this.choice.area, p) || distance(this.choice.origin) > 6 * scale)) {
      this.choice = undefined;
    }
    const held = this.held;
    if (held && !held.adjustment && distance(held.start) >= 2 * scale) held.manual = true;
  }

  cycle(direction: number) {
    if (this.held || this.selected || !direction) return;
    this.pendingTap = undefined;
    const areas = hoverChoices(this.layout, this.point);
    const current = this.choice?.area ?? areas[0];
    if (areas.length < 2 || !current) return;
    const i = areas.findIndex(area => sameArea(area, current));
    const index = Math.max(0, Math.min(areas.length - 1, i + Math.sign(direction)));
    this.choice = {origin:this.point, area:areas[index], label:(index + 1) + "/" + areas.length};
  }

  adjustment(scale: number) {
    if (this.held) return this.held.adjustment;
    if (this.selected) return adjustmentAt(this.selected, this.point, 7 * scale);
  }

  press(pointer: number, scale: number, redraw = false) {
    this.pendingTap = undefined;
    // 满屏时没有可拖动的框外区域。按住 Shift 可从框内重新起笔。
    const adjustment = redraw ? undefined : this.adjustment(scale);
    const target = this.selected ? (adjustment || redraw ? this.selected : undefined) : this.area();
    this.held = {pointer, start:this.point, target, adjustment, manual:false};
    this.choice = undefined;
  }

  // 早于首框的单击只记落点。若按下时已有可见选框，仍以按下时的快照为准。
  resolveTap() {
    if (!this.pendingTap) return;
    const area = hoverArea(this.layout, this.pendingTap);
    if (area) {
      this.selected = area;
      this.pendingTap = undefined;
    }
  }

  area() {
    const {held, point, layout} = this;
    if (!held) return this.selected ?? this.choice?.area ?? hoverArea(layout, point);
    if (held.adjustment && held.target) return adjustArea(held.target, held.adjustment, held.start, point, layout.desktop);
    return held.manual ? dragArea(held.start, point) : held.target;
  }

  release(direct: boolean): {send?: Area; message?: string} {
    const held = this.held;
    if (!held) return {};
    const area = this.area();
    this.held = undefined;
    if (!area) {
      if (!this.selected && !held.manual && targetAt(this.layout, held.start)) {
        this.pendingTap = held.start;
      }
      this.selected = undefined;
      this.resolveTap();
      return {};
    }
    const message = sizeError(area.width, area.height);
    // 过大的框仍可缩小。太窄的误拖则恢复上一次选区，避免丢掉已调好的框。
    if (area.width < 2 || area.height < 2) return {message:this.selected ? "重选太小，已保留原框" : message};
    if (!message && held.manual && !this.selected && direct) return {send:area};
    this.selected = area;
    return {};
  }
}
