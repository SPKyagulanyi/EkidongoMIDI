//! Audio loops for styles (C2): WAV files kept in the styles folder's "audio" subfolder, named by
//! their content, so a loop shared by several styles is stored once.

use crate::files::styles_dir;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

/// Largest loop accepted (an 8-bar stereo loop at 48 kHz, 24-bit, is about 10 MB).
const MAX_LOOP: u64 = 50 * 1024 * 1024;

fn audio_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = styles_dir(app)?.join("audio");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// A RIFF/WAVE file, by its header.
fn is_wav(bytes: &[u8]) -> bool {
    bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE"
}

/// The stored name for these bytes: "loop-" and the first 12 hex digits of their SHA-256.
fn loop_name(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    let hex: String = hash.iter().take(6).map(|b| format!("{b:02x}")).collect();
    format!("loop-{hex}.wav")
}

fn valid_name(name: &str) -> bool {
    name.len() <= 40
        && name.starts_with("loop-")
        && name.ends_with(".wav")
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
        && name.matches('.').count() == 1
}

/// Copy a WAV the player chose into the loops folder; returns its stored name.
#[tauri::command]
pub fn import_loop_audio(app: AppHandle, path: String) -> Result<String, String> {
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > MAX_LOOP {
        return Err("That file is too big for a loop (50 MB at most).".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if !is_wav(&bytes) {
        return Err("Choose a WAV file (.wav).".into());
    }
    let name = loop_name(&bytes);
    let dest = audio_dir(&app)?.join(&name);
    if !dest.exists() {
        std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    }
    Ok(name)
}

/// A stored loop's bytes, for the loop player (one raw block, not a JSON list of numbers).
#[tauri::command]
pub fn read_loop_audio(app: AppHandle, name: String) -> Result<tauri::ipc::Response, String> {
    if !valid_name(&name) {
        return Err("Invalid loop name".into());
    }
    let bytes = std::fs::read(audio_dir(&app)?.join(&name)).map_err(|_| format!("The audio loop {name} is missing from the styles folder."))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_loops_by_content_and_refuses_odd_names() {
        let wav = b"RIFF\x24\0\0\0WAVEfmt ";
        assert!(is_wav(wav));
        assert!(!is_wav(b"ID3\x04 not a wav file"));
        let n = loop_name(wav);
        assert!(valid_name(&n), "{n}");
        assert_eq!(n, loop_name(wav));
        assert!(!valid_name("../loop-1.wav"));
        assert!(!valid_name("loop-1.wav.exe"));
        assert!(!valid_name("other.wav"));
    }
}
