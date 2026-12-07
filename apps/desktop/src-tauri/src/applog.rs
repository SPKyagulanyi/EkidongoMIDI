//! A plain-text log on this computer (%LOCALAPPDATA%\com.ekidongomidi.desktop\logs\ekidongo.log), so a
//! problem during a service can be looked at afterwards. Connection changes, MIDI failures, recovery
//! steps and window errors. No personal data. Kept small: at 1 MB it moves to ekidongo.1.log.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const MAX_BYTES: u64 = 1024 * 1024;

struct Log {
    path: PathBuf,
    file: File,
}

static LOG: OnceLock<Mutex<Log>> = OnceLock::new();

/// Open (or create) the log in `dir`. Later calls do nothing.
pub fn init(dir: PathBuf) {
    if LOG.get().is_some() {
        return;
    }
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join("ekidongo.log");
    if let Ok(file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = LOG.set(Mutex::new(Log { path, file }));
    }
}

/// The folder holding the log, once it is open.
pub fn dir() -> Option<PathBuf> {
    LOG.get()?.lock().ok()?.path.parent().map(PathBuf::from)
}

/// Append one line: local date and time, level, message. Never fails the caller.
pub fn write(level: &str, msg: &str) {
    let Some(lock) = LOG.get() else { return };
    let Ok(mut log) = lock.lock() else { return };
    if log.file.metadata().map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        let old = log.path.with_file_name("ekidongo.1.log");
        let _ = std::fs::remove_file(&old);
        let _ = std::fs::rename(&log.path, &old);
        if let Ok(f) = OpenOptions::new().create(true).append(true).open(&log.path) {
            log.file = f;
        }
    }
    let line: String = msg.chars().filter(|c| *c != '\r' && *c != '\n').take(2000).collect();
    let _ = writeln!(log.file, "{} {:<5} {}", timestamp(), level, line);
}

pub fn info(msg: &str) {
    write("INFO", msg);
}

pub fn warn(msg: &str) {
    write("WARN", msg);
}

#[cfg(windows)]
fn timestamp() -> String {
    // Local time, as the player remembers it ("it stopped at about half past nine").
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds)
}

#[cfg(not(windows))]
fn timestamp() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    format!("{}.{:03} UTC", d.as_secs(), d.subsec_millis())
}

/// A line from the window for the log ("info", "warn" or "error").
#[tauri::command]
pub fn log_event(level: String, message: String) {
    let level = match level.as_str() {
        "warn" => "WARN",
        "error" => "ERROR",
        _ => "INFO",
    };
    write(level, &format!("[window] {message}"));
}

/// Show the log folder in Explorer (to send the log to whoever helps you).
#[tauri::command]
pub fn open_log_folder() -> Result<(), String> {
    let dir = dir().ok_or("The log is not open.")?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = dir;
    Ok(())
}
