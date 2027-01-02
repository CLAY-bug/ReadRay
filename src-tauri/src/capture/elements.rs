use super::{target_bounds, Area, CaptureElements};
use std::{
    cmp::Reverse,
    collections::HashMap,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT},
    Graphics::Gdi::ScreenToClient,
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    },
    UI::{
        Accessibility::*,
        WindowsAndMessaging::{
            ChildWindowFromPointEx, EnumWindows, GetAncestor, GetClassNameW, GetCursorPos,
            GetWindowLongPtrW, GetWindowRect, WindowFromPoint, CWP_SKIPINVISIBLE,
            CWP_SKIPTRANSPARENT, GA_ROOT, GWL_EXSTYLE, WS_EX_TRANSPARENT,
        },
    },
};

impl Area {
    fn contains(self, [x, y]: [i32; 2]) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }

    fn is_large_in(self, parent: Area) -> bool {
        self.width >= parent.width / 2 && self.height >= parent.height / 2
    }

    // Chromium 有时把网页根分组报告为随页面上移的视口大小的矩形。
    // 左边和高度允许缩放取整的误差，右边可能有滚动条。
    fn is_scrolled_page_group(self, rect: RECT) -> bool {
        rect.top < self.y
            && rect.bottom < self.y + self.height
            && rect.bottom.saturating_sub(rect.top).abs_diff(self.height) <= 2
            && rect.left.abs_diff(self.x) <= 2
            && rect.right.saturating_sub(rect.left) >= self.width / 2
    }

    fn distance(self, [x, y]: [i32; 2]) -> u32 {
        let dx = x.abs_diff(x.clamp(self.x, self.x + self.width));
        let dy = y.abs_diff(y.clamp(self.y, self.y + self.height));
        dx.max(dy)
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

fn is_web_content(hwnd: HWND) -> bool {
    let mut class = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut class) };
    class[..n as usize]
        .iter()
        .copied()
        .eq("Chrome_RenderWidgetHostHWND".encode_utf16())
}

// 原生控件多的窗口可能仅枚举第一层就耗尽 UIA 预算。沿命中路径取各级边界，
// 小控件从父面板查起。覆盖窗口主体的 WebView 等宿主直接从内容窗口查起。
fn native_path(hwnd: HWND, bounds: Area, [x, y]: [i32; 2]) -> (HWND, Area, Vec<Area>) {
    let mut parent = hwnd;
    let mut clip = bounds;
    let mut root = (hwnd, bounds);
    let mut areas = Vec::new();
    for _ in 0..32 {
        let mut cursor = POINT { x, y };
        let mut rect = RECT::default();
        let child = unsafe {
            if !ScreenToClient(parent, &mut cursor).as_bool() {
                break;
            }
            // Chrome 的网页宿主本身带 WS_EX_TRANSPARENT。跳过它会迫使 UIA 从
            // 整个浏览器的标签栏和工具栏开始找。其他透明层仍按原规则穿透。
            let mut child = ChildWindowFromPointEx(parent, cursor, CWP_SKIPINVISIBLE);
            if !child.is_invalid()
                && child != parent
                && GetWindowLongPtrW(child, GWL_EXSTYLE) & WS_EX_TRANSPARENT.0 as isize != 0
                && !is_web_content(child)
            {
                child =
                    ChildWindowFromPointEx(parent, cursor, CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT);
            }
            if child.is_invalid() || child == parent || GetWindowRect(child, &mut rect).is_err() {
                break;
            }
            child
        };
        let Some(area) = clip.clip(rect).filter(|a| a.contains([x, y])) else {
            break;
        };
        if area != clip {
            root = (parent, clip);
            areas.push(area);
        }
        parent = child;
        clip = area;
    }
    if clip.is_large_in(bounds) {
        root = (parent, clip);
    }
    (root.0, root.1, areas)
}

