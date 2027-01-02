import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false,
  server: {middlewareMode:true, hmr:false, ws:false, watch:null},
  optimizeDeps: {noDiscovery:true},
});
after(() => vite.close());
const {
  addElements, adjustArea, adjustmentAt, capturePoints, contains, handles, hoverArea,
  hoverChoices, screenPoint, selectionMonitor, tipPosition, toolbarPosition,
} = await vite.ssrLoadModule("/src/captureArea.ts");
const { CaptureSelection } = await vite.ssrLoadModule("/src/captureSelection.ts");
const { CaptureScanner } = await vite.ssrLoadModule("/src/captureScan.ts");

const desktop = {x:-800,y:-200,width:2400,height:1200};
const left = {x:-800,y:-200,width:800,height:800};
const right = {x:0,y:0,width:1600,height:1000};
const pane = {x:150,y:90,width:720,height:460};
const button = {x:300,y:160,width:112,height:34};
const layout = () => ({desktop, monitors:[left,right], cursor:[320,170], targets:[{bounds:right, panels:[pane]}]});
const batch = (areas, pending = []) => ({areas, pending});

test("多档缩放半像素向上取整，负原点与正反拖选的端点均无一像素偏差", () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const display = {x:-1920,y:-180,width:800*scale,height:600*scale};
    for (let x = 0; x <= 800; x++) {
      const y = 600 - x % 601;
      const p = screenPoint(display,x,y,800,600);
      assert.equal(p.x,display.x+Math.round(x*scale));
      assert.equal(p.y,display.y+Math.round(y*scale));
    }
  }
});

test("同窗换区补查，只保留最新落点，关闭后丢弃迟到的结果", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const data = layout();
  const target = data.targets[0];
  let point = {x:320,y:170};
  const calls = [], pending = [];
  const scanner = new CaptureScanner((_bounds, p) => {
    calls.push(p);
    return new Promise(resolve => pending.push(resolve));
  }, () => scanner.follow(target, point));
  const follow = x => scanner.follow(target, point = {x,y:170});
  follow(320);
  follow(520);
  follow(640);
  assert.equal(calls.length, 1);
  pending.shift()(batch([button]));
  await Promise.resolve();
  follow(790);
  t.mock.timers.tick(100);
  assert.deepEqual(calls.map(p => p.x), [320,790]);
  assert.deepEqual(hoverArea(data, point), pane);
  const other = {...button,x:765,width:60};
  pending.shift()(batch([other,button]));
  await Promise.resolve();
  assert.deepEqual(hoverArea(data, point), other);
  follow(327);
  follow(791);
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 2);
  follow(500);
  scanner.pause();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 2);
  follow(500);
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 3);
  scanner.close();
  pending.shift()(batch([{...button,x:480}]));
  await Promise.resolve();
  assert.deepEqual(hoverArea(data,point),pane);
});

test("首次空结果允许补查，静止时不轮询，跨窗口不沿用旧位置", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const leftWindow = {bounds:left,panels:[]};
  const rightWindow = {bounds:right,panels:[]};
  let target = rightWindow, count = 0;
  const follow = () => scanner.follow(target, target === leftWindow ? {x:-320,y:50} : {x:50,y:50});
  const scanner = new CaptureScanner(async () => { count++; return batch([]); }, follow);
  follow();
  await Promise.resolve();
  t.mock.timers.tick(200);
  await Promise.resolve();
  t.mock.timers.tick(1000);
  assert.equal(count,2);
  target = leftWindow;
  follow();
  assert.equal(count,3);
  scanner.close();
});

test("首次只返回大面板也会补查一次，细节到达后停止", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const target = {bounds:right, panels:[]};
  const point = {x:320,y:170};
  let count = 0;
  const scanner = new CaptureScanner(async () => batch(++count === 1 ? [{...right,height:860}] : [button]),
    () => scanner.follow(target, point));
  scanner.follow(target, point);
  await Promise.resolve();
  t.mock.timers.tick(32);
  assert.equal(count,1);
  t.mock.timers.tick(100);
  await Promise.resolve();
  t.mock.timers.tick(1000);
  assert.equal(count,2);
  assert.deepEqual(hoverArea({monitors:[right],targets:[target]},point),button);
  scanner.close();
});

