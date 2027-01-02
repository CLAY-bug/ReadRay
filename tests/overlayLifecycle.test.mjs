import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { mockIPC, mockWindows, clearMocks } from "@tauri-apps/api/mocks";
import react from "@vitejs/plugin-react";

// 仅在 Node 中渲染组件，不启动 WebView 或监听 HTTP 端口。
const vite = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { default: Content } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
const { mapExplanationCard, preferredAnchoredWidth } = await vite.ssrLoadModule("/src/explanationViewModel.ts");
const { Shortcut, default: Settings } = await vite.ssrLoadModule("/src/components/SettingsPage.tsx");
const { heightTransition } = await vite.ssrLoadModule("/src/cardMotion.ts");

test("顶部按下和轻微抖动不算拖动，四个逻辑像素开始移动", async () => {
  const { default: DragHandle, dragStarted } = await vite.ssrLoadModule("/src/components/DragHandle.tsx");
  assert.equal(dragStarted(0, 0), false);
  assert.equal(dragStarted(2, -3), false);
  assert.equal(dragStarted(-4, 0), true);
  assert.equal(dragStarted(3, 3), true);
  const handle = renderToStaticMarkup(createElement(DragHandle, {id: 1, onMoved() {}}));
  assert.doesNotMatch(handle, /data-hint|title=/);
  assert.equal(handle.match(/<i>/g)?.length, 3);
});

test("文字结果只在底栏显示一个图钉，查词时仍可操作", () => {
  for (const kind of ["word", "phrase", "sentence", "paragraph"]) {
    const result = {kind, sourceText:"bank", headword:"bank", learningTargetText:"bank",
      basicMeanings:["银行"], basicMeaning:"银行", translation:"银行", examples:[], phrases:[], nearMeanings:[], keyPoints:[]};
    const props = {result, toggle() {}, lookup() {}, pin:createElement("button", {className:"pin"})};
    for (const expanded of [true, false]) {
      const html = renderToStaticMarkup(createElement(Content, {...props, expanded}));
      assert.equal(html.match(/class="pin"/g)?.length, 1);
      assert.match(html, /result-tools.*tool speech.*复制译文.*class="pin".*tool opener/s);
    }
    const pending = renderToStaticMarkup(createElement(Content, {...props, activity:"正在查词"}));
    assert.match(pending, /lookup-tools.*class="pin".*正在查词/);
  }
});

test("卡片从当前可见高度起步，回弹不超过 4px，收起快于展开", () => {
  for (const [from, to] of [[145.5, 602], [365.25, 145.5], [123, 145.5]]) {
    const { frames } = heightTransition(from, to);
    assert.equal(frames[0].height, from + "px");
    assert.equal(frames.at(-1).height, to + "px");
    const extra = parseFloat(frames[1].height) - to;
    assert.equal(Math.sign(extra), Math.sign(to - from));
    assert.ok(Math.abs(extra) <= Math.min(4, Math.abs(to - from) * .02));
  }
  assert.ok(heightTransition(420, 140).duration < heightTransition(140, 420).duration);
});

test("向上收展只在当前高度和目标之间移动，向下仍保留回弹", async () => {
  const { resizeCard } = await vite.ssrLoadModule("/src/cardMotion.ts");
  for (const [from,to] of [[145.5,602], [445,145.5], [314.5,602]]) {
    for (const above of [true, false]) {
      let heights;
      const cancel = resizeCard({
        dataset:{}, querySelector:()=>null, hasAttribute:name=>above && name==="data-above",
        animate:frames=>{ heights = frames.map(frame => parseFloat(frame.height)); return {cancel(){}}; },
      },from,to,false);
      if (above) assert.deepEqual(heights,[from,to]);
      else assert.equal(heights.length,3);
      cancel();
    }
  }
});

test("详细释义和收起共用按钮，只有当前动作对读屏可见", () => {
  const result = mapExplanationCard({
    queryType: "word", sourceText: "book", headword: "book", learningTargetText: "book",
    basicMeanings: ["书"], phrases: [], nearMeanings: [], examples: [{en: "A book.", zh: "一本书。"}],
  });
  const renderState = expanded => renderToStaticMarkup(createElement(Content, { result, expanded, toggle() {} }));
  const compact = renderState(false);
  assert.match(compact, /aria-expanded="false".*aria-hidden="false">详细释义.*aria-hidden="true">收起/);
  assert.doesNotMatch(compact, /class="details"|一本书/);
  const full = renderState(true);
  assert.match(full, /aria-expanded="true".*aria-hidden="true">详细释义.*aria-hidden="false">收起/);
  assert.match(full, /class="details".*一本书/);
});

test("长搭配和例句在首次展示时就预留行宽，短词卡保持紧凑", () => {
  const card = { kind: "word", phrases: [], examples: [] };
  assert.equal(preferredAnchoredWidth(card), 344);
  assert.equal(preferredAnchoredWidth({ ...card, phrases: [{ phrase: "network troubleshooting" }] }), 408);
  assert.equal(preferredAnchoredWidth({ ...card, examples: [{ en: "The manual includes a troubleshooting section." }] }), 408);
  assert.equal(preferredAnchoredWidth({ ...card, kind: "phrase" }), 364);
});

test("文字浮窗按选区或拖动后的空间限高，贴边保留最小阅读区，图片保持原限制", async () => {
  const { anchoredHeight } = await vite.ssrLoadModule("/src/useOverlay.ts");
  for (const kind of ["word", "phrase", "sentence", "paragraph"]) {
    const view = { stage: "result", result: { kind } };
    assert.equal(anchoredHeight(677, view, 432.8), 432);
    assert.equal(anchoredHeight(162, view, 432.8), 162);
    assert.equal(anchoredHeight(677, view, 992), 677);
    assert.equal(anchoredHeight(677, view, 125), 180);
    assert.equal(anchoredHeight(677, view, 252.4), 252);
    assert.equal(anchoredHeight(677, view, 125, 286), 286);
    assert.equal(anchoredHeight(677, view), 677);
  }
  assert.equal(anchoredHeight(677, {stage:"result", imageResult:true}, 432.8), 677);
  assert.equal(anchoredHeight(677, {stage:"input"}, 432.8), 677);
});

function render(card) {
  const result = mapExplanationCard(card);
  assert.ok(preferredAnchoredWidth(result) + 20 <= 720);
  return renderToStaticMarkup(createElement(Content, { result, highlightText: result.sourceText }));
}

test("单词浮窗按阅读顺序展示语境、搭配、辨析和例句", () => {
  const html = render({
    queryType: "word", sourceText: "browser", headword: "browser", learningTargetText: "browser",
    phonetic: "/ˈbraʊzər/", partOfSpeech: "noun", contextMeaning: "浏览器",
    basicMeanings: ["浏览器", "浏览者"], sourceSentence: "试试这个 browser。",
    sourceSentenceZh: "不应重复显示",
    phrases: [{ phrase: "web browser", meaning: "网页浏览器" }],
    nearMeanings: [{ term: "reader", meaning: "阅读器" }],
    examples: [{ en: "Open your browser.", zh: "打开浏览器。" }],
  });
  assert.match(html, /browser.*braʊzər.*noun.*浏览器.*试试这个 <strong>browser<\/strong>.*浏览者.*常见搭配.*近义辨析.*例句.*打开浏览器/);
  assert.doesNotMatch(html, /不应重复显示/);
  assert.doesNotMatch(html, /浏览器；浏览者/);
});