struct Apartment;
impl Apartment {
    fn enter() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok()?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

unsafe fn automation() -> windows::core::Result<IUIAutomation2> {
    let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
    uia.SetConnectionTimeout(200)?;
    uia.SetTransactionTimeout(200)?;
    Ok(uia)
}

pub(super) fn prepare_web_content() -> windows::core::Result<()> {
    let mut point = POINT::default();
    unsafe {
        GetCursorPos(&mut point)?;
        let hwnd = WindowFromPoint(point);
        if !is_web_content(hwnd) || target_bounds(GetAncestor(hwnd, GA_ROOT), None).is_none() {
            return Ok(());
        }
        let _apartment = Apartment::enter()?;
        let uia = automation()?;
        let root = uia.ElementFromHandle(hwnd)?;
        root.FindFirst(TreeScope_Children, &uia.CreateTrueCondition()?)?;
    }
    Ok(())
}

type Branch = (IUIAutomationElement, Area);

// 只在本次截图的同一工作线程短暂保留尚未展开的面板。字段按声明顺序释放，
// UIA 引用必须在 CoUninitialize 之前销毁，不放进线程局部或跨线程传递。
#[derive(Default)]
pub(super) struct ScanCache {
    root: Option<(HWND, Area)>,
    pending: Vec<Branch>,
    apartment: Option<Apartment>,
}

impl ScanCache {
    pub(super) fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    fn resume(&mut self, root: (HWND, Area), point: [i32; 2]) -> Option<Branch> {
        if self.root != Some(root) {
            self.root = Some(root);
            self.pending.clear();
            return None;
        }
        let (index, _) = self
            .pending
            .iter()
            .enumerate()
            .filter(|(_, (_, area))| area.contains(point))
            .min_by_key(|(_, (_, area))| i64::from(area.width) * i64::from(area.height))?;
        let (node, clip) = self.pending.swap_remove(index);
        // DOM 可能已经更新，几何或可见性变化时重新从窗口定位。
        let rect = unsafe { node.CurrentBoundingRectangle() }.ok()?;
        if root.1.clip(rect) != Some(clip) || unsafe { node.CurrentIsOffscreen() }.ok()?.as_bool() {
            return None;
        }
        Some((node, clip))
    }
}

pub(super) fn collect(
    cache: &mut ScanCache,
    bounds: Area,
    point: [i32; 2],
    settings: Option<usize>,
    active: impl Fn() -> bool,
    progress: Option<impl Fn(Vec<Area>)>,
) -> CaptureElements {
    let Some(hwnd) = window_at(bounds, point, settings) else {
        return CaptureElements::default();
    };
    if !active() {
        return CaptureElements::default();
    }
    let (root, clip, areas) = native_path(hwnd, bounds, point);
    let web = is_web_content(root);
    if cache.apartment.is_none() {
        let Ok(apartment) = Apartment::enter() else {
            return CaptureElements {
                areas,
                ..Default::default()
            };
        };
        cache.apartment = Some(apartment);
    }
    let still_active = || active() && target_bounds(hwnd, settings) == Some(bounds);
    let until = Instant::now() + Duration::from_millis(350);
    let mut read = |window, area| unsafe {
        scan(
            cache,
            (window, area, web),
            point,
            until,
            &active,
            still_active,
            progress.as_ref(),
        )
        .unwrap_or_default()
    };
    let mut extra = read(root, clip);
    // 部分应用只在顶层提供无障碍树。内容宿主未命中时共用原预算回退一次。
    if root != hwnd
        && clip.is_large_in(bounds)
        && !extra.areas.iter().any(|area| area.contains(point))
        && Instant::now() < until
        && still_active()
    {
        extra = read(hwnd, bounds);
    }
    if !still_active() {
        return CaptureElements::default();
    }
    // 原生面板放在末尾，保持 UIA 返回的控件下标不变。
    extra.areas.extend(areas);
    extra
}

// 网页常把整张引用卡片声明为链接或按钮。按钮大于一个悬停分区时继续
// 查找其中的文字和图片，普通按钮仍保留完整边界。用未裁切的尺寸处理滚动。
fn is_leaf(kind: UIA_CONTROLTYPE_ID, web_rect: Option<RECT>) -> bool {
    if let Some(rect) = web_rect {
        if kind == UIA_HyperlinkControlTypeId
            || (kind == UIA_ButtonControlTypeId
                && rect.right.saturating_sub(rect.left) > 128
                && rect.bottom.saturating_sub(rect.top) > 96)
        {
            return false;
        }
    }
    [
        UIA_ButtonControlTypeId,
        UIA_HyperlinkControlTypeId,
        UIA_MenuItemControlTypeId,
        UIA_TextControlTypeId,
        UIA_ImageControlTypeId,
        UIA_EditControlTypeId,
        UIA_CheckBoxControlTypeId,
        UIA_RadioButtonControlTypeId,
        UIA_TabItemControlTypeId,
        UIA_ComboBoxControlTypeId,
    ]
    .contains(&kind)
}

// WebView 常给按钮包一层完全同尺寸的容器。保留第一条边界，直到遇到
// 真正的末级控件才标记该下标，避免把容器当按钮，也避免重复发送下标。
impl CaptureElements {
    fn record(&mut self, seen: &mut HashMap<Area, Option<usize>>, area: Area, leaf: bool) {
        let index = seen.entry(area).or_insert_with(|| {
            self.areas.push(area);
            Some(self.areas.len() - 1)
        });
        if leaf {
            if let Some(index) = index.take() {
                self.leaves.push(index);
            }
        }
    }
}

// 先走命中路径。首次进入窗口时先回传指针下的细框，再利用剩余预算预取相邻控件。
// 限制总时间和遍历量，避免浏览器长文档或失去响应的应用占用工作线程。
unsafe fn scan(
    session: &mut ScanCache,
    (hwnd, bounds, web): (HWND, Area, bool),
    point: [i32; 2],
    mut until: Instant,
    active: impl Fn() -> bool,
    still_active: impl Fn() -> bool,
    progress: Option<&impl Fn(Vec<Area>)>,
) -> windows::core::Result<CaptureElements> {
    let uia = automation()?;
    let root = match session.resume((hwnd, bounds), point) {
        Some(branch) => branch,
        None => (uia.ElementFromHandle(hwnd)?, bounds),
    };
    let cache = uia.CreateCacheRequest()?;
    if web {
        // Chromium 的默认控件视图会省略链接内部的静态文本。原始视图能提供
        // 每段文字的边界，仍然只读取几何、可见性和控件类型。
        cache.SetTreeFilter(&uia.RawViewCondition()?)?;
    }
    cache.AddProperty(UIA_BoundingRectanglePropertyId)?;
    cache.AddProperty(UIA_IsOffscreenPropertyId)?;
    cache.AddProperty(UIA_ControlTypePropertyId)?;
    let all = uia.CreateTrueCondition()?;
    let mut parents = vec![root];
    let mut nearby: Vec<Branch> = Vec::new();
    let mut prefetching = false;
    let mut sent = 0;
    let mut next_batch = until;
    let mut seen = HashMap::new();
    let mut result = CaptureElements::default();
    let mut remaining = 1600;
    let mut empty_pane = false;
    let mut can_retry = true;
    for _ in 0..128 {
        // Chrome 冷启动会先暴露一个没有子元素的 Document。仅在尚未命中细框
        // 时给它一帧挂载内容，仍在同一时间和节点预算内，从根重取一次。
        if parents.is_empty()
            && can_retry
            && empty_pane
            && !result
                .areas
                .iter()
                .any(|a| a.contains(point) && !a.is_large_in(bounds))
            && active()
            && Instant::now() < until
        {
            can_retry = false;
            std::thread::sleep(Duration::from_millis(18));
            if !still_active() || Instant::now() >= until {
                break;
            }
            let Ok(root) = uia.ElementFromHandle(hwnd) else {
                break;
            };
            parents.push((root, bounds));
        }
        if parents.is_empty() && !nearby.is_empty() {
            if !result.areas.iter().any(|a| a.contains(point)) {
                break;
            }
            can_retry = false;
            prefetching = true;
            next_batch = Instant::now();
            until = until.min(next_batch + Duration::from_millis(150));
            // 栈顶先处理距离最近的面板，并在切换到下一个面板前找到它的子控件。
            nearby.sort_by_key(|(_, area)| Reverse(area.distance(point)));
            parents.append(&mut nearby);
        }
        if remaining == 0 || Instant::now() >= until || !active() {
            break;
        }
        let Some((parent, clip)) = parents.pop() else {
            break;
        };
        // 首批命中立即显示，后续只发增量。最终完整返回也能覆盖通道迟到或失效。
        if prefetching && sent < result.areas.len() && Instant::now() >= next_batch {
            if !still_active() {
                break;
            }
            if let Some(report) = progress {
                report(result.areas[sent..].to_vec());
            }
            sent = result.areas.len();
            next_batch = Instant::now() + Duration::from_millis(24);
        }
        let Ok(children) = parent.FindAllBuildCache(TreeScope_Children, &all, &cache) else {
            continue;
        };
        let count = children.Length().unwrap_or(0).min(remaining);
        remaining -= count;
        if count == 0 && clip.is_large_in(bounds) {
            empty_pane = true;
        }
        let page_level = web && clip.is_large_in(bounds);
        for i in 0..count {
            let Ok(child) = children.GetElement(i) else {
                continue;
            };
            let offscreen = child.CachedIsOffscreen().is_ok_and(|flag| flag.as_bool());
            if offscreen && !page_level {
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
            let rect = child.CachedBoundingRectangle().unwrap_or_default();
            if page_level && kind == UIA_GroupControlTypeId && clip.is_scrolled_page_group(rect) {
                // 即使这个布局层已滚出屏幕，内部的列表项仍可能可见。
                // 沿用视口继续查找，不把布局层本身加入候选框。
                parents.push((child, clip));
                continue;
            }
            if offscreen {
                continue;
            }
            let leaf = is_leaf(kind, web.then_some(rect));
            // 有的浏览器用无边界的中间节点包装网页，仍需继续向下找。
            let area = if rect.right <= rect.left || rect.bottom <= rect.top {
                clip
            } else if let Some(area) = clip.clip(rect) {
                if area != bounds {
                    result.record(&mut seen, area, leaf);
                }
                area
            } else {
                continue;
            };
            if leaf {
                continue;
            }
            if prefetching || area.contains(point) {
                parents.push((child, area));
            } else if progress.is_some() {
                nearby.push((child, area));
            }
        }
    }
    if progress.is_some() {
        session.pending = parents
            .into_iter()
            .chain(nearby)
            .filter(|(_, area)| *area != bounds)
            .take(512)
            .collect();
        result.pending = session.pending.iter().map(|(_, area)| *area).collect();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrolled_web_wrapper_does_not_crop_a_visible_post_below_it() {
        let viewport = Area {
            x: 69,
            y: 61,
            width: 1851,
            height: 959,
        };
        let wrapper = RECT {
            left: 69,
            top: -396,
            right: 1902,
            bottom: 563,
        };
        let post = RECT {
            left: 506,
            top: 611,
            right: 1255,
            bottom: 1500,
        };
        let blank = [925, 639];
        assert!(viewport.is_scrolled_page_group(wrapper));
        assert!(!viewport.clip(wrapper).unwrap().contains(blank));
        let visible = viewport.clip(post).unwrap();
        assert_eq!(
            visible,
            Area {
                x: 506,
                y: 611,
                width: 749,
                height: 409
            }
        );
        assert!(visible.contains(blank));
        assert!(!visible.contains([1258, 639]));
        assert!(!visible.contains([925, 1020]));
    }

    #[test]
    fn only_shifted_page_sized_groups_inherit_the_viewport() {
        let viewport = Area {
            x: -1920,
            y: -180,
            width: 1920,
            height: 971,
        };
        let shifted = RECT {
            left: -1920,
            top: -12180,
            right: -19,
            bottom: -11207,
        };
        assert!(viewport.is_scrolled_page_group(shifted));
        assert!(!viewport.is_scrolled_page_group(RECT {
            top: -180,
            bottom: 791,
            ..shifted
        }));
        assert!(!viewport.is_scrolled_page_group(RECT {
            top: -500,
            bottom: -300,
            ..shifted
        }));
        assert!(!viewport.is_scrolled_page_group(RECT {
            left: -1415,
            right: -666,
            ..shifted
        }));
        assert!(!viewport.is_scrolled_page_group(RECT {
            right: -1700,
            ..shifted
        }));
    }

    #[test]
    fn web_cards_expand_without_splitting_small_buttons_or_native_controls() {
        let card = RECT {
            left: -650,
            top: -415,
            right: 0,
            bottom: 85,
        };
        let button = RECT {
            right: 96,
            bottom: 36,
            ..Default::default()
        };
        assert!(!is_leaf(UIA_HyperlinkControlTypeId, Some(card)));
        assert!(!is_leaf(UIA_ButtonControlTypeId, Some(card)));
        assert!(is_leaf(UIA_ButtonControlTypeId, Some(button)));
        assert!(is_leaf(UIA_ButtonControlTypeId, None));
        assert!(is_leaf(UIA_HyperlinkControlTypeId, None));
        assert!(is_leaf(UIA_TextControlTypeId, Some(card)));
        assert!(is_leaf(UIA_ImageControlTypeId, Some(card)));
    }

    #[test]
    fn overlapping_group_and_button_keep_one_bound_and_one_leaf_index() {
        let card = Area {
            x: -80,
            y: 0,
            width: 76,
            height: 80,
        };
        let button = Area {
            x: -74,
            y: 27,
            width: 64,
            height: 42,
        };
        let mut result = CaptureElements::default();
        let mut seen = HashMap::new();
        result.record(&mut seen, card, is_leaf(UIA_GroupControlTypeId, None));
        result.record(&mut seen, button, is_leaf(UIA_GroupControlTypeId, None));
        assert!(result.leaves.is_empty());
        result.record(&mut seen, button, is_leaf(UIA_ButtonControlTypeId, None));
        result.record(&mut seen, button, is_leaf(UIA_TextControlTypeId, None));
        assert_eq!(result.areas, [card, button]);
        assert_eq!(result.leaves, [1]);
    }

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
