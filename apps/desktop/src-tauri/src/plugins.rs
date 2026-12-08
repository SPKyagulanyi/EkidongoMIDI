//! Plugin instruments (C3, CLAP and VST3): runs the plugin host (src/bin/ekidongo-plugin-host) as a separate
//! program and passes messages both ways. Its replies reach the window as "plugin-host" events; if
//! it stops (a plugin crashed it), the window gets "plugin-host-exit" and puts the parts back on
//! the keyboard's own sound.

use crate::scheduler;
use crate::AppState;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command, Stdio};
use tauri::{AppHandle, Emitter, State};

pub(crate) struct HostProc {
    child: Child,
    stdin: ChildStdin,
}

impl Drop for HostProc {
    fn drop(&mut self) {
        // Closing stdin tells the host to shut its plugins down and exit; kill it if it hangs.
        let _ = self.stdin.flush();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = self.child.kill();
    }
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn host_exe() -> Result<std::path::PathBuf, String> {
    let dir = std::env::current_exe().map_err(|e| e.to_string())?.parent().map(|p| p.to_path_buf()).ok_or("no app folder")?;
    let exe = dir.join("ekidongo-plugin-host.exe");
    if exe.exists() {
        Ok(exe)
    } else {
        Err(format!("The plugin host is missing ({}).", exe.display()))
    }
}

/// Start the plugin host (once). Its replies arrive as "plugin-host" events.
#[tauri::command]
pub fn plugin_host_start(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.plugin_host.lock().map_err(|e| e.to_string())?;
    if let Some(h) = guard.as_mut() {
        if matches!(h.child.try_wait(), Ok(None)) {
            return Ok(());
        }
    }
    let mut child = Command::new(host_exe()?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Could not start the plugin host: {e}"))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let id = child.id();
    let app2 = app.clone();
    std::thread::Builder::new()
        .name("plugin-host-out".into())
        .spawn(move || {
            let mut last_scan = String::new();
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                if let Some(p) = v.get("scanning").and_then(|p| p.as_str()) {
                    last_scan = p.to_string();
                }
                let _ = app2.emit("plugin-host", v);
            }
            crate::applog::warn(&format!("plugin host stopped{}", if last_scan.is_empty() { String::new() } else { format!(" (last plugin looked at: {last_scan})") }));
            let _ = app2.emit("plugin-host-exit", serde_json::json!({ "pid": id, "lastScan": last_scan }));
        })
        .map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .name("plugin-host-err".into())
        .spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                crate::applog::warn(&format!("plugin host: {line}"));
            }
        })
        .map_err(|e| e.to_string())?;
    crate::applog::info("plugin host started");
    *guard = Some(HostProc { child, stdin });
    Ok(())
}

fn write_line(state: &State<'_, AppState>, line: &str) -> Result<(), String> {
    let mut guard = state.plugin_host.lock().map_err(|e| e.to_string())?;
    let h = guard.as_mut().ok_or("The plugin host is not running.")?;
    h.stdin.write_all(line.as_bytes()).and_then(|_| h.stdin.write_all(b"\n")).and_then(|_| h.stdin.flush()).map_err(|e| format!("The plugin host stopped: {e}"))
}

/// Send one command (a JSON object) to the plugin host.
#[tauri::command]
pub fn plugin_host_send(state: State<'_, AppState>, msg: serde_json::Value) -> Result<(), String> {
    if !msg.is_object() || msg.get("cmd").and_then(|c| c.as_str()).is_none() {
        return Err("not a plugin host command".into());
    }
    if msg["cmd"] == "gui" {
        // Let the host's window come to the front (it is another program).
        if let Ok(guard) = state.plugin_host.lock() {
            if let Some(h) = guard.as_ref() {
                allow_foreground(h.child.id());
            }
        }
    }
    write_line(&state, &msg.to_string())
}

#[cfg(windows)]
fn allow_foreground(pid: u32) {
    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid);
    }
}

/// Notes for plugin instruments: [instance, time (ms, Rust clock), status, data1, data2]. Stamped
/// with the clock now, so the host can line its clock up with ours.
#[tauri::command]
pub fn plugin_host_events(state: State<'_, AppState>, events: Vec<(u32, f64, u8, u8, u8)>) -> Result<(), String> {
    let line = serde_json::json!({ "cmd": "ev", "now": scheduler::now_ms(), "ev": events }).to_string();
    write_line(&state, &line)
}

#[tauri::command]
pub fn plugin_host_stop(state: State<'_, AppState>) -> Result<(), String> {
    state.plugin_host.lock().map_err(|e| e.to_string())?.take();
    Ok(())
}

/// The plugin files in the standard folders, looked for a few folders deep: .clap files in the
/// CLAP folders (and CLAP_PATH), .vst3 files or bundle folders in the VST3 folders.
#[tauri::command]
pub fn plugin_files() -> Vec<String> {
    let common = std::env::var("COMMONPROGRAMFILES").ok().map(std::path::PathBuf::from);
    let user = std::env::var("LOCALAPPDATA").ok().map(|p| std::path::Path::new(&p).join("Programs").join("Common"));
    let mut clap: Vec<std::path::PathBuf> = std::env::var("CLAP_PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    let mut vst3 = Vec::new();
    for base in [&common, &user].into_iter().flatten() {
        clap.push(base.join("CLAP"));
        vst3.push(base.join("VST3"));
    }
    let mut out = Vec::new();
    for r in clap {
        find_plugins(&r, "clap", 0, &mut out);
    }
    for r in vst3 {
        find_plugins(&r, "vst3", 0, &mut out);
    }
    out.sort();
    out.dedup();
    out
}

fn find_plugins(dir: &std::path::Path, ext: &str, depth: u32, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().is_some_and(|x| x.eq_ignore_ascii_case(ext)) {
            // A .vst3 bundle is a folder: it is the plugin, not a place to look further.
            out.push(p.to_string_lossy().into_owned());
        } else if p.is_dir() && depth < 3 {
            find_plugins(&p, ext, depth + 1, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_clap_files_and_vst3_bundles_without_looking_inside_them() {
        let root = std::env::temp_dir().join(format!("ekidongo-plugins-{}", std::process::id()));
        let bundle = root.join("Vendor").join("Synth.vst3").join("Contents").join("x86_64-win");
        std::fs::create_dir_all(&bundle).unwrap();
        std::fs::write(bundle.join("Synth.vst3"), b"").unwrap();
        std::fs::write(root.join("Other.clap"), b"").unwrap();
        let mut vst = Vec::new();
        find_plugins(&root, "vst3", 0, &mut vst);
        let mut clap = Vec::new();
        find_plugins(&root, "clap", 0, &mut clap);
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(vst.len(), 1);
        assert!(vst[0].ends_with("Synth.vst3"));
        assert_eq!(clap.len(), 1);
    }
}
