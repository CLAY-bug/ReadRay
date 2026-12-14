# ReadRay 图标资产

- `readray-icon-concept-v1.png` 保留旧版 R 图标的设计稿，仅供存档。
- `readray-icon-master.png` 是纸鳐精修稿的 1254 × 1254 透明 PNG 原图。所有尺寸都从这张母版生成。
- `public/branding/readray-startup-icon.png` 是设置页、浮窗和网页标签共用的 256 × 256 图标。

生成命令：

```powershell
$output = Join-Path $env:TEMP ('ReadRay-icons-' + [guid]::NewGuid())
& 'D:\Application\nvm\nodejs\pnpm.cmd' tauri icon .\assets\branding\readray-icon-master.png --output $output
if ($LASTEXITCODE -ne 0) { throw '图标生成失败' }
git ls-files src-tauri/icons | ForEach-Object {
    Copy-Item -LiteralPath (Join-Path $output (Split-Path -Leaf $_)) -Destination $_
}
Copy-Item -LiteralPath .\src-tauri\icons\128x128@2x.png -Destination .\public\branding\readray-startup-icon.png
```

不要直接编辑 `src-tauri/icons/` 中的派生文件；需要调整图标时先更新母版，再重新生成。
