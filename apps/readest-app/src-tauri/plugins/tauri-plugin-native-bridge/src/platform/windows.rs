//! WebView2 view snapshot for the mesh page-curl (#555), through the
//! DevTools protocol (see `cdp.rs`). `ICoreWebView2::CapturePreview` would
//! also capture the whole view, but only as slow-to-encode PNG.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

use tauri::Runtime;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows_core::HSTRING;

use super::cdp;
use crate::models::CaptureWebviewRegionRequest;

/// Chromium produces a fresh frame for the screenshot, so the first one can
/// take longer than WebKit's snapshot on macOS. A timeout makes the JS side
/// give up on captured turns for the session, so leave room.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_millis(1000);

pub fn capture_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> crate::Result<Vec<u8>> {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    window
        .with_webview(move |webview| {
            // Runs on the UI thread, where WebView2 must be called and where
            // its completion handler is later delivered.
            let error_tx = tx.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, json| {
                    let _ = tx.send(
                        result
                            .map_err(|e| e.to_string())
                            .and_then(|()| cdp::decode_screenshot(json.as_bytes())),
                    );
                    Ok(())
                },
            ));
            let called = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        &HSTRING::from(cdp::SCREENSHOT_METHOD),
                        &HSTRING::from(cdp::screenshot_params()),
                        &handler,
                    )
                })
            };
            if let Err(e) = called {
                let _ = error_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    match rx.recv_timeout(SNAPSHOT_TIMEOUT) {
        Ok(Ok(image)) => Ok(image),
        Ok(Err(err)) => Err(crate::Error::NativeBridgeError(err)),
        Err(_) => Err(crate::Error::NativeBridgeError(
            "webview snapshot timed out".into(),
        )),
    }
}

// ============================================================================
// Shared Win32 FFI declarations for native region cover
// ============================================================================

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct PaintStruct {
    hdc: *mut c_void,
    f_erase: i32,
    rc_paint: Rect,
    f_restore: i32,
    f_inc_update: i32,
    rgb_reserved: [u8; 32],
}

type WndProc = unsafe extern "system" fn(*mut c_void, u32, usize, isize) -> isize;

#[repr(C)]
struct WndClassW {
    style: u32,
    lpfn_wnd_proc: Option<WndProc>,
    cb_cls_extra: i32,
    cb_wnd_extra: i32,
    h_instance: *mut c_void,
    h_icon: *mut c_void,
    h_cursor: *mut c_void,
    hbr_background: *mut c_void,
    lpsz_menu_name: *const u16,
    lpsz_class_name: *const u16,
}

const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
const SW_SHOWNOACTIVATE: i32 = 4;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_SHOWWINDOW: u32 = 0x0040;
const WM_PAINT: u32 = 0x000F;
const WM_ERASEBKGND: u32 = 0x0014;
const WM_MOUSEACTIVATE: u32 = 0x0021;
const WM_NCHITTEST: u32 = 0x0084;
const MA_NOACTIVATE: isize = 3;
const HTTRANSPARENT: isize = -1;
const SRCCOPY: u32 = 0x00CC_0020;
const CAPTUREBLT: u32 = 0x4000_0000;

#[link(name = "user32")]
extern "system" {
    fn RegisterClassW(lp_wnd_class: *const WndClassW) -> u16;
    fn CreateWindowExW(
        dw_ex_style: u32,
        lp_class_name: *const u16,
        lp_window_name: *const u16,
        dw_style: u32,
        x: i32,
        y: i32,
        n_width: i32,
        n_height: i32,
        h_wnd_parent: *mut c_void,
        h_menu: *mut c_void,
        h_instance: *mut c_void,
        lp_param: *mut c_void,
    ) -> *mut c_void;
    fn DestroyWindow(h_wnd: *mut c_void) -> i32;
    fn ShowWindow(h_wnd: *mut c_void, n_cmd_show: i32) -> i32;
    fn SetWindowPos(
        h_wnd: *mut c_void,
        h_wnd_insert_after: *mut c_void,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        u_flags: u32,
    ) -> i32;
    fn GetClientRect(h_wnd: *mut c_void, lp_rect: *mut Rect) -> i32;
    fn ClientToScreen(h_wnd: *mut c_void, lp_point: *mut Point) -> i32;
    fn GetDC(h_wnd: *mut c_void) -> *mut c_void;
    fn ReleaseDC(h_wnd: *mut c_void, h_dc: *mut c_void) -> i32;
    fn IsIconic(h_wnd: *mut c_void) -> i32;
    fn IsWindowVisible(h_wnd: *mut c_void) -> i32;
    fn IsWindow(h_wnd: *mut c_void) -> i32;
    fn InvalidateRect(h_wnd: *mut c_void, lp_rect: *const Rect, b_erase: i32) -> i32;
    fn UpdateWindow(h_wnd: *mut c_void) -> i32;
    fn BeginPaint(h_wnd: *mut c_void, lp_paint: *mut PaintStruct) -> *mut c_void;
    fn EndPaint(h_wnd: *mut c_void, lp_paint: *const PaintStruct) -> i32;
    fn DefWindowProcW(h_wnd: *mut c_void, msg: u32, w_param: usize, l_param: isize) -> isize;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
    fn DeleteDC(hdc: *mut c_void) -> i32;
    fn CreateCompatibleBitmap(hdc: *mut c_void, cx: i32, cy: i32) -> *mut c_void;
    fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
    fn BitBlt(
        hdc: *mut c_void,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: *mut c_void,
        x1: i32,
        y1: i32,
        rop: u32,
    ) -> i32;
    fn DeleteObject(ho: *mut c_void) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
}

