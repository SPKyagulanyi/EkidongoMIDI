//! The stage view's own window (second monitor or projector). Created here, not from the window's
//! JavaScript, so it gets exactly the main window's browser arguments: WebView2 runs every window of
//! the app in one browser process, and refuses a window whose arguments differ (0x8007139F).

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const LABEL: &str = "stage";

#[tauri::command]
pub async fn open_stage_window(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return w.set_focus().map_err(|e| e.to_string());
    }
    let main_args = app.config().app.windows.iter().find(|w| w.label == "main").and_then(|w| w.additional_browser_args.clone());
    let mut builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("stage.html".into()))
        .title("EkidongoMIDI · Stage")
        .inner_size(1280.0, 720.0)
        .focused(false);
    if let Some(args) = main_args {
        builder = builder.additional_browser_args(&args);
    }
    let win = builder.build().map_err(|e| format!("Could not open the stage window: {e}"))?;
    // The main window stops sending pictures once the stage window is gone.
    let handle = app.clone();
    win.on_window_event(move |e| {
        if matches!(e, WindowEvent::Destroyed) {
            let _ = handle.emit("stage-window-closed", ());
        }
    });
    Ok(())
}