test("单词首屏和复制共用一个直接译义，保留语境辨义和必要的术语限定", async () => {
  const { readingActions } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  for (const [headword, basicMeanings, contextMeaning, expected] of [
    ["actually", ["事实上", "实际上"], "实际上（用于纠正或强调真实情况，此处指税率偏高）", "实际上"],
    ["opportunity", ["机会", "时机"], "在上下文中指一个国家简化公司注册时存在的巨大有利条件", "机会"],
    ["Portugal", ["葡萄牙"], "指葡萄牙这个国家，在上下文中作为吸引人才的主体", "葡萄牙"],
    ["bank", ["银行", "河岸"], "这里指河岸。", "河岸"],
    ["bank", ["银行", "河岸"], "在这句话中，指的是河岸，而非银行。", "河岸"],
    ["port", ["港口"], "端口（网络）", "端口（网络）"],
    ["representation", ["表示"], "上下文表示学习", "上下文表示学习"],
    ["round-trip", ["往返"], "一次完整的模型请求与响应", "一次完整的模型请求与响应"],
    ["market", ["市场", "销路"], undefined, "市场"],
  ]) {
    const result = mapExplanationCard({ queryType: "word", headword, sourceText: headword, learningTargetText: headword,
      basicMeanings, contextMeaning, phrases: [], nearMeanings: [], examples: [] });
    const display = expanded => renderToStaticMarkup(createElement(Content, {result, expanded}));
    const compact = display(false);
    assert.equal(compact.match(/class="primary-meaning"[^>]*>([^<]+)/)?.[1], expected);
    assert.equal(readingActions(result).output, expected);
    assert.doesNotMatch(compact, /class="meanings"/);
    const full = display(true);
    assert.doesNotMatch(full, /这里指|在上下文中|用于纠正/);
    for (const meaning of basicMeanings) assert.ok(full.includes(meaning));
  }
  const market = mapExplanationCard({queryType: "word", headword: "market", sourceText: "market",
    learningTargetText: "market", basicMeanings: ["市场；市集", "市场"], phrases: [], nearMeanings: [], examples: []});
  assert.deepEqual(market.basicMeanings, ["市场", "市集"]);
  assert.equal(readingActions(market).output, "市场");
});

test("短语首屏与复制只用选区译文，展开后保留整句双语和结构", async () => {
  const { readingActions } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  for (const [sourceText, basicMeaning, contextMeaning] of [
    ["might just be", "可能就是", "在这句话中表示“下一份作业可能就是一段视频”，即用视频交作业。"],
    ["are doing with", "正在用……做", "在上下文中表示“同学们正在用新工具做什么”。"],
    ["be a video", "是一段视频", "在上下文中表示下一份作业可能是一段视频。"],
    ["actually feeling the speed differences", "确实感受到了速度差异", "在新版编辑器中，我确实感受到了速度差异"],
  ]) {
    const sourceSentence = 'The selection was "' + sourceText + '".';
    const sourceSentenceZh = "这里是完整原句的译文。";
    const result = mapExplanationCard({ queryType:"phrase", sourceText, learningTargetText:sourceText,
      basicMeaning, contextMeaning, sourceSentence, sourceSentenceZh, composition:"短语结构", examples:[] });
    const display = expanded => renderToStaticMarkup(createElement(Content, { result, expanded, lookup: () => {} }));
    const compact = display(false);
    assert.equal(compact.match(/class="primary-meaning"[^>]*>([^<]+)/)?.[1], basicMeaning);
    assert.deepEqual(readingActions(result), {output:basicMeaning, speechText:sourceText});
    assert.doesNotMatch(compact, /完整原句|短语结构/);
    const full = display(true);
    assert.match(full, /selection.*完整原句.*短语结构/);
    assert.doesNotMatch(full, /在上下文中表示|在这句话中表示|新版编辑器|class="meanings"/);
    assert.equal(full.split(basicMeaning).length, 2);
  }
});

test("短语和短句去掉模型引导语，保留原本就谈论语境的译文和句内限定", async () => {
  const { readingActions } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  for (const [queryType, sourceText, value, expected] of [
    ["phrase", "take off", "在上下文中表示“起飞”。", "起飞"],
    ["phrase", "take off", "脱下", "脱下"],
    ["sentence", "the difference is clear", "在这句话中表示“差别很明显”。", "差别很明显"],
    ["sentence", "It means a pause here.", "这里表示暂停。", "这里表示暂停。"],
    ["sentence", "Prices rose (excluding tax), not fell.", "价格（不含税）上涨了，而非下跌。", "价格（不含税）上涨了，而非下跌。"],
  ]) {
    const result = mapExplanationCard({queryType, sourceText, learningTargetText:sourceText,
      basicMeaning: value, translation:value, keyPoints:[], examples:[]});
    assert.equal(readingActions(result).output, expected);
    const compact = renderToStaticMarkup(createElement(Content, {result, expanded:false}));
    assert.ok(compact.includes(expected));
    if (value !== expected) assert.ok(!compact.includes(value));
  }
});

test("短语与长文本优先显示译文，原文按纯文本渲染", () => {
  assert.match(render({
    queryType: "phrase", sourceText: "in progress", learningTargetText: "in progress",
    basicMeaning: "进行中", examples: [],
  }), /in progress.*进行中/);
  for (const queryType of ["sentence", "paragraph"]) {
    const html = render({ queryType, sourceText: "<script>", translation: "示例文本", keyPoints: [] });
    assert.match(html, /译文.*示例文本.*原文.*&lt;script&gt;/);
    assert.doesNotMatch(html, /关键表达|<script>|例句/);
  }
});

test("中译英短语与标题相同时只展示一次，仍保留结构与例句", () => {
  const html = render({
    queryType: "phrase", sourceText: "正在进行中", learningTargetText: "in progress",
    basicMeaning: "in progress", composition: "介词短语", examples: [{ en: "Work continues.", zh: "工作仍在继续。" }],
  });
  assert.equal(html.match(/in progress/g)?.length, 1);
  assert.match(html, /结构.*介词短语.*例句.*工作仍在继续/);
});

test("设置保留五个可用键盘选择的主题，旧 Arc 偏好回退到 ReadRay", async t => {
  const { readTheme } = await vite.ssrLoadModule("/src/theme.ts");
  const previous = globalThis.window;
  t.after(() => {
    if (previous) globalThis.window = previous;
    else delete globalThis.window;
  });
  let saved = "raycast";
  globalThis.window = { localStorage: { getItem: key => key === "readray.desktop.theme" ? saved : null } };
  assert.equal(readTheme(), "raycast");
  saved = "arc";
  assert.equal(readTheme(), "readray");
  const html = renderToStaticMarkup(createElement(Settings));
  assert.match(html, /role="tab"[^>]+aria-selected="true"[^>]*>外观主题<\/button>/);
  assert.match(html, /role="tab"[^>]+aria-selected="false"[^>]*>应用图标<\/button>/);
  const radios = html.match(/<input [^>]*type="radio"[^>]*name="theme"[^>]*>/g) ?? [];
  assert.deepEqual(radios.map(item => item.match(/value="([^"]+)"/)?.[1]),
    ["readray", "linear", "notion", "apple", "raycast"]);
  assert.ok(radios.every(item => item.includes('name="theme"')));
  assert.deepEqual(radios.filter(item => item.includes("checked")), [radios[0]]);
});