// ============================================================================
// Windows native region cover for page turns (backward curl/flip & 2-col back)
// ============================================================================

struct WinCoverEntry {
    token: u32,
    parent_hwnd: usize,
    cover_hwnd: usize,
    mem_dc: usize,
    bitmap: usize,
    width: i32,
    height: i32,
}

static WIN_COVER_REGISTRY: OnceLock<Mutex<HashMap<usize, WinCoverEntry>>> = OnceLock::new();
static WIN_COVER_CLASS_REGISTERED: OnceLock<bool> = OnceLock::new();
static WIN_COVER_TOKEN: AtomicU32 = AtomicU32::new(0);

fn win_cover_registry() -> &'static Mutex<HashMap<usize, WinCoverEntry>> {
    WIN_COVER_REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn wide_cover_class_name() -> Vec<u16> {
    "ReadestRegionCoverOverlayV1\0".encode_utf16().collect()
}

unsafe extern "system" fn cover_overlay_wnd_proc(
    hwnd: *mut c_void,
    msg: u32,
    w_param: usize,
    l_param: isize,
) -> isize {
    match msg {
        WM_NCHITTEST => HTTRANSPARENT,
        WM_MOUSEACTIVATE => MA_NOACTIVATE,
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let paint_src = win_cover_registry()
                .lock()
                .ok()
                .and_then(|reg| {
                    reg.get(&(hwnd as usize))
                        .map(|e| (e.mem_dc, e.width, e.height))
                });
            let mut ps = std::mem::zeroed::<PaintStruct>();
            let hdc = BeginPaint(hwnd, &mut ps);
            if !hdc.is_null() {
                if let Some((mem_dc, w, h)) = paint_src {
                    if mem_dc != 0 && w > 0 && h > 0 {
                        BitBlt(hdc, 0, 0, w, h, mem_dc as *mut c_void, 0, 0, SRCCOPY);
                    }
                }
                EndPaint(hwnd, &ps);
            }
            0
        }
        _ => DefWindowProcW(hwnd, msg, w_param, l_param),
    }
}

unsafe fn ensure_cover_class() -> bool {
    *WIN_COVER_CLASS_REGISTERED.get_or_init(|| {
        let class_name = wide_cover_class_name();
        let h_instance = GetModuleHandleW(std::ptr::null());
        let wc = WndClassW {
            style: 0,
            lpfn_wnd_proc: Some(cover_overlay_wnd_proc),
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance,
            h_icon: std::ptr::null_mut(),
            h_cursor: std::ptr::null_mut(),
            hbr_background: std::ptr::null_mut(),
            lpsz_menu_name: std::ptr::null(),
            lpsz_class_name: class_name.as_ptr(),
        };
        RegisterClassW(&wc) != 0
    })
}

unsafe fn dispose_cover_entry(entry: WinCoverEntry) {
    if entry.cover_hwnd != 0 && IsWindow(entry.cover_hwnd as *mut c_void) != 0 {
        DestroyWindow(entry.cover_hwnd as *mut c_void);
    }
    if entry.mem_dc != 0 {
        DeleteDC(entry.mem_dc as *mut c_void);
    }
    if entry.bitmap != 0 {
        DeleteObject(entry.bitmap as *mut c_void);
    }
}

unsafe fn destroy_cover_for_parent_on_ui_thread(parent_hwnd: usize) {
    let entries: Vec<WinCoverEntry> = {
        let Ok(mut reg) = win_cover_registry().lock() else {
            return;
        };
        let keys: Vec<usize> = reg
            .iter()
            .filter(|(_, e)| e.parent_hwnd == parent_hwnd)
            .map(|(k, _)| *k)
            .collect();
        keys.into_iter().filter_map(|k| reg.remove(&k)).collect()
    };
    for entry in entries {
        dispose_cover_entry(entry);
    }
}

