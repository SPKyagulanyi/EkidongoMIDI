//! Performance recordings: takes kept in the app's data folder (one JSON file each), and exported
//! MIDI or WAV files written where the player chose in a save dialog.

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};

/// A take is small (a few hundred KB for half an hour of playing); refuse anything far bigger.
const MAX_TAKE: usize = 20 * 1024 * 1024;
/// A rendered WAV of a long take can be large (10 minutes of CD-quality stereo is ~100 MB).
const MAX_EXPORT: usize = 1024 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingFile {
    file: String,
    /// Milliseconds since 1970 (newest first in the list).
    modified: u64,
}

fn recordings_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("recordings");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// The app names takes itself ("take-20261207-201530"): letters, digits and dashes only.
fn valid_stem(stem: &str) -> bool {
    !stem.is_empty() && stem.len() <= 80 && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// A take: "take-20261207-201530.json".
fn valid_file(file: &str) -> bool {
    file.strip_suffix(".json").is_some_and(valid_stem)
}

/// A take's audio, beside it: "take-20261207-201530.wav".
fn valid_audio(file: &str) -> bool {
    file.strip_suffix(".wav").is_some_and(valid_stem)
}

pub(crate) fn audio_path(app: &AppHandle, file: &str) -> Result<std::path::PathBuf, String> {
    if !valid_audio(file) {
        return Err("Invalid audio name".into());
    }
    Ok(recordings_dir(app)?.join(file))
}

fn take_path(app: &AppHandle, file: &str) -> Result<std::path::PathBuf, String> {
    if !valid_file(file) {
        return Err("Invalid recording name".into());
    }
    Ok(recordings_dir(app)?.join(file))
}

#[tauri::command]
pub fn list_recordings(app: AppHandle) -> Result<Vec<RecordingFile>, String> {
    let mut out: Vec<RecordingFile> = std::fs::read_dir(recordings_dir(&app)?)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|entry| {
            let file = entry.file_name().to_str()?.to_string();
            let modified = entry.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
            valid_file(&file).then_some(RecordingFile { file, modified })
        })
        .collect();
    out.sort_by_key(|r| std::cmp::Reverse(r.modified));
    Ok(out)
}

#[tauri::command]
pub fn save_recording(app: AppHandle, file: String, json: String) -> Result<(), String> {
    if json.len() > MAX_TAKE {
        return Err("Recording too large".into());
    }
    std::fs::write(take_path(&app, &file)?, json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn read_recording(app: AppHandle, file: String) -> Result<String, String> {
    let path = take_path(&app, &file)?;
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() as usize > MAX_TAKE {
        return Err("Recording too large".into());
    }
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

/// Delete a take, and its audio when it has some.
#[tauri::command]
pub fn delete_recording(app: AppHandle, file: String) -> Result<(), String> {
    let path = take_path(&app, &file)?;
    let _ = std::fs::remove_file(path.with_extension("wav"));
    std::fs::remove_file(path).map_err(|e| e.to_string())
}

/// Copy a take's recorded audio to where the player chose (a .wav path from a save dialog).
#[tauri::command]
pub fn copy_take_audio(app: AppHandle, file: String, path: String) -> Result<(), String> {
    let to = check_export(std::path::PathBuf::from(path))?;
    std::fs::copy(audio_path(&app, &file)?, to).map(|_| ()).map_err(|e| e.to_string())
}

/// Only MIDI and WAV files are written by an export.
fn export_path(encoded: &str) -> Result<std::path::PathBuf, String> {
    check_export(std::path::PathBuf::from(percent_decode(encoded)?))
}

fn check_export(p: std::path::PathBuf) -> Result<std::path::PathBuf, String> {
    match p.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("mid" | "midi" | "wav") if p.is_absolute() => Ok(p),
        _ => Err("Exports must be .mid or .wav files".into()),
    }
}

fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or("Bad path")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "Bad path")?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Bad path".into())
}

/// Write an exported file. The bytes come as the raw request body (no JSON encoding of a large
/// WAV); the path, chosen in a save dialog, comes percent-encoded in the `path` header.
#[tauri::command]
pub fn write_export_file(request: Request<'_>) -> Result<(), String> {
    let encoded = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("No path given")?;
    let path = export_path(encoded)?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Expected file bytes".into()) };
    if bytes.len() > MAX_EXPORT {
        return Err("File too large".into());
    }
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn take_names_cannot_leave_the_folder() {
        assert!(valid_file("take-20261207-201530.json"));
        assert!(!valid_file("../secrets.json"));
        assert!(!valid_file("take.txt"));
        assert!(!valid_file(".json"));
        assert!(!valid_file("a b.json"));
        assert!(valid_audio("take-20261207-201530.wav"));
        assert!(!valid_audio("take-20261207-201530.json"));
        assert!(!valid_audio("../x.wav"));
    }

    #[test]
    fn exports_are_absolute_mid_or_wav_paths() {
        assert_eq!(percent_decode("C%3A%5CMusic%5CSunday%20take.wav").unwrap(), r"C:\Music\Sunday take.wav");
        assert!(export_path("C%3A%5CMusic%5Ctake.MID").is_ok());
        assert!(export_path("C%3A%5CMusic%5Ctake.exe").is_err());
        assert!(export_path("take.wav").is_err());
        assert!(percent_decode("%zz").is_err());
    }
}