test("网页首帧跳过整页，静止时第一批文字直接出现，提前单击仍选中原落点且不直译", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const page = {x:67,y:58,width:1851,height:959};
  const desktop = {x:0,y:0,width:1920,height:1080};
  const text = {x:590,y:209,width:288,height:24};
  const target = {bounds:desktop,panels:[page]};
  const s = new CaptureSelection({desktop,monitors:[desktop],cursor:[680,220],targets:[target]});
  let progress, finish;
  const scanner = new CaptureScanner((_bounds,_point,report) => {
    progress = report;
    return new Promise(resolve => {finish = resolve;});
  }, () => s.resolveTap());
  scanner.follow(target,s.point);
  assert.equal(s.area(),undefined);
  progress([page]);
  assert.equal(s.area(),undefined);
  s.press(1,1);
  assert.deepEqual(s.release(true),{});
  assert.equal(s.selected,undefined);
  t.mock.timers.tick(60);
  progress([text]);
  assert.deepEqual(s.selected,text);
  finish(batch([page,text]));
  await Promise.resolve();
  t.mock.timers.tick(1000);
  assert.deepEqual(s.selected,text);
  scanner.close();
});

test("上一个窗口还在响应时进入网页，旧结果不会解除新窗口的首框等待", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const oldWindow = {bounds:left,panels:[]};
  const page = {bounds:right,panels:[{...right,y:55,height:945}]};
  const s = new CaptureSelection({...layout(),targets:[oldWindow,page]});
  const tasks = [];
  const scanner = new CaptureScanner((bounds,point) => new Promise(resolve => {
    tasks.push({bounds,point,resolve});
  }), () => {
    s.resolveTap();
    if (!s.selected) scanner.follow(page,s.point);
  });
  scanner.follow(oldWindow,{x:-500,y:150});
  scanner.follow(page,s.point);
  assert.equal(s.area(),undefined);
  s.press(1,1);
  s.release(false);
  t.mock.timers.tick(320);
  tasks[0].resolve(batch([{...button,x:-510,y:138}]));
  await Promise.resolve();
  assert.equal(tasks.length,2);
  assert.deepEqual(tasks[1].bounds,right);
  t.mock.timers.tick(160);
  assert.equal(s.area(),undefined);
  assert.equal(s.selected,undefined);
  tasks[1].resolve(batch([button]));
  await Promise.resolve();
  assert.deepEqual(s.selected,button);
  scanner.close();
});

test("首批仅有整页时等待补查，等待期间滚轮可主动改选外框", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  for (const wheel of [false,true]) {
    const viewport = {...right,y:60,height:940};
    const target = {bounds:right,panels:[viewport]};
    const s = new CaptureSelection({...layout(),targets:[target]});
    let calls = 0;
    const scanner = new CaptureScanner(async () => batch(++calls === 1 ? [viewport] : [button]),
      () => { if (!s.choice) scanner.follow(target,s.point); });
    scanner.follow(target,s.point);
    await Promise.resolve();
    assert.equal(s.area(),undefined);
    if (wheel) {
      scanner.pause();
      s.cycle(1);
      assert.deepEqual(s.area(), right);
    }
    t.mock.timers.tick(70);
    await Promise.resolve();
    assert.deepEqual(s.area(),wheel ? right : button);
    assert.equal(calls,wheel ? 1 : 2);
    scanner.close();
  }
});

test("首框未到也能立刻拖选，移开取消早到的单击，超时可选窗口", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const target = {bounds:right,panels:[]};
  const s = new CaptureSelection({...layout(),targets:[target]});
  let finish;
  const scanner = new CaptureScanner(() => new Promise(resolve => {finish = resolve;}), () => s.resolveTap());
  scanner.follow(target,s.point);
  s.press(1,1);
  s.release(false);
  s.move({x:580,y:220},1);
  s.press(1,1);
  s.move({x:720,y:330},1);
  assert.deepEqual(s.area(),{x:580,y:220,width:140,height:110});
  assert.deepEqual(s.release(true),{send:{x:580,y:220,width:140,height:110}});
  s.press(1,1);
  s.release(false);
  s.move({x:320,y:170},1);
  t.mock.timers.tick(420);
  assert.equal(s.selected,undefined);
  assert.deepEqual(s.area(),right);
  s.press(1,1);
  finish(batch([button]));
  await Promise.resolve();
  s.release(true);
  assert.deepEqual(s.selected,right);
  scanner.close();
});

test("已知还没展开的子面板无需等悬停，同一控件的重复移动不再请求", async () => {
  const target = {bounds:right, panels:[]};
  const other = {...pane,x:896};
  const item = {...button,x:960};
  const calls = [];
  const scanner = new CaptureScanner(async (_bounds,point,progress) => {
    calls.push([point.x,!!progress]);
    return progress ? batch([button,pane,other],[other]) : batch([item]);
  }, () => {});
  scanner.follow(target,{x:320,y:170});
  await Promise.resolve();
  scanner.follow(target,{x:970,y:170});
  assert.deepEqual(calls,[[320,true],[970,false]]);
  await Promise.resolve();
  scanner.follow(target,{x:980,y:181});
  assert.equal(calls.length,2);
  scanner.close();
});

