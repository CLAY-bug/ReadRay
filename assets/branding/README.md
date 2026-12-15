# ReadRay 图标资产

- `readray-icon-concept-v1.png` 保留旧版 R 图标的设计稿，仅供存档。
- `readray-icon-master.png` 是默认纸鳐。蓝印、朱笺、捧月和小书迷的母版分别是 `paper-ray-blue.png`、`paper-ray-vermilion.png`、`paper-ray-moon.png` 和 `paper-ray-reader.png`。五张母版均为 1254 × 1254 透明 PNG，保留在仓库中，不直接打包。
- `public/branding/` 提供 256 × 256 PNG，供设置页、浮窗和网页标签使用。
- `assets/branding/windows/<id>/` 提供从各母版直接生成的多档 PNG。Windows 运行时根据托盘和窗口所需的物理像素选择尺寸。可执行文件和安装包仍使用默认纸鳐。
- 用户选择单独保存在应用配置目录的 `app-icon.json`，与外观主题无关。
- `src-tauri/build.rs` 将其余四款图标的 16 至 96 像素 PNG 和 256 像素 PNG 封装为多尺寸 ICO，随程序一起嵌入。纸鳐使用 Tauri 主图标资源 32512，蓝印、朱笺、捧月、小书迷依次使用 32513 至 32516。已有快捷方式按这些编号引用图标，更新时请保留编号。
- Windows 版在启动和切换图标时同步当前用户的桌面、开始菜单程序目录及其 `ReadRay Focus` 子目录、快速启动和任务栏固定目录。只更新文件名包含 `ReadRay` 且指向当前程序的 `.lnk`，保留启动参数。应用不会自动创建或重新固定快捷方式。已固定的入口沿用原来的任务栏分组，Windows 可能延迟刷新图标。

在项目根目录重新生成默认图标和五套运行时资源。

```powershell
$output = Join-Path $env:TEMP ('ReadRay-icons-' + [guid]::NewGuid())
& 'D:\Application\nvm\nodejs\pnpm.cmd' tauri icon .\assets\branding\readray-icon-master.png --output $output
if ($LASTEXITCODE -ne 0) { throw '图标生成失败' }
git ls-files src-tauri/icons | ForEach-Object {
    Copy-Item -LiteralPath (Join-Path $output (Split-Path -Leaf $_)) -Destination $_
}
foreach ($id in 'paper', 'blue', 'vermilion', 'moon', 'reader') {
    $master = if ($id -eq 'paper') { 'readray-icon-master' } else { "paper-ray-$id" }
    $web = if ($id -eq 'paper') { 'readray-startup-icon' } else { "paper-ray-$id" }
    $dest = New-Item -ItemType Directory -Force -Path ".\assets\branding\windows\$id"
    & 'D:\Application\nvm\nodejs\pnpm.cmd' tauri icon ".\assets\branding\$master.png" --output "$output\$id" -p 16 -p 20 -p 24 -p 32 -p 40 -p 48 -p 64 -p 96 -p 256
    if ($LASTEXITCODE -ne 0) { throw "图标生成失败 $id" }
    foreach ($size in 16, 20, 24, 32, 40, 48, 64, 96) {
        Copy-Item -LiteralPath "$output\$id\${size}x${size}.png" -Destination (Join-Path $dest.FullName "$size.png")
    }
    Copy-Item -LiteralPath "$output\$id\256x256.png" -Destination ".\public\branding\$web.png"
}
```

不要直接编辑 `src-tauri/icons/` 中的派生文件；需要调整图标时先更新母版，再重新生成。
