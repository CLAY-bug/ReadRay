use super::{target_bounds, Area};
use std::{
    collections::{HashSet, VecDeque},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, RECT},
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    },
    UI::{Accessibility::*, WindowsAndMessaging::EnumWindows},
};

impl Area {
    fn contains(self, [x, y]: [i32; 2]) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }

    fn clip(self, rect: RECT) -> Option<Self> {
        let x = rect.left.max(self.x);
        let y = rect.top.max(self.y);
        let width = rect.right.min(self.x + self.width).checked_sub(x)?;
        let height = rect.bottom.min(self.y + self.height).checked_sub(y)?;
        (width >= 16 && height >= 12).then_some(Self {
            x,
            y,
            width,
            height,
        })
    }
}

// ElementFromPoint 会命中全屏遮罩。重新核对指针下方的顶层窗口，避免读取已被遮住的窗口。
fn window_at(bounds: Area, point: [i32; 2], settings: Option<usize>) -> Option<HWND> {
    struct Hit {
        point: [i32; 2],
        settings: Option<usize>,
        window: Option<(HWND, Area)>,
    }
    unsafe extern "system" fn visit(hwnd: HWND, param: LPARAM) -> windows::core::BOOL {
        let hit = unsafe { &mut *(param.0 as *mut Hit) };
        if let Some(area) = target_bounds(hwnd, hit.settings).filter(|a| a.contains(hit.point)) {
            hit.window = Some((hwnd, area));
            return false.into();
        }
        true.into()
    }
    let mut hit = Hit {
        point,
        settings,
        window: None,
    };
    unsafe {
        let _ = EnumWindows(Some(visit), LPARAM(std::ptr::from_mut(&mut hit) as isize));
    }
    hit.window
        .filter(|(_, area)| *area == bounds)
        .map(|(hwnd, _)| hwnd)
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub(super) fn collect(
    bounds: Area,
    point: [i32; 2],
    settings: Option<usize>,
    active: impl Fn() -> bool,
) -> Vec<Area> {
    let Some(hwnd) = window_at(bounds, point, settings) else {
        return Vec::new();
    };
    if !active() || unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
        return Vec::new();
    }
    let _com = Apartment;
    unsafe { scan(hwnd, bounds, point, settings, active) }.unwrap_or_default()
}

// 按层批量取几何信息。只深入容器，按钮或菜单项内部的文字和图标共用一个框。
// 限制总时间和遍历量，避免浏览器长文档或失去响应的应用占用工作线程。
unsafe fn scan(
    hwnd: HWND,
    bounds: Area,
    point: [i32; 2],
    settings: Option<usize>,
    active: impl Fn() -> bool,
) -> windows::core::Result<Vec<Area>> {
    let until = Instant::now() + Duration::from_millis(350);
    let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
    uia.SetConnectionTimeout(200)?;
    uia.SetTransactionTimeout(200)?;
    let root = uia.ElementFromHandle(hwnd)?;
    let cache = uia.CreateCacheRequest()?;
    cache.AddProperty(UIA_BoundingRectanglePropertyId)?;
    cache.AddProperty(UIA_IsOffscreenPropertyId)?;
    cache.AddProperty(UIA_ControlTypePropertyId)?;
    let all = uia.CreateTrueCondition()?;
    let mut parents = VecDeque::from([(root, bounds)]);
    let mut seen = HashSet::new();
    let mut areas = Vec::new();
    let mut remaining = 1600;
    let mut empty_pane = false;
    let mut can_retry = true;
    for _ in 0..128 {
        // Chromium 等应用可能在首次访问后才挂载文档。只遇到空白大面板时，
        // 在同一时间和节点预算内从窗口根重取一次，旧节点可能已被替换。
        if parents.is_empty() && can_retry && empty_pane && active() && Instant::now() < until {
            can_retry = false;
            std::thread::sleep(Duration::from_millis(35));
            if !active() || Instant::now() >= until || target_bounds(hwnd, settings) != Some(bounds)
            {
                break;
            }
            let Ok(root) = uia.ElementFromHandle(hwnd) else {
                break;
            };
            parents.push_back((root, bounds));
        }
        let Some((parent, clip)) = parents.pop_front() else {
            break;
        };
        if remaining == 0 || Instant::now() >= until || !active() {
            break;
        }
        let Ok(children) = parent.FindAllBuildCache(TreeScope_Children, &all, &cache) else {
            continue;
        };
        let count = children.Length().unwrap_or(0).min(remaining);
        remaining -= count;
        if count == 0 && clip.width >= bounds.width / 2 && clip.height >= bounds.height / 2 {
            empty_pane = true;
        }
        for i in 0..count {
            let Ok(child) = children.GetElement(i) else {
                continue;
            };
            if child.CachedIsOffscreen().is_ok_and(|flag| flag.as_bool()) {
                continue;
            }
            let Ok(kind) = child.CachedControlType() else {
                continue;
            };
            if [
                UIA_ScrollBarControlTypeId,
                UIA_ThumbControlTypeId,
                UIA_SeparatorControlTypeId,
            ]
            .contains(&kind)
            {
                continue;
            }
            if kind == UIA_DocumentControlTypeId {
                can_retry = false;
            }
            let rect = child.CachedBoundingRectangle().unwrap_or_default();
            // 有的浏览器用无边界的中间节点包装网页，仍需继续向下找。
            let area = if rect.right <= rect.left || rect.bottom <= rect.top {
                clip
            } else if let Some(area) = clip.clip(rect) {
                if area != bounds && seen.insert(area) {
                    areas.push(area);
                }
                area
            } else {
                continue;
            };
            if [
                UIA_ButtonControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_TextControlTypeId,
                UIA_ImageControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_EditControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_TabItemControlTypeId,
                UIA_ListItemControlTypeId,
                UIA_ComboBoxControlTypeId,
            ]
            .contains(&kind)
            {
                continue;
            }
            if area.contains(point) {
                parents.push_front((child, area));
            } else {
                parents.push_back((child, area));
            }
        }
    }
    Ok(areas)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visible_geometry_is_clipped_and_rejects_tiny_or_inverted_rects() {
        let pane = Area {
            x: -500,
            y: 20,
            width: 450,
            height: 400,
        };
        let rect = RECT {
            left: -540,
            top: 50,
            right: -330,
            bottom: 90,
        };
        let item = pane.clip(rect).unwrap();
        assert_eq!(
            item,
            Area {
                x: -500,
                y: 50,
                width: 170,
                height: 40
            }
        );
        assert!(item.contains([-500, 50]));
        assert!(!item.contains([-330, 89]));
        assert!(pane.clip(RECT { bottom: 55, ..rect }).is_none());
        assert!(pane
            .clip(RECT {
                right: -510,
                ..rect
            })
            .is_none());
    }
}