test("应用图标与主题各自选中，五款均使用独立的 256px 透明图，未知值回退到纸鳐", async t => {
  const { appIcons, resolveIcon } = await vite.ssrLoadModule("/src/appIcon.ts");
  assert.deepEqual(appIcons.map(icon => icon.name), ["纸鳐", "蓝印", "朱笺", "捧月", "小书迷"]);
  assert.equal(resolveIcon("unknown").id, "paper");
  assert.equal(new Set(appIcons.map(icon => icon.src)).size, 5);
  for (const icon of appIcons) {
    const png = readFileSync(new URL("../public" + icon.src, import.meta.url));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [256, 256, 6]);
  }
  const previous = globalThis.window;
  t.after(() => { if (previous) globalThis.window = previous; else delete globalThis.window; });
  const prefs = { "readray.desktop.theme": "linear", "readray.desktop.appIcon": "moon" };
  globalThis.window = { localStorage: { getItem: key => prefs[key] ?? null } };
  const html = renderToStaticMarkup(createElement(Settings));
  assert.match(html, /aria-label="更换应用图标"[^>]*><img src="\/branding\/paper-ray-moon.png"/);
  const checked = html.match(/<input [^>]*type="radio"[^>]*checked[^>]*>/g) ?? [];
  assert.deepEqual(checked.map(item => item.match(/value="([^"]+)"/)[1]), ["linear", "moon"]);
  assert.equal(html.match(/name="app-icon"/g)?.length, 5);
});

test("设置保留翻译服务和划词按键，支持双击左 Alt 与 Windows 组合键", () => {
  const html = renderToStaticMarkup(createElement(Settings));
  assert.match(html, /划词快捷键.*DeepSeek API Key.*type="password".*验证并保存/);
  assert.match(html, /aria-label="最小化".*aria-label="关闭设置"/);
  assert.doesNotMatch(html, /今天|复习|写作|记忆|新对话/);
  const shortcut = binding => renderToStaticMarkup(createElement(Shortcut, { binding }));
  assert.match(shortcut({ kind: "modifierDoubleTap" }), /双击.*左 Alt/);
  const chord = shortcut({ kind: "chord", accelerator: "Ctrl+Super+T" });
  assert.deepEqual(Array.from(chord.matchAll(/<kbd\b[^>]*>([^<]+)<\/kbd>/g), match => match[1]), ["Ctrl", "Win", "T"]);
});

test("托盘菜单依次提供四项操作，不展示快捷键", async () => {
  const { default: TrayMenu } = await vite.ssrLoadModule("/src/components/TrayMenu.tsx");
  const html = renderToStaticMarkup(createElement(TrayMenu));
  assert.equal(html.match(/role="menuitem"/g)?.length, 4);
  assert.match(html, /截图翻译.*输入或粘贴.*role="separator".*设置.*退出/);
  assert.doesNotMatch(html, /<kbd/);
});

const { tokens, lookupContext, imageSentence, sizeError, readPaste, fromFile } = await vite.ssrLoadModule("/src/reading.ts");

test("图片整句和普通文本共用精简结果、可查原文、整句返回", () => {
  const raw = { sourceText: "We made it to the top.", translation: "我们成功登顶了。" };
  const result = imageSentence(raw);
  const props = { result, lookup: () => {}, toggle: () => {}, imageResult:true, pin: createElement("button", {className:"pin"}) };
  const compact = renderToStaticMarkup(createElement(Content, {...props,expanded:false}));
  assert.match(compact, /成功登顶.*复制译文.*识别原文/);
  assert.doesNotMatch(compact,/made|复制原文|class="fold"|<img|叠译/);
  assert.match(compact,/class="result-tools".*复制译文.*class="pin".*识别原文/);
  assert.equal(compact.match(/class="pin"/g)?.length, 1);
  const open = renderToStaticMarkup(createElement(Content, {...props,expanded:true}));
  assert.equal(open.match(/class="tool speech"/g)?.length, 1);
  const bilingual = renderToStaticMarkup(createElement(Content, { ...props,
    result: imageSentence({sourceText:"我们成功登顶了。",translation:"We made it to the top.",targetLanguage:"en"}),
  }));
  assert.equal(bilingual.match(/class="tool speech"/g)?.length, 2);
  assert.match(open,/识别原文.*role="button".*made.*拖选查短语.*复制原文.*收起/);
  const text = renderToStaticMarkup(createElement(Content, {...props,imageResult:false,back:()=>{}}));
  assert.match(text,/原文.*made.*整句/);
  assert.doesNotMatch(text,/识别原文/);
});

function imageCard(blocks, overrides = {}) {
  const translation = blocks.map(b => b.text || b.rows.map(cells => cells.join("\t")).join("\n")).join("\n\n");
  const result = imageSentence({ sourceText:"Opening the guide...", translation, blocks, targetLanguage:"zh-Hans" });
  const html = renderToStaticMarkup(createElement(Content, {
    result, expanded:false, lookup:()=>{}, toggle:()=>{}, toggleBlock:()=>{}, imageResult:true, ...overrides,
  }));
  return { html, result };
}

test("图文预览先读标题和正文，配图、次要信息与原文可以独立展开", async () => {
  const {readingActions} = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  const {readingCandidate} = await vite.ssrLoadModule("/src/explanationViewModel.ts");
  const blocks = [
    {type:"meta", text:"X 文章"}, {type:"title", text:"如何构建任务调度器"},
    {type:"paragraph", text:"让两个进程同时执行任务时……"},
    {type:"figure", text:"调度器\n工作进程\n调度器 → 工作进程 · 分配"},
    {type:"aside", text:"转发\n点赞"},
  ];
  const {html, result} = imageCard(blocks);
  assert.match(html, /image-meta.*X 文章.*<h2>如何构建任务调度器<\/h2>.*<p>让两个进程同时执行任务时……<\/p>/);
  assert.match(html, /示意图文字.*3 项.*附加信息.*2 项.*复制完整译文.*识别原文/);
  assert.match(html, /image-hint">调度器 · 工作进程<.*image-hint">转发 · 点赞</);
  assert.doesNotMatch(html, /image-diagram|工作进程 · 分配|Opening|复制原文/);
  assert.equal(readingCandidate(result,false),true);
  assert.ok(readingActions(result).output.includes("调度器 → 工作进程 · 分配"));
  assert.ok(readingActions(result).output.endsWith("转发\n点赞"));
  const figure = imageCard(blocks,{openBlocks:[3],reading:true}).html;
  assert.match(figure, /aria-expanded="true".*示意图文字.*工作进程.*<span>→<\/span>/);
  assert.doesNotMatch(figure,/<p>转发|Opening|拖选查短语/);
  const source = imageCard(blocks,{expanded:true,openBlocks:[4]}).html;
  assert.match(source,/转发[\s\S]*点赞.*识别原文.*Opening.*复制原文.*收起/);
  assert.doesNotMatch(source,/image-diagram|工作进程 · 分配/);

});

test("流程图、菜单和表格直接展示，保留方向、重复项、空格和安全文本", () => {
  const {html,result} = imageCard([
    {type:"heading",text:"文件"},{type:"menu",text:"关闭\n保存"},
    {type:"heading",text:"窗口"},{type:"menu",text:"关闭\n最小化"},
    {type:"diagram",text:"甲 ← 乙\n丙 ↔ 丁"},
    {type:"table",header:true,rows:[["名称","数量","价格"],["<script>","","0"]]},
    {type:"list",text:"打开\n确认"},
  ]);
  assert.equal(preferredAnchoredWidth(result),520);
  assert.match(html,/<h3>文件<\/h3>.*关闭.*保存.*<h3>窗口<\/h3>.*关闭.*最小化/);
  assert.match(html,/甲 <span>←<\/span> 乙.*丙 <span>↔<\/span> 丁/);
  assert.match(html,/<thead>.*<th scope="col">价格<\/th>.*<td>&lt;script&gt;<\/td><td><\/td><td>0<\/td>/);
  assert.match(html,/class="image-list"><li>打开<\/li><li>确认<\/li>/);
  assert.doesNotMatch(html,/示意图文字|<script>/);
  const plain = imageCard([{type:"table", rows:[["一","二"],["三","四"]]}]);
  assert.doesNotMatch(plain.html,/<thead>/);
});

