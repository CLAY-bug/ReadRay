// Windows Shell 的 ICO 可以直接封装多档 PNG，不需要把小图放大或重新编码。
fn shortcut_icon(name: &str, sizes: &[u32]) -> Vec<u8> {
    let large = format!("../public/branding/paper-ray-{name}.png");
    println!("cargo:rerun-if-changed={large}");
    let count = sizes.len() + 1;
    let mut ico = vec![0, 0, 1, 0, count as u8, 0];
    let mut offset = 6 + 16 * count;
    let mut images = Vec::new();
    for size in sizes.iter().copied().chain([256]) {
        let path = if size == 256 {
            large.clone()
        } else {
            format!("../assets/branding/windows/{name}/{size}.png")
        };
        let png = std::fs::read(&path).unwrap_or_else(|err| panic!("{path}: {err}"));
        // ICO 目录中 0 表示 256 像素。
        ico.extend_from_slice(&[size as u8, size as u8, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
        ico.extend_from_slice(&(offset as u32).to_le_bytes());
        offset += png.len();
        images.extend_from_slice(&png);
    }
    ico.extend(images);
    ico
}

fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    // include_image! 需要字面量路径。按尺寸升序嵌入原图直接生成的各档 PNG。
    println!("cargo:rerun-if-changed=../assets/branding/windows");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let mut icons = String::new();
    let mut windows = tauri_build::WindowsAttributes::new();
    // Tauri 的主图标固定为 32512。其余 ID 比它大且保持不变，升级后旧快捷方式仍可用。
    for (name, id) in [
        ("paper", 32512),
        ("blue", 32513),
        ("vermilion", 32514),
        ("moon", 32515),
        ("reader", 32516),
    ] {
        let sizes = [16, 20, 24, 32, 40, 48, 64, 96];
        icons.push_str(&format!(
            "const {}: [Image<'static>; {}] = [",
            name.to_uppercase(),
            sizes.len()
        ));
        for size in sizes {
            icons.push_str(&format!(
                "tauri::include_image!(\"../assets/branding/windows/{name}/{size}.png\"),"
            ));
        }
        icons.push_str("];\n");
        icons.push_str(&format!(
            "#[cfg(windows)] const {}_RESOURCE: i32 = -{id};\n",
            name.to_uppercase()
        ));
        if name != "paper" && std::env::var_os("CARGO_CFG_WINDOWS").is_some() {
            let path = out.join(format!("{name}.ico"));
            std::fs::write(&path, shortcut_icon(name, &sizes)).unwrap();
            let file = path.to_string_lossy().replace('\\', "/");
            windows = windows.append_rc_content(format!("{id} ICON \"{file}\"\n"));
        }
    }
    std::fs::write(out.join("app_icons.rs"), icons).unwrap();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("无法构建 ReadRay 资源");
}
