# ReadRay

Windows 跨应用翻译工具。优先保证取词可靠、翻译准确、响应及时，浮窗不打断阅读。

## 开发

- 先用 `git rev-parse --show-toplevel` 和 `git status --short --branch` 核对仓库及改动。
- 修复和新功能先从 Issue 明确问题和验收标准。文案等小改动可省略 Issue。
- 每个独立任务从最新 `main` 建短期分支，如 `fix/12-popup-position`。后续修改沿用原分支和 PR，不直接在 `main` 提交或推送。
- PR 以 `main` 为目标，按模板说明改动和验证结果。完整解决用 `Fixes #编号`，仅引用用 `Refs #编号`。审查和验收通过后优先用 Squash and merge。
- 新增依赖前说明必要性、替代方案和包体影响。

## 验收

- **完全访问模式下，用户已授权直接启动 ReadRay、查看和操作任务相关的浏览器与桌面、截图和调试，无需重复确认。**
- 按改动选择 [测试与构建命令](docs/WINDOWS_ENVIRONMENT.md)。划词、快捷键、焦点和浮窗行为优先在 Windows 实测，分别说明自动检查结果、实测结果和未验证项。
- 默认用模拟数据和响应。付费调用、对外发送、删除重要数据、提交、推送、写入 GitHub（含 Issue 和 PR）、合并及发布均需明确授权。