test("长句和段落的译文始终使用同一排版，图钉和查词操作留在正文外", () => {
  for (const kind of ["sentence", "paragraph"]) {
    const result = { kind, sourceText: "An example sentence for reading. ".repeat(5),
      translation: "这是一组测试译文。".repeat(8), keyPoints: [{expression:"reading", meaning:"阅读"}] };
    const view = (expanded, reading, activity) => renderToStaticMarkup(createElement(Content, {
      result, expanded, reading, activity, lookup() {}, toggle() {}, pin: createElement("button", {className:"pin"}),
    }));
    const compact = view(false, false), full = view(true, true);
    assert.equal(full, view(true, false));
    assert.equal(compact.split("</p>")[0], full.split("</p>")[0]);
    for (const html of [compact, full]) {
      assert.match(html, /class="explanation passage".*class="result-body".*class="translation".*result-tools.*class="pin"/);
      assert.doesNotMatch(html, /reading-head|class="result-top"/);
    }
    assert.doesNotMatch(compact, /复制原文|关键表达/);
    assert.match(full, /复制原文.*关键表达.*reading-lookup.*收起/);
    assert.match(view(true, false, createElement("div", {}, "正在查词")), /class="pin".*正在查词/);
  }
});

test("超高的图片内容可切换阅读布局，短句与精简卡保持原样", async () => {
  const { readingCandidate } = await vite.ssrLoadModule("/src/explanationViewModel.ts");
  const { needsReadingLayout } = await vite.ssrLoadModule("/src/useOverlay.ts");
  const short = imageSentence({sourceText:"今日はいい天気です。", translation:"今天天气很好。"});
  const passage = imageSentence({ sourceText:"春になると花が咲きます。".repeat(16), translation:"春天到了，花开了。".repeat(16) });
  assert.equal(readingCandidate(short, true), false);
  assert.equal(readingCandidate(passage, false), false);
  assert.equal(readingCandidate({...passage,kind:"word"}, true), false);
  assert.equal(readingCandidate(passage, true), true);
  assert.equal(needsReadingLayout(true, 580, 579.5), false);
  assert.equal(needsReadingLayout(true, 680, 579.5), true);
  assert.equal(needsReadingLayout(true, 680, 750), false);
  assert.equal(needsReadingLayout(false, 680, 579.5), false);
  const props = {lookup: () => {}, toggle: () => {}, pin: createElement("button",{className:"pin"})};
  const compact = renderToStaticMarkup(createElement(Content,{...props,result:passage,reading:true,expanded:false}));
  assert.doesNotMatch(compact,/class="explanation reader"|原文.*春になると|复制原文/);
  const open = renderToStaticMarkup(createElement(Content,{...props,result:short,expanded:true}));
  assert.match(open,/今天天气很好。.*原文.*class="source-actions".*复制原文.*class="pin".*收起/);
  assert.doesNotMatch(open,/reading-head|reading-lookup/);
});

test("长文的图钉和查词栏在滚动区外，识别原文和译文各保留一处复制操作", async () => {
  const result = imageSentence({sourceText:"今日はいい天気です。".repeat(10),translation:"今天天气很好。".repeat(10),targetLanguage:"zh-Hans"});
  const props = {result, reading:true, expanded:true, lookup:()=>{}, toggle:()=>{}, pin:createElement("button",{className:"pin"})};
  const open = renderToStaticMarkup(createElement(Content,{...props,imageResult:true,back:()=>{}}));
  const [body,footer] = open.split('class="result-tools"');
  assert.match(body,/reading-head.*class="result-body".*reading-section.*识别原文.*复制原文.*class="source"/);
  assert.doesNotMatch(body,/class="pin"|source-actions|拖选查短语|复制译文/);
  assert.match(footer,/整句.*复制译文.*class="pin".*reading-lookup.*拖选查短语.*收起/);
  assert.equal(open.match(/class="tool speech"/g)?.length,1);
  const compact = renderToStaticMarkup(createElement(Content,{...props,imageResult:true,reading:false}));
  assert.equal(compact.match(/aria-label="复制原文"/g)?.length, 1);
  assert.match(compact,/拖选查短语.*复制原文.*复制译文/);
  const text = renderToStaticMarkup(createElement(Content,{...props,
    result:{...result,kind:"paragraph",summary:"保留概括。",keyPoints:[{expression:"天気",meaning:"天气"}]}}));
  assert.match(text,/原文.*关键表达.*天気.*概括.*保留概括。.*result-tools/);
  const { LookupAction } = await vite.ssrLoadModule("/src/components/ReadingTools.tsx");
  const selection = renderToStaticMarkup(createElement(LookupAction,{
    phrase:{term:"いい天気",start:3},text:result.sourceText,lookup:()=>{},
  }));
  assert.match(selection,/查词.*いい天気/);
  assert.doesNotMatch(selection,/拖选查短语/);
});

test("翻译后展开的原文保留可复制的纯文本，恶意内容不会作为 HTML 执行", () => {
  const result = imageSentence({sourceText:"<script>alert(1)</script>",translation:"示例"});
  const html = renderToStaticMarkup(createElement(Content, {result, lookup:()=>{}, imageResult:true, expanded:true}));
  assert.match(html,/识别原文.*&lt;.*复制原文/);
  assert.doesNotMatch(html,/<script>/);
});

test("查词保留技术标识、连字符，按点击位置提取同词所在句", () => {
  const text = "We went to the bank. They sat on the river bank.";
  assert.equal(lookupContext(text,"bank",text.lastIndexOf("bank")),"They sat on the river bank.");
  assert.equal(lookupContext(text,"river bank",text.indexOf("river")),"They sat on the river bank.");
  assert.equal(lookupContext("你好！我们去银行。","银行",6),"我们去银行。");
  assert.deepEqual(tokens("“round-trip。” .NET C++ C# HTTP/2 foo_bar don’t").map(w=>w.text),
    ["round-trip",".NET","C++","C#","HTTP/2","foo_bar","don’t"]);
});

test("拖选从两端补全整词，正反向一致，保留词间标点和原始位置", async () => {
  const { wholeWords } = await vite.ssrLoadModule("/src/reading.ts");
  function selection(text, from, to) {
    const bounds = wholeWords(tokens(text), from, to);
    return bounds && text.slice(bounds.start, bounds.end);
  }
  const text = "Portugal made the fatal mistake of moving.";
  assert.equal(selection(text, 4, 26), "Portugal made the fatal mistake");
  assert.equal(selection(text, 26, 4), "Portugal made the fatal mistake");
  assert.equal(selection(text, 2, 5), "Portugal");
  assert.equal(selection(text, 3, 3), undefined);
  assert.equal(selection(text, 8, 9), undefined);
  assert.equal(selection(text, 8, 14), "made");
  const mixed = "Use .NET, C++\nand HTTP/2. Don’t split café.";
  assert.equal(selection(mixed, 5, 22), ".NET, C++\nand HTTP/2");
  assert.equal(selection(mixed, 28, mixed.length), "Don’t split café");
  assert.equal(selection("GPT 6.3 was released", 1, 6), "GPT 6.3");
  assert.equal(selection("in 2020", 1, 5), "in 2020");
  const repeated = "A bank. The river bank.";
  const range = wholeWords(tokens(repeated), 19, 21);
  assert.equal(range.start, repeated.lastIndexOf("bank"));
  assert.equal(lookupContext(repeated, "bank", range.start), "The river bank.");
});

