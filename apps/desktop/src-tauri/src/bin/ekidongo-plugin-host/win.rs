//! A plain Win32 window to hold a plugin's own screen (where its sound is chosen). Closing it
//! only hides the screen: the instance keeps playing.

use std::cell::RefCell;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;

thread_local! {
    /// Windows the player closed since the main loop last looked.
    static CLOSED: RefCell<Vec<isize>> = const { RefCell::new(Vec::new()) };
}

const CLASS: PCWSTR = w!("EkidongoPluginWindow");

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_CLOSE {
        CLOSED.with(|c| c.borrow_mut().push(hwnd.0 as isize));
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

/// Plugin screens are drawn for the real screen size (sharp, and clicks land where they show).
pub fn dpi_aware() {
    unsafe {
        let _ = windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

/// The window's scale (1.0 at 100%, 1.5 at 150%).
pub fn scale(hwnd: HWND) -> f64 {
    let dpi = unsafe { windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd) };
    if dpi == 0 { 1.0 } else { dpi as f64 / 96.0 }
}

pub fn register() -> Result<(), String> {
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        let class = WNDCLASSW {
            lpfnWndProc: Some(wndproc),
            hInstance: instance.into(),
            lpszClassName: CLASS,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return Err("could not register the plugin window".into());
        }
    }
    Ok(())
}

const STYLE: WINDOW_STYLE = WINDOW_STYLE(WS_OVERLAPPED.0 | WS_CAPTION.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0);

/// A hidden window for a plugin screen, titled `title`.
pub fn create(title: &str) -> Result<HWND, String> {
    let wide: Vec<u16> = title.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, PCWSTR(wide.as_ptr()), STYLE, CW_USEDEFAULT, CW_USEDEFAULT, 800, 600, None, None, Some(instance.into()), None)
            .map_err(|e| e.to_string())
    }
}

/// Size the window so its inside is `w` x `h`.
pub fn resize(hwnd: HWND, w: u32, h: u32) {
    unsafe {
        let mut r = RECT { left: 0, top: 0, right: w as i32, bottom: h as i32 };
        let dpi = windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd);
        let _ = windows::Win32::UI::HiDpi::AdjustWindowRectExForDpi(&mut r, STYLE, false, WINDOW_EX_STYLE(0), dpi);
        let _ = SetWindowPos(hwnd, None, 0, 0, r.right - r.left, r.bottom - r.top, SWP_NOMOVE | SWP_NOZORDER);
    }
}

/// Size the window so its inside is `w` x `h`, then show it in front.
pub fn show(hwnd: HWND, w: u32, h: u32) {
    resize(hwnd, w, h);
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
        let _ = SetForegroundWindow(hwnd);
    }
}

pub fn front(hwnd: HWND) {
    unsafe {
        let _ = ShowWindow(hwnd, SW_RESTORE);
        let _ = SetForegroundWindow(hwnd);
    }
}

pub fn destroy(hwnd: HWND) {
    unsafe {
        let _ = DestroyWindow(hwnd);
    }
}

/// Handle waiting window messages; returns the windows the player closed.
pub fn pump() -> Vec<isize> {
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    CLOSED.with(|c| std::mem::take(&mut *c.borrow_mut()))
}