/// Freeze the on-screen pixels of `payload` behind an owned top-level popup
/// window that WebView2's `Page.captureScreenshot` does not see. This lets
/// backward curl/flip turns capture the returning page (and two-column turns
/// capture the incoming inner column) on Windows without ever flashing the
/// destination page on screen.
pub fn cover_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    payload: CaptureWebviewRegionRequest,
) -> crate::Result<u32> {
    let raw_hwnd = window
        .hwnd()
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    let parent_hwnd = raw_hwnd.0 as usize;
    let scale = window.scale_factor().unwrap_or(1.0);
    let (tx, rx) = mpsc::channel::<Result<u32, String>>();

    window
        .run_on_main_thread(move || unsafe {
            let res = (|| -> Result<u32, String> {
                let parent = parent_hwnd as *mut c_void;
                if parent.is_null() || IsWindow(parent) == 0 {
                    return Err("parent window is invalid".into());
                }
                if IsIconic(parent) != 0 || IsWindowVisible(parent) == 0 {
                    return Err("parent window is not visible".into());
                }
                let mut client = Rect::default();
                if GetClientRect(parent, &mut client) == 0 {
                    return Err("GetClientRect failed".into());
                }
                let client_w = client.right - client.left;
                let client_h = client.bottom - client.top;
                let req_x = (payload.x * scale).round() as i32;
                let req_y = (payload.y * scale).round() as i32;
                let req_w = (payload.width * scale).round() as i32;
                let req_h = (payload.height * scale).round() as i32;
                let x = req_x.clamp(0, client_w);
                let y = req_y.clamp(0, client_h);
                let w = req_w.min(client_w - x);
                let h = req_h.min(client_h - y);
                if w <= 0 || h <= 0 {
                    return Err("cover region is empty".into());
                }
                let mut pt = Point { x, y };
                if ClientToScreen(parent, &mut pt) == 0 {
                    return Err("ClientToScreen failed".into());
                }

                // Replace any previous cover on this window before grabbing screen pixels.
                destroy_cover_for_parent_on_ui_thread(parent_hwnd);

                if !ensure_cover_class() {
                    return Err("RegisterClassW failed for cover overlay".into());
                }

                // Snapshot the composited screen pixels directly from the desktop DC.
                let screen_dc = GetDC(std::ptr::null_mut());
                if screen_dc.is_null() {
                    return Err("GetDC(NULL) failed".into());
                }
                let mem_dc = CreateCompatibleDC(screen_dc);
                if mem_dc.is_null() {
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                    return Err("CreateCompatibleDC failed".into());
                }
                let bitmap = CreateCompatibleBitmap(screen_dc, w, h);
                if bitmap.is_null() {
                    DeleteDC(mem_dc);
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                    return Err("CreateCompatibleBitmap failed".into());
                }
                SelectObject(mem_dc, bitmap);
                let blt_ok =
                    BitBlt(mem_dc, 0, 0, w, h, screen_dc, pt.x, pt.y, SRCCOPY | CAPTUREBLT) != 0;
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                if !blt_ok {
                    DeleteDC(mem_dc);
                    DeleteObject(bitmap);
                    return Err("BitBlt failed".into());
                }

                let class_name = wide_cover_class_name();
                let h_instance = GetModuleHandleW(std::ptr::null());
                let cover = CreateWindowExW(
                    WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                    class_name.as_ptr(),
                    std::ptr::null(),
                    WS_POPUP,
                    pt.x,
                    pt.y,
                    w,
                    h,
                    parent,
                    std::ptr::null_mut(),
                    h_instance,
                    std::ptr::null_mut(),
                );
                if cover.is_null() {
                    DeleteDC(mem_dc);
                    DeleteObject(bitmap);
                    return Err("CreateWindowExW failed for cover overlay".into());
                }

                let token = WIN_COVER_TOKEN.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
                let cover_hwnd = cover as usize;
                {
                    let Ok(mut reg) = win_cover_registry().lock() else {
                        DestroyWindow(cover);
                        DeleteDC(mem_dc);
                        DeleteObject(bitmap);
                        return Err("cover registry lock poisoned".into());
                    };
                    reg.insert(
                        cover_hwnd,
                        WinCoverEntry {
                            token,
                            parent_hwnd,
                            cover_hwnd,
                            mem_dc: mem_dc as usize,
                            bitmap: bitmap as usize,
                            width: w,
                            height: h,
                        },
                    );
                }

                SetWindowPos(
                    cover,
                    std::ptr::null_mut(),
                    pt.x,
                    pt.y,
                    w,
                    h,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                ShowWindow(cover, SW_SHOWNOACTIVATE);
                InvalidateRect(cover, std::ptr::null(), 1);
                UpdateWindow(cover);
                Ok(token)
            })();
            let _ = tx.send(res);
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;

    match rx.recv_timeout(SNAPSHOT_TIMEOUT) {
        Ok(Ok(token)) => Ok(token),
        Ok(Err(err)) => Err(crate::Error::NativeBridgeError(err)),
        Err(_) => Err(crate::Error::NativeBridgeError(
            "webview cover timed out".into(),
        )),
    }
}

pub fn uncover_webview_region<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    token: u32,
) -> crate::Result<()> {
    window
        .run_on_main_thread(move || unsafe {
            let removed = {
                let Ok(mut reg) = win_cover_registry().lock() else {
                    return;
                };
                let key = reg
                    .iter()
                    .find(|(_, e)| e.token == token)
                    .map(|(k, _)| *k);
                key.and_then(|k| reg.remove(&k))
            };
            if let Some(entry) = removed {
                dispose_cover_entry(entry);
            }
        })
        .map_err(|e| crate::Error::NativeBridgeError(e.to_string()))?;
    Ok(())
}