test("所有 UTF-16 拖选端点都只补全与选区重叠的词", async () => {
  const { wholeWords } = await vite.ssrLoadModule("/src/reading.ts");
  for (const text of ["", "  🐋…", " C++\t.NET, 3.14\ncafé!", "🐋東京の犬。犬和猫，한글 e\u0301"]) {
    const words = tokens(text);
    for (let from = 0; from <= text.length; from++) {
      for (let to = from; to <= text.length; to++) {
        const hits = words.filter(w => from < to && w.index < to && w.index + w.text.length > from);
        const first = hits[0], last = hits.at(-1);
        const expected = first && {
          first: words.indexOf(first), last: words.indexOf(last),
          start: first.index, end: last.index + last.text.length,
        };
        assert.deepEqual(wholeWords(words, from, to), expected);
        assert.deepEqual(wholeWords(words, to, from), expected);
      }
    }
  }
});

test("目标语言仅提供自动和中英日韩，切换本地设置时同步更新预览", async t => {
  const { readTargetLanguage, languages } = await vite.ssrLoadModule("/src/language.ts");
  const previous = globalThis.window;
  t.after(() => {
    if (previous) globalThis.window = previous;
    else delete globalThis.window;
  });
  let saved = null;
  globalThis.window = {localStorage: {getItem: key => key === "readray.desktop.targetLanguage" ? saved : null}};
  assert.deepEqual(Object.keys(languages),["auto","zh-Hans","en","ja","ko"]);
  for (const invalid of [null, "fr", "constructor", "__proto__"]) {
    saved = invalid;
    assert.equal(readTargetLanguage(), "auto");
  }
  for (const [code, preview] of [["auto","意外之喜"], ["zh-Hans","意外之喜"], ["en","a happy discovery"], ["ja","幸運な発見"], ["ko","뜻밖의 행운"]]) {
    saved = code;
    assert.equal(readTargetLanguage(), code);
    const html = renderToStaticMarkup(createElement(Settings));
    assert.match(html, /<label for="target-language">目标语言<\/label>/);
    assert.deepEqual(Array.from(html.matchAll(/<option [^>]*>([^<]+)<\/option>/g), match => match[1]),
      ["自动", "简体中文", "English", "日本語", "한국어"]);
    assert.ok(html.includes('value="' + code + '" selected=""'));
    assert.ok(html.includes(preview));
    assert.match(html, /单词.*长难句.*serendipity.*离线播放/s);
    assert.doesNotMatch(html, /未缓存时发送/);
  }
});

test("三种示例语言都有完整的单词和长句，切换译文不改变内置录音", async () => {
  const { previewExample } = await vite.ssrLoadModule("/src/components/previewExamples.ts");
  for (const language of ["en", "ja", "ko"]) {
    for (const kind of ["word", "sentence"]) {
      const file = kind + (language === "en" ? "" : "-" + language);
      const clipText = readFileSync(new URL("../src/assets/preview/" + file + ".txt", import.meta.url), "utf8").trim();
      const outputs = new Set();
      for (const target of ["zh-Hans", "en", "ja", "ko"]) {
        const { result, speech } = previewExample(language, kind, target);
        assert.equal(speech, clipText);
        assert.equal(result.targetLanguage, target);
        if (kind === "word") {
          assert.ok(result.phonetic && result.partOfSpeech && result.phrases.length &&
            result.nearMeanings.length && result.examples[0].en.includes(result.headword));
          outputs.add(result.basicMeanings[0]);
        } else {
          assert.ok(result.keyPoints.length && result.explanation);
          assert.notEqual(result.sourceText, result.translation);
          assert.equal(language === target ? result.translation : result.sourceText, speech);
          outputs.add(result.translation);
        }
        const props = { result, previewSpeech: speech, toggle: () => {}, pin:createElement("button", {className:"pin"}) };
        const html = renderToStaticMarkup(createElement(Content, props));
        assert.match(html, /result-tools.*离线播放.*复制译文.*class="pin".*tool opener/s);
        if (kind === "sentence") {
          const compact = renderToStaticMarkup(createElement(Content, { ...props, expanded: false }));
          for (const view of [compact, html]) {
            assert.ok(view.includes(result.sourceText) && view.includes(result.translation));
            assert.ok(view.indexOf(result.sourceText) < view.indexOf(result.translation));
            assert.doesNotMatch(view, /复制原文|preview-original-tools/);
            assert.match(view, /result-tools.*复制译文.*class="pin"/s);
          }
          assert.match(compact, /aria-expanded="false".*详细解析/s);
          assert.doesNotMatch(compact, /class="supplement"/);
          assert.ok(html.includes(result.keyPoints[0].expression) && html.includes(result.explanation));
        }
        assert.equal(html.match(/class="tool speech"/g)?.length, 1);
        assert.match(html, /离线播放/);
        assert.doesNotMatch(html, /未缓存时发送/);
      }
      assert.equal(outputs.size, 4);
    }
  }
});

test("日文片段、假名和韩文保留点词位置及原句，混排技术词不丢失", () => {
  const original = "庭に小さな犬がいます。犬とゲームをする。APIを呼ぶ。고양이가 좋아요.";
  const list = tokens(original);
  for (const {text,index} of list) assert.equal(original.slice(index,index+text.length),text);
  const dog = list.find(item => item.text === "犬");
  assert.ok(dog);
  assert.equal(lookupContext(original,dog.text,dog.index), "庭に小さな犬がいます。");
  assert.ok(list.some(item => item.text === "ゲーム"));
  assert.ok(list.some(item => item.text === "API"));
  assert.ok(list.some(item => item.text === "고양이가"));
  assert.ok(tokens("こんにちは").length);
  assert.ok(tokens("안녕하세요").length);
  const selected = "庭に小さな犬がいます。犬とゲームをする";
  assert.equal(lookupContext(original,selected,0), selected + "。");
});

test("大写英文单词按选中词形朗读，保留缩写、专名和标识符", async () => {
  const { readingActions } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  for (const [sourceText, headword, partOfSpeech, expected] of [
    ["MARKET", "market", "noun", "market"],
    ["MARKET", "MARKET", undefined, "market"],
    ["Market", "market", "noun", "market"],
    ["Market", "Market", "noun", "market"],
    ["CATS", "cat", "noun", "cats"],
    ["RAN", "run", "verb", "ran"],
    ["CPU", "CPU", "noun", "CPU"],
    ["API", "API", undefined, "API"],
    ["US", "US", undefined, "US"],
    ["HTTPS", "HTTPS", undefined, "HTTPS"],
    ["UNESCO", "UNESCO", "acronym", "UNESCO"],
    ["PORTUGAL", "Portugal", "proper noun", "Portugal"],
    ["Portugal", "Portugal", "proper noun", "Portugal"],
    ["TOKEN", "token", "identifier", "TOKEN"],
    ["ReadRay", "ReadRay", undefined, "ReadRay"],
    ["HTTP_2", "HTTP_2", undefined, "HTTP_2"],
  ]) {
    const word = mapExplanationCard({queryType: "word", sourceText, headword, partOfSpeech,
      learningTargetText: sourceText, basicMeanings: ["译义"], phrases: [], nearMeanings: [], examples: []});
    assert.deepEqual(readingActions(word), {output: "译义", speechText: expected}, sourceText);
    const html = renderToStaticMarkup(createElement(Content, {result: word, lookup: () => {}}));
    assert.ok(html.includes("<h1>" + headword + "</h1>"));
    assert.equal(html.match(/class="tool speech"/g)?.length, 1, sourceText);
  }
});

