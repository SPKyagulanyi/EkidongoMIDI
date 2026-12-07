//! The built-in sound: the SoundFont (download, check, read) and Windows' speaker it plays through.

use crate::AppState;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

/// MuseScore General 0.2.0 (MIT, from FluidR3), downloaded once on request and checked byte for byte.
const SOUNDFONT_URL: &str = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3";
const SOUNDFONT_SHA256: &str = "5b85b6c2c61d10b2b91cddd41efcce7b25cd31c8271d511c73afafbef20b6fa3";
const SOUNDFONT_FILE: &str = "MuseScore_General.sf3";
/// Largest SoundFont we load (a big piano bank can be several hundred MB).
const MAX_SOUNDFONT: u64 = 2 * 1024 * 1024 * 1024;

fn sounds_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("sounds");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[derive(Serialize)]
pub struct SoundfontStatus {
    pub installed: bool,
    /// Bytes of an unfinished download that the next download continues from.
    pub partial: u64,
}

/// Whether the built-in SoundFont is installed, and how much of an unfinished download is kept.
#[tauri::command]
pub fn builtin_soundfont_status(app: AppHandle) -> Result<SoundfontStatus, String> {
    let dir = sounds_dir(&app)?;
    let partial = std::fs::metadata(dir.join(format!("{SOUNDFONT_FILE}.part"))).map(|m| m.len()).unwrap_or(0);
    Ok(SoundfontStatus { installed: dir.join(SOUNDFONT_FILE).is_file(), partial })
}

#[tauri::command]
pub fn cancel_soundfont_download(state: State<'_, AppState>) {
    state.cancel_download.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    received: u64,
    total: Option<u64>,
}

/// Download the built-in SoundFont, reporting progress ("soundfont-progress"), and keep it only if
/// its SHA-256 matches; a partial or altered file is never used. An unfinished download (cancelled,
/// or cut off by a slow connection) is continued from where it stopped, not started again.
#[tauri::command]
pub async fn download_builtin_soundfont(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering;
    // The same TLS provider as Tauri's updater. rustls 0.23.48 marks it deprecated for lacking
    // post-quantum key exchange; that does not matter for a public file checked by its SHA-256, and
    // the alternative (aws-lc-rs) needs a C toolchain with CMake and NASM to build on Windows.
    #[allow(deprecated)]
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    state.cancel_download.store(false, Ordering::SeqCst);
    let dir = sounds_dir(&app)?;
    let part = dir.join(format!("{SOUNDFONT_FILE}.part"));

    // What we already have counts towards the checksum.
    let mut hash = Sha256::new();
    let mut have: u64 = 0;
    if let Ok(mut f) = std::fs::File::open(&part) {
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            have += n as u64;
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("EkidongoMIDI")
        .connect_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(SOUNDFONT_URL);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut res = req
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not download the sounds: {e}"))?;
    let resumed = have > 0 && res.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if have > 0 && !resumed {
        // The server sent the whole file again: start over.
        hash = Sha256::new();
        have = 0;
    }
    let total = res.content_length().map(|n| n + have);
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(&part)
        .map_err(|e| e.to_string())?;
    let mut received = have;
    let mut last_report = 0u64;
    let _ = app.emit("soundfont-progress", DownloadProgress { received, total });
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("The download stopped: {e}. Press Download to continue."))? {
        if state.cancel_download.load(Ordering::SeqCst) {
            return Err("Download paused. Press Download to continue where it stopped.".into());
        }
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        hash.update(&chunk);
        received += chunk.len() as u64;
        if received - last_report >= 256 * 1024 || Some(received) == total {
            last_report = received;
            let _ = app.emit("soundfont-progress", DownloadProgress { received, total });
        }
    }
    drop(file);
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if digest != SOUNDFONT_SHA256 {
        let _ = std::fs::remove_file(&part);
        return Err("The downloaded sounds did not match the expected file, so they were not used. Please try again.".into());
    }
    std::fs::rename(&part, dir.join(SOUNDFONT_FILE)).map_err(|e| e.to_string())
}

/// Read a SoundFont as raw bytes (an ArrayBuffer in the window): the built-in one when no path is
/// given, otherwise a .sf2 / .sf3 / .dls file the player chose.
#[tauri::command]
pub fn read_soundfont(app: AppHandle, path: Option<String>) -> Result<tauri::ipc::Response, String> {
    let p = match path {
        None => sounds_dir(&app)?.join(SOUNDFONT_FILE),
        Some(path) => {
            let p = std::path::PathBuf::from(path);
            let ok = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| ["sf2", "sf3", "dls"].iter().any(|a| e.eq_ignore_ascii_case(a)))
                .unwrap_or(false);
            if !ok {
                return Err("Choose a SoundFont file (.sf2, .sf3 or .dls)".into());
            }
            p
        }
    };
    let len = std::fs::metadata(&p).map_err(|_| "The sounds are not installed yet.".to_string())?.len();
    if len > MAX_SOUNDFONT {
        return Err("That SoundFont is too large (over 2 GB).".into());
    }
    Ok(tauri::ipc::Response::new(std::fs::read(p).map_err(|e| e.to_string())?))
}

// ---------- Built-in sound: which speaker Windows plays it through ----------

/// The name of Windows' default speaker (the built-in sound plays there), e.g.
/// "Line (2- Roland Digital Piano)". None if it can't be read.
#[tauri::command]
pub fn default_audio_output() -> Option<String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
        use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let speaker = devices.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let props = speaker.OpenPropertyStore(STGM_READ).ok()?;
        let name = props.GetValue(&PKEY_Device_FriendlyName).ok()?.to_string();
        if name.is_empty() { None } else { Some(name) }
    }
    #[cfg(not(windows))]
    None
}

/// Open Windows' sound settings, where the player picks the speaker (for example the piano's).
#[tauri::command]
pub fn open_sound_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe").arg("ms-settings:sound").spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}
