//! Files the player chooses or owns: setup files, their own styles, MIDI and Yamaha style files.

use tauri::{AppHandle, Manager};

/// Largest setup file we read or write (registrations and set lists are small JSON).
const MAX_SETUP_FILE: u64 = 5 * 1024 * 1024;

fn check_setup_path(path: &str) -> Result<std::path::PathBuf, String> {
    let p = std::path::PathBuf::from(path);
    match p.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("json") => Ok(p),
        _ => Err("Setup files must end in .json".into()),
    }
}

/// Write an exported setup file (path chosen by the user in a save dialog).
#[tauri::command]
pub fn write_setup_file(path: String, contents: String) -> Result<(), String> {
    if contents.len() as u64 > MAX_SETUP_FILE {
        return Err("Setup file too large".into());
    }
    std::fs::write(check_setup_path(&path)?, contents).map_err(|e| e.to_string())
}

/// Read a setup file to import (path chosen by the user in an open dialog).
#[tauri::command]
pub fn read_setup_file(path: String) -> Result<String, String> {
    let p = check_setup_path(&path)?;
    let size = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
    if size > MAX_SETUP_FILE {
        return Err("Setup file too large".into());
    }
    std::fs::read_to_string(p).map_err(|e| e.to_string())
}

/// The player's own styles live in the app's data folder (e.g. %APPDATA%\com.ekidongomidi.desktop\styles).
pub(crate) fn styles_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("styles");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn valid_style_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[tauri::command]
pub fn list_user_styles(app: AppHandle) -> Result<tauri::ipc::Response, String> {
    // One raw block (no JSON-string encoding of 30+ MB): the files separated by the ASCII record
    // separator, which valid JSON never contains (a JSON text sequence, RFC 7464).
    let mut out: Vec<u8> = Vec::new();
    for entry in std::fs::read_dir(styles_dir(&app)?).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        let small = entry.metadata().map(|m| m.len() <= MAX_SETUP_FILE).unwrap_or(false);
        if small && p.extension().and_then(|e| e.to_str()) == Some("json") {
            if let Ok(bytes) = std::fs::read(&p) {
                out.push(0x1E);
                out.extend_from_slice(&bytes);
            }
        }
    }
    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub fn save_user_style(app: AppHandle, id: String, json: String) -> Result<(), String> {
    if !valid_style_id(&id) {
        return Err("Style id must be lowercase letters, digits and dashes".into());
    }
    if json.len() as u64 > MAX_SETUP_FILE {
        return Err("Style too large".into());
    }
    std::fs::write(styles_dir(&app)?.join(format!("{id}.json")), json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_user_style(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_style_id(&id) {
        return Err("Invalid style id".into());
    }
    let p = styles_dir(&app)?.join(format!("{id}.json"));
    if p.exists() {
        std::fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Every Yamaha style file in a folder the player chose, subfolders included (for "Import a folder").
#[tauri::command]
pub fn list_style_files(dir: String) -> Result<Vec<String>, String> {
    const ALLOWED: [&str; 6] = ["sty", "prs", "sst", "bcs", "fps", "stl"];
    const MAX_FILES: usize = 5000;
    fn walk(dir: &std::path::Path, depth: usize, out: &mut Vec<String>) {
        if depth > 8 || out.len() >= MAX_FILES {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.path());
        for e in entries {
            let p = e.path();
            if p.is_dir() {
                walk(&p, depth + 1, out);
            } else if p
                .extension()
                .and_then(|x| x.to_str())
                .map(|x| ALLOWED.iter().any(|a| x.eq_ignore_ascii_case(a)))
                .unwrap_or(false)
            {
                out.push(p.to_string_lossy().into_owned());
            }
        }
    }
    let root = std::path::PathBuf::from(dir);
    if !root.is_dir() {
        return Err("That is not a folder.".into());
    }
    let mut out = Vec::new();
    walk(&root, 0, &mut out);
    Ok(out)
}

/// Read a MIDI file or a style file (Yamaha, Roland, or a Korg Pa bank) chosen in an open dialog.
#[tauri::command]
pub fn read_midi_file(path: String) -> Result<Vec<u8>, String> {
    const ALLOWED: [&str; 8] = ["mid", "midi", "sty", "prs", "sst", "bcs", "fps", "stl"];
    let p = std::path::PathBuf::from(&path);
    let ok = p.extension().and_then(|e| e.to_str()).map(|e| ALLOWED.iter().any(|a| e.eq_ignore_ascii_case(a))).unwrap_or(false);
    if !ok {
        return Err("Choose a MIDI file (.mid) or a style file (.sty, .prs, .sst, .bcs, .fps, .stl)".into());
    }
    // A Korg Pa bank (.sty) holds many styles and can be several megabytes; MIDI files are small.
    let limit = if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("sty")) { 32 } else { 2 } * 1024 * 1024;
    if std::fs::metadata(&p).map_err(|e| e.to_string())?.len() > limit {
        return Err("File too large".into());
    }
    std::fs::read(p).map_err(|e| e.to_string())
}

/// Read a song sheet the player chose (ChordPro or plain chords over lyrics), as text.
#[tauri::command]
pub fn read_sheet_file(path: String) -> Result<String, String> {
    const ALLOWED: [&str; 6] = ["cho", "chopro", "chordpro", "crd", "pro", "txt"];
    let p = std::path::PathBuf::from(&path);
    let ok = p.extension().and_then(|e| e.to_str()).map(|e| ALLOWED.iter().any(|a| e.eq_ignore_ascii_case(a))).unwrap_or(false);
    if !ok {
        return Err("Choose a song sheet (.cho, .chopro, .pro, .crd or .txt)".into());
    }
    if std::fs::metadata(&p).map_err(|e| e.to_string())?.len() > 512 * 1024 {
        return Err("That file is too large for a song sheet".into());
    }
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    // Most sheets are UTF-8; older ones are Windows-1252, read here as Latin-1 (close enough for lyrics).
    Ok(String::from_utf8(bytes.clone()).unwrap_or_else(|_| bytes.iter().map(|&b| b as char).collect()))
}