test("固定中文目标沿用全大写词头时，按词性和例句区分短词与缩写", async () => {
  const { readingActions } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  for (const [text, partOfSpeech, en, expected] of [
    ["WORK", "verb", "", "work"],
    ["GOOD", "形容词", "", "good"],
    ["DOG", "noun", "I have a dog.", "dog"],
    ["CPU", "noun", "Check the CPU.", "CPU"],
    ["API", "noun", "Use the API for rapid lookups.", "API"],
    ["ASCII", "缩写", "", "ASCII"],
  ]) {
    const word = {kind: "word", targetLanguage: "zh-Hans", sourceText: text, headword: text,
      learningTargetText: text, partOfSpeech, basicMeanings: ["译义"], examples: en ? [{en}] : []};
    assert.equal(readingActions(word).speechText, expected, text);
  }
});

test("朗读大小写调整不改译文、短语和完整原句", async () => {
  const { readingActions } = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  const word = {kind: "word", sourceText: "MARKET", learningTargetText: "MARKET", headword: "market",
    basicMeanings: ["市場"], targetLanguage: "ja", phrases: [], nearMeanings: [], examples: []};
  assert.deepEqual(readingActions(word), {output: "市場", speechText: "市場"});
  const en = {...word, targetLanguage: "zh-Hans", sourceSentence: "The MARKET opens at dawn."};
  const html = renderToStaticMarkup(createElement(Content, {result: en, lookup: () => {}}));
  assert.equal(html.match(/class="tool speech"/g)?.length, 2);
  assert.equal(readingActions({...word, kind: "phrase", targetLanguage: "zh-Hans", learningTargetText: "OPEN MARKET"}).speechText, "OPEN MARKET");
  assert.equal(readingActions({kind: "sentence", sourceText: en.sourceSentence, translation: "市场黎明开市。"}).speechText, en.sourceSentence);
});

test("非拉丁文字的复制和朗读遵循本次翻译方向", async () => {
  const {readingActions} = await vite.ssrLoadModule("/src/components/ExplanationResultContent.tsx");
  const word = {kind:"word",sourceText:"犬",learningTargetText:"犬",basicMeanings:["狗"],targetLanguage:"zh-Hans"};
  assert.deepEqual(readingActions(word),{output:"狗",speechText:"犬"});
  assert.deepEqual(readingActions({...word, targetLanguage:"ko",basicMeanings:["개"]}),{output:"개",speechText:"개"});
  assert.deepEqual(readingActions({...word,sourceText:"狗",learningTargetText:"dog",targetLanguage:"en",reverse:true}),
    {output:"dog",speechText:"dog"});
  const image = imageSentence({sourceText:"개를 좋아해요.",translation:"我喜欢狗。",targetLanguage:"zh-Hans"});
  assert.deepEqual(readingActions(image),{output:"我喜欢狗。",speechText:"개를 좋아해요."});
  const phrase = {kind:"phrase",sourceText:"一只狗",learningTargetText:"一只狗",basicMeaning:"犬一匹",targetLanguage:"ja"};
  assert.deepEqual(readingActions(phrase),{output:"犬一匹",speechText:"犬一匹"});
});

test("图片尺寸和输入格式在请求前拒绝异常值", async () => {
  assert.equal(sizeError(3840,2160),"");
  assert.ok(sizeError(1,30));
  assert.ok(sizeError(8193,20));
  assert.ok(sizeError(4000,4000));
  await assert.rejects(fromFile({type:"image/svg+xml",size:99}), /PNG/);
  await assert.rejects(fromFile({type:"image/png",size:12*1024*1024+1}), /12 MiB/);
});

test("粘贴只读取本次动作的纯文本，忽略 HTML，不写剪贴板", async () => {
  const calls = [];
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,"navigator");
  Object.defineProperty(globalThis,"navigator",{configurable:true, value:{clipboard:{
    read:async()=>{calls.push("read"); return [{types:["text/html","text/plain"],getType:async type=>{
      calls.push(type); return new Blob(["plain text"]);
    }}];},
    writeText:()=>calls.push("write"),
  }}});
  try {
    assert.equal(await readPaste(),"plain text");
    assert.deepEqual(calls,["read","text/plain"]);
  } finally {
    if (descriptor) Object.defineProperty(globalThis,"navigator",descriptor);
    else delete globalThis.navigator;
  }
});

test("首次连接总是静音播放开场，播放时可跳过且表单不可交互", async () => {
  const { default: Onboarding } = await vite.ssrLoadModule("/src/components/Onboarding.tsx");
  const opening = renderToStaticMarkup(createElement(Onboarding));
  assert.match(opening, /<video[^>]+first-light\.mp4/);
  assert.match(opening, /<video[^>]+autoplay[^>]+muted/i);
  assert.match(opening, /跳过开场动画/);
  assert.match(opening, /<section[^>]+inert/);
});

test("首次连接默认隐藏密钥，可获取密钥或稍后配置，验证时禁止再次操作", async () => {
  const { default: Onboarding } = await vite.ssrLoadModule("/src/components/Onboarding.tsx");
  const render = (busy, error = "") => renderToStaticMarkup(createElement(Onboarding, { busy, error }));
  const html = render(false);
  assert.match(html, /连接 DeepSeek/);
  assert.match(html, /type="password".*autoComplete="off"/i);
  assert.match(html, /显示密钥.*开始使用.*获取密钥.*稍后配置/);
  assert.doesNotMatch(render(true).split("<form")[1], /<button(?![^>]*disabled)/);
  assert.match(render(false, "验证失败"), /role="alert">验证失败/);
});

test("设置含实时卡片、减少动态效果、截图绑定和上传告知", () => {
  const html = renderToStaticMarkup(createElement(Settings));
  assert.doesNotMatch(html, /更改快捷键/);
  assert.match(html,/截图快捷键/);
  assert.match(html,/DeepSeek.*预览确认后发送/);
  assert.match(html,/实时预览.*serendipity.*详细释义.*减少动态效果/);
  assert.equal(preferredAnchoredWidth({kind:"word"}),344);
});

test("关于入口保留托盘提示，打开前不显示版本和更新按钮", () => {
  const footer = renderToStaticMarkup(createElement(Settings)).split("<footer>")[1];
  assert.match(footer, /aria-label="关于 ReadRay".*aria-expanded="false".*关闭设置后，ReadRay 仍在系统托盘运行/);
  assert.doesNotMatch(footer, /检查更新|立即更新|重启并更新/);
});