test("经过预取到的文字和按钮不重复查询，未展开的面板仍可进入", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const target = {bounds:right, panels:[]};
  const text = {x:182,y:260,width:625,height:32};
  const group = {...button,x:700};
  const inner = {...group,width:68};
  let calls = 0;
  const scanner = new CaptureScanner(async () => {
    if (++calls === 1) return {areas:[pane,button,text,group],pending:[group],leaves:[1,2]};
    return batch([inner]);
  }, () => {});
  scanner.follow(target,{x:320,y:170});
  await Promise.resolve();
  for (const x of [185,420,770]) {
    scanner.follow(target,{x,y:272});
    t.mock.timers.tick(200);
    await Promise.resolve();
  }
  assert.equal(calls,1);
  const point = {x:721,y:175};
  scanner.follow(target,point);
  assert.equal(calls,2);
  await Promise.resolve();
  assert.deepEqual(hoverArea({monitors:[right],targets:[target]},point),inner);
  scanner.close();
});

test("优先显示首批命中，填充相邻控件期间不抢选，关闭后丢弃迟到的分批通知", async () => {
  const s = new CaptureSelection(layout());
  const target = s.layout.targets[0];
  const adjacent = {...button, x:510};
  let progress, finish, frames = 0;
  const scanner = new CaptureScanner((_bounds,_point,report) => {
    progress = report;
    return new Promise(resolve => {finish = resolve;});
  }, () => frames++);
  scanner.follow(target,s.point);
  progress([button]);
  assert.deepEqual(s.area(),button);
  s.press(1,1);
  progress([adjacent]);
  assert.deepEqual(s.area(),button);
  finish(batch([button,adjacent]));
  await Promise.resolve();
  assert.equal(target.panels.length,3);
  assert.deepEqual(hoverArea(s.layout,{x:520,y:170}),adjacent);
  scanner.close();
  progress([{...button,width:40}]);
  assert.equal(frames,3);
  assert.deepEqual(s.area(),button);
});

test("滚轮只切换最前窗口的不同可见层级，重复补扫不会增加候选", () => {
  const data = layout();
  const target = data.targets[0];
  data.targets.push({bounds:desktop, panels:[{...button,width:21}]});
  for (let i = 0; i < 20; i++) addElements(target, [button, {...button}, pane, desktop]);
  assert.equal(target.panels.length, 3);
  const s = new CaptureSelection(data);
  assert.deepEqual(hoverChoices(data, s.point), [button, pane, right]);
  s.cycle(1);
  assert.deepEqual(s.area(), pane);
  s.cycle(1);
  s.cycle(1);
  assert.deepEqual(s.area(), right);
  s.cycle(-1);
  s.move({x:322,y:171}, 1);
  s.press(1, 1);
  s.move({x:323,y:170}, 1);
  assert.deepEqual(s.release(true), {});
  assert.deepEqual(s.selected, pane);
});

test("按下后回来的细框不抢选区，重选、平移、缩放都不会触发直译", () => {
  const s = new CaptureSelection(layout());
  s.press(1, 1);
  addElements(s.layout.targets[0], [button]);
  assert.deepEqual(s.area(), pane);
  assert.deepEqual(s.release(true), {});
  s.move({x:330,y:170}, 1);
  s.press(1, 1);
  s.move({x:231,y:95}, 1);
  assert.deepEqual(s.release(true), {});
  assert.deepEqual(s.selected, {...pane, x:51, y:15});
  s.move({x:51,y:15}, 1);
  s.press(1,1);
  s.move({x:-20,y:-35}, 1);
  assert.deepEqual(s.release(true), {});
  assert.deepEqual(s.selected, {x:-20,y:-35,width:791,height:510});
  s.move({x:820,y:100}, 1);
  s.press(1, 1);
  s.move({x:900,y:200}, 1);
  assert.deepEqual(s.release(true), {});
  assert.deepEqual(s.selected, {x:820,y:100,width:80,height:100});
  s.move({x:1000,y:100}, 1);
  s.press(1, 1);
  s.release(true);
  assert.equal(s.selected, undefined);
});

test("默认松手留在原位，仅首次明确手动拖选可直译，阈值按逻辑像素计算", () => {
  for (const direct of [false,true]) {
    const s = new CaptureSelection(layout());
    s.press(7, 1.5);
    s.move({x:322,y:168}, 1.5);
    assert.deepEqual(s.area(), pane);
    s.move({x:317,y:166}, 1.5);
    const expected = {x:317,y:166,width:3,height:4};
    assert.deepEqual(s.area(), expected);
    const {send} = s.release(direct);
    assert.deepEqual(send, direct ? expected : undefined);
    assert.deepEqual(s.selected, direct ? undefined : expected);
  }
});

