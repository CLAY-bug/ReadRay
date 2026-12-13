# Windows 开发环境说明

本分支面向 Windows x64。需要 Node.js、pnpm、Rust stable MSVC、Visual Studio 2022 Build Tools、Windows SDK 与 WebView2。

## 安装与验证

在项目根目录执行。下方使用本机 pnpm 路径，其他环境可将 `$pnpm` 设为 `'pnpm.cmd'`。首次安装或依赖变化时执行 `install`，日常按改动选择检查。

```powershell
$pnpm = 'D:\Application\nvm\nodejs\pnpm.cmd'
& $pnpm install --frozen-lockfile
& $pnpm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
& $pnpm tauri build --debug --no-bundle --ci
```

最后一条命令包含 TypeScript 检查、Vite 构建和 Windows 可执行文件链接，不会启动应用或生成安装包。只检查前端可用 `& $pnpm build`。

## 启动与隔离

用 `& $pnpm tauri dev` 启动开发版。启动前检查现有 ReadRay 实例、Vite 端口 1420 和 Cargo 构建锁，避免中断正在使用的实例。仅运行 Vite 无法验证 Windows 取词、全局快捷键和凭据命令。

- 应用标识为 `com.readray.focus`。配置文件在 `%APPDATA%\com.readray.focus\shortcut.json`。凭据使用 `ReadRayFocus/` 前缀。
- 开发构建可从项目根目录的 `.env` 读取 `DEEPSEEK_API_KEY` 与 `DEEPSEEK_MODEL`。系统凭据优先。清除后禁用环境密钥回退。

## 排查 `link.exe not found`

先用 `& $pnpm tauri info` 检查 MSVC 识别情况。普通终端找不到 `link` 或 `cl` 时，无需直接修改全局 `PATH`。下面的命令检查同一个 Visual Studio 实例是否同时安装了 x64/x86 编译工具和 Windows 11 SDK 26100。

```powershell
& 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe' `
  -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
  -requires Microsoft.VisualStudio.Component.Windows11SDK.26100 `
  -products *
```

如果使用其他 SDK 版本，请替换命令中的组件编号。缺少组件时，可在 Visual Studio Installer 中修改 Build Tools 安装并补齐组件。