test("关于浮层按更新状态切换按钮，更新说明仅按文本渲染", async () => {
  const { AboutPanel } = await vite.ssrLoadModule("/src/components/About.tsx");
  const render = state => renderToStaticMarkup(createElement(AboutPanel, {
    state: { current: "1.2.3", canInstall: true, ...state }, run: () => {},
  }));
  assert.match(render({ phase: "idle" }), /ReadRay.*v1\.2\.3.*检查更新/);
  assert.match(render({ phase: "current" }), /disabled="".*已是最新版本/);
  assert.match(render({ phase: "checking" }), /disabled="".*正在检查/);
  const release = { version: "1.3.0", phase: "available" };
  const offered = render({ ...release, notes: "<img src=x>" });
  assert.match(offered, /新版本 v1\.3\.0.*aria-expanded="false".*更新内容.*&lt;img src=x&gt;.*立即更新/);
  assert.doesNotMatch(offered, /<img|重启并更新/);
  assert.doesNotMatch(render(release), /更新内容/);
  assert.match(render({ ...release, canInstall: false }), /前往发布页/);
  assert.match(render({ ...release, error: "网络异常" }), /role="alert".*网络异常.*重试下载/);
  const transfer = { ...release, phase: "downloading" };
  assert.match(render({ ...transfer, progress: 38 }), /disabled="".*<progress.*value="38".*正在下载 38%/);
  assert.doesNotMatch(render(transfer), /%|重启并更新/);
  assert.match(render({ ...release, phase: "ready" }), /重启并更新/);
  assert.match(render({ ...release, phase: "installing" }), /disabled="".*正在启动安装程序/);
});

test("自动框按窗口层级选择可见面板，跨屏预选裁到光标所在屏幕", async () => {
  const { hoverArea } = await vite.ssrLoadModule("/src/captureArea.ts");
  const left = {x:-1920,y:0,width:1920,height:1080}, right = {x:0,y:0,width:3840,height:2160};
  const bounds = {x:-150,y:50,width:1000,height:600};
  const panel = {x:180,y:80,width:280,height:140};
  const layout = {monitors:[left,right], targets:[{bounds, panels:[panel]}, {bounds:right, panels:[]}]};
  assert.deepEqual(hoverArea(layout, {x:180,y:90}), panel);
  assert.deepEqual(hoverArea(layout, {x:-110,y:300}), {...bounds,width:150});
  assert.deepEqual(hoverArea(layout, {x:0,y:300}), {...bounds,x:0,width:850});
  assert.deepEqual(hoverArea(layout, {x:850,y:300}), right);
  assert.equal(hoverArea(layout, {x:-110,y:1200}), undefined);
});

test("后台补充控件后按面积命中，指针移出时回到面板，遮挡窗口不可穿透", async () => {
  const { hoverArea, addElements } = await vite.ssrLoadModule("/src/captureArea.ts");
  const screen = {x:0,y:0,width:1920,height:1080};
  const pane = {x:30,y:100,width:720,height:500};
  const button = {x:80,y:150,width:80,height:24};
  const card = {x:50,y:120,width:300,height:180};
  const front = {bounds:{...screen,width:800}, panels:[pane]};
  const layout = {monitors:[screen],targets:[front,{bounds:screen,panels:[{...button,width:30}]}]};
  const p = {x:100,y:160};
  const pressed = hoverArea(layout,p);
  assert.deepEqual(pressed,pane);
  addElements(front,[card,button,screen]);
  assert.deepEqual(hoverArea(layout,p),button);
  assert.deepEqual(hoverArea(layout,{x:160,y:160}),card);
  assert.deepEqual(hoverArea(layout,{x:360,y:160}),pane);
  assert.deepEqual(pressed,pane);
});

test("3 像素框线贴边时留在当前屏幕，跨屏拖选的原始范围不变", async () => {
  const { frameArea, capturePoints } = await vite.ssrLoadModule("/src/captureArea.ts");
  const desktop = {x:-1920,y:0,width:5760,height:2160};
  const right = {x:0,y:0,width:3840,height:2160};
  assert.deepEqual(frameArea(right,right,desktop),right);
  const edge = {x:0,y:100,width:200,height:60};
  assert.deepEqual(frameArea(edge,right,desktop),{x:0,y:97,width:203,height:66});
  const across = {...edge,x:-100};
  assert.deepEqual(frameArea(across,right,desktop),{x:-103,y:97,width:206,height:66});
  assert.deepEqual(capturePoints(desktop,across),[1820/5760,100/2160,2020/5760,160/2160]);
});

test("正反拖选按物理像素取整，提示尺寸与提交的两个端点一致", async () => {
  const { screenPoint, dragArea, capturePoints } = await vite.ssrLoadModule("/src/captureArea.ts");
  const desktop = {x:-1920, y:0, width:5760, height:2160};
  const a = screenPoint(desktop, 101, 71, 3840, 1440);
  const b = screenPoint(desktop, 1402, 122, 3840, 1440);
  assert.deepEqual(a, {x:-1768, y:107});
  const area = dragArea(b, a);
  assert.deepEqual(area, {...a, width:1951, height:76});
  assert.deepEqual(area, dragArea(a,b));
  assert.deepEqual(capturePoints(desktop,area).map((v,i) => Math.round(v * (i%2 ? 2160 : 5760))),
    [152,107,2103,183]);
  assert.deepEqual(screenPoint(desktop,-4,1800,3840,1440), {x:-1920, y:2160});
});

