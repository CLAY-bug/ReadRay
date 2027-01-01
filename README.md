<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/readray-dark.png">
    <img src="docs/images/readray.png" width="268" alt="ReadRay">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/CLAY-bug/ReadRay/releases/latest"><img src="https://img.shields.io/github/v/release/CLAY-bug/ReadRay?label=Release&amp;color=08776F" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/Windows-x64-2076C5" alt="Windows x64">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-08776F" alt="MIT 许可"></a>
</p>

<p align="center">
  <strong>读到哪，译到哪。</strong><br>
  一款开源的 Windows 跨应用翻译工具。<br>
  划词、截图或直接输入，译文就在原文旁。
</p>

<p align="center">
  <a href="https://github.com/CLAY-bug/ReadRay/releases/latest/download/ReadRay_x64-setup.exe"><img src="docs/images/download.svg" width="212" alt="下载 ReadRay Windows x64 版"></a>
</p>

<p align="center">
  <a href="https://readray.pages.dev/">官网</a> ·
  <a href="https://readray.pages.dev/#trial">在线体验</a> ·
  <a href="#快速上手">快速上手</a>
</p>

![ReadRay 青岚主题设置页，左侧可切换五种主题、目标语言和快捷键，右侧实时预览长难句的中英对照。](docs/images/settings.webp)

## 20 秒认识 ReadRay

https://github.com/user-attachments/assets/bfba23c3-25a9-4ed8-8dfd-64c798d26421

## 从单词到长难句

**划词查义**　先听 *serendipity* 的发音，再展开「详细释义」，看搭配、例句和它与 *coincidence* 的区别。

**长句解析**　选中整句，先看译文，再展开「原文」看句子结构。这里的 *Had we not …* 相当于 *If we had not …*。

<p align="center">
  <img src="docs/images/word.webp" width="390" alt="晴海主题的单词卡片，展示 serendipity 的音标、搭配、近义辨析和双语例句。">
  <img src="docs/images/sentence.webp" width="390" alt="晚照主题的长句卡片，展示湖边书店的译文、原文和语法解析，已选中 had gone to sleep。">
</p>

**卡内查词**　拖选 *had gone to sleep*，点「查词」就能看到「（小镇）早已沉睡」。按 <kbd>Esc</kbd> 回到整句。

## 选不中的字，框起来翻译

框选图片、扫描版 PDF 或视频画面里的文字，确认后就能看到译文。展开「识别原文」还可以复制文字。

![框选招牌上的 OPEN UNTIL MIDNIGHT，ReadRay 在下方显示「营业至午夜」。](docs/images/capture.webp)

## 快速上手

[下载 Windows x64 版](https://github.com/CLAY-bug/ReadRay/releases/latest/download/ReadRay_x64-setup.exe)，首次打开时填入自己的 [DeepSeek API Key](https://platform.deepseek.com/api_keys)，即可在中、英、日、韩之间互译。也可以[在线试用内置示例](https://readray.pages.dev/#trial)，无需密钥。

- **划词**　选中文字，双击 <kbd>左 Alt</kbd>。
- **截图**　按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>X</kbd>，拖动框选，或用滚轮切换识别范围后单击。松手后可拖动选框、拉伸边角。框外拖动或按住 <kbd>Shift</kbd> 拖动可重选。按 <kbd>Enter</kbd> 翻译，按 <kbd>Esc</kbd> 取消。
- **输入**　没选中文字时，双击 <kbd>左 Alt</kbd>，在弹出的工具栏中输入或粘贴。

<details>
<summary><strong>从 0.1.x 升级前请先备份。确认卸载会清除旧版数据和本机保存的密钥。</strong></summary>

请在旧版「设置 → 数据 → 备份」中点击「开始备份」，完成后再升级。

</details>

## 数据与隐私

- 翻译时，ReadRay 会将文字和必要的上下文发送给 DeepSeek。截图默认在确认时截取并发送选区内的当前画面。开启「手动框选后直接翻译」后，首次手动拖选会在松手时发送，框选时按一次空格可临时改为先确认。
- 朗读优先使用缓存。需要合成语音时，朗读文字会发送给 DeepSeek TTS，按字符计费。
- 在设置中填写的密钥由 Windows 凭据管理器保存。翻译和语音缓存在内存中，退出应用后清空。

---

<p align="center">
  <a href="https://github.com/CLAY-bug/ReadRay/issues">问题反馈</a> ·
  <a href="docs/WINDOWS_ENVIRONMENT.md">开发文档</a> ·
  <a href="LICENSE">MIT 许可</a>
</p>
