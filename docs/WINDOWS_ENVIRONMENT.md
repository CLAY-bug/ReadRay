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

- 从 0.2.0 开始，应用标识为 `com.readray.desktop`。配置目录为 `%APPDATA%\com.readray.desktop`。凭据使用 `ReadRayDesktop/` 前缀。新版本不迁移 0.1.x 或开发版的数据。
- 开发构建可从项目根目录的 `.env` 读取 `DEEPSEEK_API_KEY` 与 `DEEPSEEK_MODEL`。系统凭据优先。清除后禁用环境密钥回退。

## Windows 安装和卸载

使用当前用户的 NSIS 安装包。`src-tauri/windows/installer.nsi` 基于 Tauri CLI 2.11.3 的 [安装模板](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.3/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi)，许可见同目录 `LICENSE-TAURI`。升级 CLI 时对照上游模板重新验证。自定义确认页和版本判断在 `readray.nsh`。打包时用已有的 `rustc` 编译 `cleanup.rs`，安装和卸载程序需要时才把它提取到临时目录。应用本身没有清理命令。

- 核对当前用户的卸载登记和磁盘上的主程序。没有安装旧版，或登记指向的本机固定磁盘上已不存在旧版程序时，直接进入正常安装流程。安装成功后写入新版登记，保留遗留的个人数据和凭据。上次清理中断且旧版已卸载的情况也按此处理。
- 确认安装了 0.1.x 且卸载程序存在时，手动安装和应用内更新（`/P /UPDATE`）都会显示「卸载并继续」。取消会保留原安装。无人值守的 `/S` 无权删除旧版。若旧版主程序仍在但卸载程序缺失，或无法安全核实路径，安装会停止。
- 确认后再次核对路径，同步运行旧版卸载程序，验证卸载成功后清理旧数据并安装新版。旧版文件范围为 `com.readray.app` 的 `readray.sqlite3`、关联日志和 `.main-window-state.json`。
- 从 0.2.0 起常规升级和修复保留数据。主动卸载时默认保留设置，勾选清理后才处理 `com.readray.desktop` 的 `shortcut.json`、`capture.json` 和 `app-icon.json`。
- 两种清理都只处理对应标识的 WebView2 用户目录 `EBWebView` 和对应的两项 Windows 凭据。应用根目录中的备份、其他文件和 `com.readray.focus` 保留。遇到重解析点或缓存目录里的 SQLite 备份时停止清理。

验收时使用隔离的 Windows 测试账户，分别测试全新安装、仅剩登记、0.1.x 取消和确认替换、应用内更新、旧版卸载失败、0.2.x 常规升级和两种卸载选择。用资源管理器双击验证用户实际看到的流程，并核对快捷方式、导出备份和凭据。请勿在个人账户上直接运行含真实标识的破坏性测试。

## 应用内更新

入口在设置窗口左下角。未写入验签公钥的构建仅支持手动检查，有新版时可前往项目发布页。配置公钥后，打开设置时自动检查，同一进程内间隔至少 12 小时，手动检查不受间隔限制。下载和验签由应用进程完成，关闭设置再打开可继续，退出应用会释放安装包。

0.2.0 沿用 v0.1.1 的 `plugins.updater.pubkey` 和更新地址，已启用 `bundle.createUpdaterArtifacts`。正式打包时须使用与原公钥匹配的私钥，按 [Tauri 更新签名说明](https://v2.tauri.app/plugin/updater/) 仅在打包环境中提供。禁止提交私钥或把它放入应用资源。0.1.0 用户需要手动安装。

发布到 `CLAY-bug/ReadRay` 时，将 x64 NSIS 的 `-setup.exe` 和 `latest.json` 放进同一个正式 Release。清单的 `version` 与安装包一致，`notes` 使用纯文本，`platforms.windows-x86_64.url` 使用该仓库的 HTTPS 版本固定下载地址（`/releases/download/<tag>/<文件名>.exe`），`signature` 填入对应 `.exe.sig` 文件内容。应用经 `/releases/latest/download/latest.json` 读取清单。发布前用两个签名测试版本验证完整升级和重启。

## 排查 `link.exe not found`

先用 `& $pnpm tauri info` 检查 MSVC 识别情况。普通终端找不到 `link` 或 `cl` 时，无需直接修改全局 `PATH`。下面的命令检查同一个 Visual Studio 实例是否同时安装了 x64/x86 编译工具和 Windows 11 SDK 26100。

```powershell
& 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe' `
  -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
  -requires Microsoft.VisualStudio.Component.Windows11SDK.26100 `
  -products *
```

如果使用其他 SDK 版本，请替换命令中的组件编号。缺少组件时，可在 Visual Studio Installer 中修改 Build Tools 安装并补齐组件。