test("直接翻译只对明确启用的手动框选生效，临时预览不发送", async () => {
  const {directCaptureEnabled, saveDirectCapture, shouldTranslateCapture} = await vite.ssrLoadModule("/src/reading.ts");
  const store = new Map();
  const previous = globalThis.window;
  globalThis.window = {localStorage: {getItem: key => store.get(key), setItem: (key,value) => store.set(key,value)}};
  try {
    assert.equal(directCaptureEnabled(),false);
    assert.equal(shouldTranslateCapture("direct"),false);
    assert.equal(shouldTranslateCapture("confirmed"),true);
    saveDirectCapture(true);
    assert.equal(shouldTranslateCapture("direct"),true);
    assert.equal(shouldTranslateCapture("preview"),false);
    saveDirectCapture(false);
    assert.equal(shouldTranslateCapture("direct"),false);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("朗读只由点击触发，正常播放后关闭，取消和迟到的数据不会再次发声", async t => {
  const { playSpeech } = await vite.ssrLoadModule("/src/speech.ts");
  const { Speak } = await vite.ssrLoadModule("/src/components/ReadingTools.tsx");
  const previousWindow = globalThis.window;
  const previousAudio = globalThis.AudioContext;
  globalThis.window = { crypto: globalThis.crypto };
  t.after(() => {
    clearMocks();
    if (previousWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
    if (previousAudio) globalThis.AudioContext = previousAudio;
    else delete globalThis.AudioContext;
  });
  let closed = 0;
  const starts = [];
  const samples = [];
  globalThis.AudioContext = class {
    currentTime = 0;
    async resume() {}
    async close() { closed++; }
    createBuffer(channels, length, rate) {
      assert.equal(channels, 1);
      assert.equal(rate, 24000);
      const data = new Float32Array(length);
      samples.push(data);
      return { duration: length / rate, getChannelData: () => data };
    }
    createBufferSource() {
      return { connect() {}, disconnect() {}, start() { starts.push(this); } };
    }
  };
  const calls = [];
  const frames = [new Uint8Array([0,128,0,0,255,127]).buffer, new ArrayBuffer(0)];
  mockWindows("overlay");
  mockIPC((cmd, args) => {
    calls.push({ cmd, ...args });
    if (cmd === "speech_frame") return frames.shift();
  }, { shouldMockEvents: true });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const states = [];
  const update = state => states.push(state);
  const html = renderToStaticMarkup(createElement(Speak, { text: "you" }));
  assert.match(html, /海星女声.*DeepSeek TTS/);
  assert.deepEqual(calls, []);
  playSpeech("you", update);
  await flush();
  assert.deepEqual(states, ["loading", "playing"]);
  assert.deepEqual([...samples[0]], [-1, 0, 32767 / 32768]);
  assert.equal(starts.length, 1);
  starts[0].onended();
  assert.equal(states.at(-1), "idle");
  assert.equal(closed, 1);
  assert.deepEqual(calls.map(c => c.cmd), ["begin_speech", "speech_frame", "speech_frame", "stop_speech"]);
  assert.equal(calls[0].text, "you");
  assert.equal(calls[0].token, calls.at(-1).token);

  let deliver;
  frames.push(new Promise(resolve => { deliver = resolve; }));
  const cancel = playSpeech("where are you", update);
  await flush();
  assert.equal(states.at(-1), "loading");
  cancel();
  deliver(new ArrayBuffer(24));
  await flush();
  assert.equal(starts.length, 1);
  assert.equal(closed, 2);
  assert.equal(states.at(-1), "idle");
  assert.deepEqual(calls.slice(4).map(c => c.cmd), ["begin_speech", "speech_frame", "stop_speech"]);

  frames.push(Promise.resolve().then(() => { throw "语音服务暂不可用。"; }));
  playSpeech("who are you", update);
  await flush();
  assert.equal(states.at(-1), "error");
  assert.equal(starts.length, 1);
  assert.equal(closed, 3);
  assert.deepEqual(calls.slice(7).map(c => c.cmd), ["begin_speech", "speech_frame", "stop_speech"]);
});

const { Requests, Tickets, waitLabel, retryLabel, needsSettings } = await vite.ssrLoadModule("/src/interaction.ts");

test("一次快捷键只展示一个最终界面，晚到的结果不能替换工具栏或恢复已关闭的窗口", () => {
  const queue = new Tickets();
  assert.ok(queue.accept({id:1,entry:"tools"}));
  assert.ok(!queue.accept({id:1,entry:"tools"}));
  assert.ok(!queue.accept({id:1,entry:"selection"}));
  assert.ok(queue.accept({id:3,entry:"selection"}));
  assert.ok(!queue.accept({id:2,entry:"tools"}));
  queue.hide(1);
  assert.ok(!queue.accept({id:3,entry:"tools"}));
  queue.hide(4);
  assert.ok(!queue.accept({id:4,entry:"tools"}));
  assert.ok(queue.accept({id:5,entry:"tools"}));
  queue.hide(5);
  assert.ok(!queue.accept({id:5,entry:"selection"}));
});

test("图片操作去重、取消和重试相互隔离，计时器不会取消新请求", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const requests = new Requests();
  const job = {kind:"image", picture:{data:"synthetic"}};
  const expired = [];
  const timeout = n => expired.push(n);
  const first = requests.start(job,timeout);
  assert.equal(requests.start({...job},timeout), undefined);
  t.mock.timers.tick(5000);
  const cancelled = requests.next();
  assert.ok(cancelled > first && !requests.current(first));
  const retry = requests.start(job,timeout);
  requests.finish(first);
  t.mock.timers.tick(37_999);
  assert.deepEqual(expired,[]);
  t.mock.timers.tick(1);
  assert.deepEqual(expired,[retry+1]);
  assert.ok(!requests.current(retry));
  const other = requests.start({...job,picture:{data:"second"}},timeout);
  requests.finish(other);
  t.mock.timers.tick(60_000);
  assert.deepEqual(expired,[retry+1]);
});

test("连续查词只接受最后一次结果，同一词的新语境可立即替换旧请求", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const requests = new Requests();
  const events = [];
  const job = {kind:"text",query:"bank",context:"river bank"};
  let deliver;
  const old = new Promise(resolve => {deliver = resolve;});
  async function submit(job, response) {
    const n = requests.start(job, () => events.push("timeout"));
    if (!n) return;
    try {
      const value = await response;
      if (requests.current(n)) events.push(value);
    } finally {requests.finish(n);}
  }
  const first = submit(job,old);
  await submit(job,"重复点击");
  await submit({...job,context:"my bank"},"银行");
  deliver("河岸");
  await first;
  t.mock.timers.tick(13_000);
  assert.deepEqual(events,["银行"]);
  const n = requests.start(job,() => events.push("timeout"));
  t.mock.timers.tick(13_000);
  assert.ok(!requests.current(n));
  assert.deepEqual(events,["银行","timeout"]);
});

test("固定卡在查词期间修改目标语言，重新点击同一词会使用新语言", () => {
  const requests = new Requests();
  const job = {kind:"text",query:"犬",context:"犬を飼っています。"};
  const first = requests.start(job,assert.fail,"zh-Hans");
  assert.equal(requests.start(job,assert.fail,"zh-Hans"),undefined);
  const second = requests.start(job,assert.fail,"ko");
  assert.ok(second > first && !requests.current(first));
  requests.finish(second);
});

test("查词中保留原文和图钉，等待与重试文案说明将要执行的操作", () => {
  const result = imageSentence({sourceText:"They sat on the bank.",translation:"他们坐在岸边。"});
  const html = renderToStaticMarkup(createElement(Content, {
    result, lookup:()=>{}, expanded:true, reading:true, imageResult:true,
    pin:createElement("button",{className:"pin"}), activity:createElement("div",{role:"status"},"正在查词"),
  }));
  assert.match(html,/他们坐在岸边。.*识别原文.*bank.*lookup-tools.*class="pin".*正在查词/);
  assert.doesNotMatch(html,/class="result-tools"/);
  for (const [job,label,retry] of [
    [{kind:"image"},"识图翻译中","重译图片"],
    [{kind:"text",query:"apple"},"正在翻译","重新翻译"],
    [{kind:"text",query:"bank",context:"river bank"},"正在查词","重新查词"],
  ]) {
    assert.equal(waitLabel(job),label);
    assert.equal(retryLabel(job),retry);
  }
  assert.ok(needsSettings("API Key 无效"));
  assert.ok(!needsSettings("网络连接出现问题，请检查网络后重试。"));
});

test("折叠预览仅显示现有的短标签，去重且不虚构图中关系", async () => {
  const {previewLabels} = await vite.ssrLoadModule("/src/components/ImageTranslation.tsx");
  assert.equal(previewLabels(["编排器","编排器 → worker","Claude Code","Codex","other"]), "编排器 · Claude Code · Codex");
  assert.equal(previewLabels(["x".repeat(25)]), "");
  assert.equal(previewLabels([]),"");
  const {html} = imageCard([{type:"paragraph",text:"正文"},{type:"figure",text:"<script>"}]);
  assert.match(html,/image-hint">&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
});

test("语音停滞时释放资源，超时后抵达的帧不能开始播放", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const {playSpeech} = await vite.ssrLoadModule("/src/speech.ts");
  const saved = {window:globalThis.window, AudioContext:globalThis.AudioContext};
  globalThis.window = { crypto: globalThis.crypto };
  let closed = 0, delivered = 0, resolveFrame;
  const frame = new Promise(resolve => {resolveFrame = resolve;});
  globalThis.AudioContext = class {
    currentTime = 0;
    async resume() {}
    async close() { closed++; }
    createBuffer() { delivered++; }
  };
  t.after(() => {
    clearMocks();
    for (const [key,value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  });
  const calls = [], states = [];
  mockWindows("overlay");
  mockIPC(cmd => {
    calls.push(cmd);
    if (cmd === "speech_frame") return frame;
  },{shouldMockEvents:true});
  playSpeech("synthetic", (status,message) => states.push({status,message}));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(15_000);
  resolveFrame(new ArrayBuffer(24));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states.map(s=>s.status),["loading","error"]);
  assert.match(states.at(-1).message,/超时/);
  assert.equal(closed,1);
  assert.equal(delivered,0);
  assert.deepEqual(calls,["begin_speech","speech_frame","stop_speech"]);
});