test("全屏选区按住 Shift 在框内重画，误拖保留原框，重画也不会直译", () => {
  const s = new CaptureSelection({desktop:right,monitors:[right],cursor:[320,170],targets:[{bounds:right,panels:[]}]});
  s.press(1,1);
  s.release(true);
  assert.deepEqual(s.selected,right);
  s.press(1,1,true);
  s.move({x:500,y:170},1);
  assert.match(s.release(true).message,/保留原框/);
  assert.deepEqual(s.selected,right);
  s.press(1,1,true);
  s.move({x:260,y:90},1);
  assert.deepEqual(s.release(true),{});
  assert.deepEqual(s.selected,{x:260,y:90,width:240,height:80});
});

test("过大选区可继续缩小，过窄拖选不覆盖旧框或直译", () => {
  const big = {x:0,y:0,width:9200,height:4400};
  const s = new CaptureSelection({desktop:big,monitors:[big],cursor:[0,0],targets:[]});
  s.press(1, 1);
  s.move({x:9200,y:4400}, 1);
  assert.equal(s.release(true).send, undefined);
  assert.deepEqual(s.selected, big);
  s.press(1, 1);
  s.move({x:500,y:400}, 1);
  assert.deepEqual(s.release(true), {});
  assert.deepEqual(s.selected, {...big,width:500,height:400});
  s.move({x:720,y:100}, 1);
  s.press(1, 1);
  s.move({x:790,y:101}, 1);
  assert.match(s.release(true).message, /太小/);
  assert.deepEqual(s.selected, {...big,width:500,height:400});
});

test("八个调整点任意方向越界仍在虚拟桌面内、固定对边，提交坐标与可见选区一致", () => {
  const a = {x:-80,y:65,width:410,height:321};
  for (const kind of [...handles, "move"]) {
    const move = kind === "move";
    const p = {x:a.x + (move ? 205 : kind.includes("w") ? 0 : kind.includes("e") ? 410 : 205),
      y:a.y + (move ? 160 : kind.includes("n") ? 0 : kind.includes("s") ? 321 : 160)};
    assert.equal(adjustmentAt(a, p, 10.5), kind);
    for (const dx of [-6000,-410,-3,0,1,408,409,410,5000]) {
      for (const dy of [-7000,-321,-1,0,1,319,320,321,7000]) {
        const r = adjustArea(a, kind, p, {x:p.x+dx,y:p.y+dy}, desktop);
        assert.ok(r.width >= 2 && r.height >= 2);
        assert.ok(contains(desktop,r));
        assert.ok(r.x + r.width <= 1600 && r.y + r.height <= 1000);
        if (move) {
          assert.equal(r.width, a.width);
          assert.equal(r.height, a.height);
        } else {
          if (!kind.includes("w")) assert.equal(r.x, a.x);
          if (!kind.includes("n")) assert.equal(r.y, a.y);
          if (!kind.includes("e")) assert.equal(r.x + r.width, a.x + a.width);
          if (!kind.includes("s")) assert.equal(r.y + r.height, a.y + a.height);
        }
        assert.deepEqual(capturePoints(desktop, r).map((n,i) => Math.round(n*(i%2 ? desktop.height : desktop.width))),
          [r.x+800,r.y+200,r.x+800+r.width,r.y+200+r.height]);
      }
    }
  }
});

test("贴底翻到上方，跨屏和屏幕空隙时按钮、尺寸和发送提示可见且不相交", () => {
  const data = layout();
  assert.deepEqual(selectionMonitor(data,{x:-720,y:-190,width:890,height:120}),left);
  assert.deepEqual(selectionMonitor(data,{x:-20,y:400,width:28,height:100}),right);
  const size = {width:176,height:34};
  assert.deepEqual(toolbarPosition(pane,right,size), {x:694,y:560});
  assert.deepEqual(toolbarPosition({...pane,y:540},right,size), {x:694,y:496});
  for (const m of [left,right]) {
    for (const w of [8,150,410,m.width]) for (const h of [6,170,m.height-40,m.height]) {
      for (const x of [m.x,m.x+m.width-w]) for (const y of [m.y,m.y+m.height-h]) {
        const area = {x,y,width:w,height:h};
        const bar = {...toolbarPosition(area,m,size),...size};
        const tip = tipPosition(area, m, 260, bar);
        for (const box of [bar,{...tip,width:260,height:24}]) {
          assert.ok(contains(m, box));
          assert.ok(box.x + box.width <= m.x + m.width && box.y + box.height <= m.y + m.height);
        }
        assert.ok(bar.x + bar.width <= tip.x || bar.y + bar.height <= tip.y ||
          tip.x + 260 <= bar.x || tip.y + 24 <= bar.y);
      }
    }
  }
});
