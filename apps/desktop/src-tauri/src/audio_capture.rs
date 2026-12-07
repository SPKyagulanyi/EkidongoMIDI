//! Records an audio input (the piano's own USB audio, "Line (Roland Digital Piano)") to a 16-bit WAV
//! in the recordings folder: what the player actually heard, at full quality. WASAPI through cpal;
//! one recording at a time.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;
use std::io::{Seek, SeekFrom, Write};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread::JoinHandle;
use tauri::AppHandle;

/// Longest recording kept (a whole service); the file is closed there.
const MAX_SECONDS: u64 = 3 * 60 * 60;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInfo {
    file: String,
    device: String,
    seconds: f64,
    /// Loudest sample, in dB below full scale (-90 for silence).
    peak_db: f64,
}

struct Running {
    stop: mpsc::Sender<()>,
    join: JoinHandle<Result<CaptureInfo, String>>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

/// A device's names as Windows shows them: the full one ("Line (2- Roland Digital Piano)") first,
/// then the short name ("Line") and the device's own ("Roland Digital Piano").
fn names(d: &cpal::Device) -> Vec<String> {
    let Ok(x) = d.description() else { return Vec::new() };
    let mut out: Vec<String> = x.extended().to_vec();
    out.push(x.name().to_string());
    out.extend(x.driver().map(str::to_string));
    out
}

/// Every audio input Windows offers, by its full name.
#[tauri::command]
pub fn audio_inputs() -> Vec<String> {
    cpal::default_host()
        .input_devices()
        .map(|ds| ds.filter_map(|d| names(&d).into_iter().next()).collect())
        .unwrap_or_default()
}

fn find_input(hint: &str) -> Result<(cpal::Device, String), String> {
    let want = hint.to_lowercase();
    cpal::default_host()
        .input_devices()
        .map_err(|e| e.to_string())?
        .find_map(|d| {
            let n = names(&d);
            n.iter().any(|x| x.to_lowercase().contains(&want)).then(|| (d, n[0].clone()))
        })
        .ok_or_else(|| format!("No audio input like \"{hint}\""))
}

fn wav_header(rate: u32, channels: u16, data_bytes: u32) -> [u8; 44] {
    let mut h = [0u8; 44];
    let block = channels * 2;
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36 + data_bytes).to_le_bytes());
    h[8..16].copy_from_slice(b"WAVEfmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
    h[22..24].copy_from_slice(&channels.to_le_bytes());
    h[24..28].copy_from_slice(&rate.to_le_bytes());
    h[28..32].copy_from_slice(&(rate * u32::from(block)).to_le_bytes());
    h[32..34].copy_from_slice(&block.to_le_bytes());
    h[34..36].copy_from_slice(&16u16.to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    h
}

/// The open WAV file, with how many samples went in and the loudest one.
struct Writer {
    out: std::fs::File,
    written: u64,
    peak: i32,
}

impl Writer {
    fn write(&mut self, block: &[i16]) -> Result<(), String> {
        self.peak = block.iter().fold(self.peak, |p, &s| p.max(i32::from(s).abs()));
        self.written += block.len() as u64;
        let bytes: Vec<u8> = block.iter().flat_map(|s| s.to_le_bytes()).collect();
        self.out.write_all(&bytes).map_err(|e| e.to_string())
    }
}

fn to_i16(x: f32) -> i16 {
    (x.clamp(-1.0, 1.0) * 32767.0).round() as i16
}

/// Start recording `hint` (part of the input's name) into the recordings folder as `file`.
/// Returns the input's full name once sound is flowing.
#[tauri::command]
pub fn start_audio_capture(app: AppHandle, hint: String, file: String) -> Result<String, String> {
    let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
    if running.is_some() {
        return Err("Already recording audio".into());
    }
    let path = crate::recordings::audio_path(&app, &file)?;
    let (device, name) = find_input(&hint)?;
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let device_name = name.clone();
    let join = std::thread::spawn(move || -> Result<CaptureInfo, String> {
        let fail = |e: String, ready: &mpsc::Sender<Result<(), String>>| {
            let _ = ready.send(Err(e.clone()));
            e
        };
        let config = device.default_input_config().map_err(|e| fail(e.to_string(), &ready_tx))?;
        let rate = config.sample_rate();
        let channels = config.channels();
        let (tx, rx) = mpsc::channel::<Vec<i16>>();
        let err = |e: cpal::StreamError| eprintln!("[audio] capture error: {e}");
        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => {
                let tx = tx.clone();
                device.build_input_stream(&config.config(), move |d: &[f32], _: &_| { let _ = tx.send(d.iter().map(|&x| to_i16(x)).collect()); }, err, None)
            }
            cpal::SampleFormat::I16 => {
                let tx = tx.clone();
                device.build_input_stream(&config.config(), move |d: &[i16], _: &_| { let _ = tx.send(d.to_vec()); }, err, None)
            }
            other => return Err(fail(format!("Unsupported audio format {other:?}"), &ready_tx)),
        }
        .map_err(|e| fail(e.to_string(), &ready_tx))?;
        drop(tx);
        let mut out = std::fs::File::create(&path).map_err(|e| fail(e.to_string(), &ready_tx))?;
        out.write_all(&wav_header(rate, channels, 0)).map_err(|e| fail(e.to_string(), &ready_tx))?;
        stream.play().map_err(|e| fail(e.to_string(), &ready_tx))?;
        let _ = ready_tx.send(Ok(()));

        let max_samples = MAX_SECONDS * u64::from(rate) * u64::from(channels);
        let mut w = Writer { out, written: 0, peak: 0 };
        while stop_rx.try_recv().is_err() && w.written < max_samples {
            match rx.recv_timeout(std::time::Duration::from_millis(50)) {
                Ok(block) => w.write(&block)?,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        drop(stream);
        while let Ok(block) = rx.try_recv() {
            w.write(&block)?;
        }
        let data_bytes = u32::try_from(w.written * 2).unwrap_or(u32::MAX);
        w.out.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        w.out.write_all(&wav_header(rate, channels, data_bytes)).map_err(|e| e.to_string())?;
        let (written, peak) = (w.written, w.peak);
        let peak_db = if peak == 0 { -90.0 } else { 20.0 * (f64::from(peak) / 32767.0).log10() };
        Ok(CaptureInfo { file, device: device_name, seconds: written as f64 / f64::from(rate) / f64::from(channels), peak_db })
    });
    match ready_rx.recv() {
        Ok(Ok(())) => {
            *running = Some(Running { stop: stop_tx, join });
            Ok(name)
        }
        Ok(Err(e)) => Err(e),
        Err(_) => Err(join.join().map_err(|_| "Audio capture stopped".to_string())?.err().unwrap_or_default()),
    }
}

/// Stop recording and close the file. Nothing running: None.
#[tauri::command]
pub fn stop_audio_capture() -> Result<Option<CaptureInfo>, String> {
    let Some(r) = RUNNING.lock().map_err(|e| e.to_string())?.take() else { return Ok(None) };
    let _ = r.stop.send(());
    r.join.join().map_err(|_| "Audio capture failed".to_string())?.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_describes_16_bit_pcm() {
        let h = wav_header(48000, 2, 1000);
        assert_eq!(&h[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(h[4..8].try_into().unwrap()), 1036);
        assert_eq!(u32::from_le_bytes(h[24..28].try_into().unwrap()), 48000);
        assert_eq!(u32::from_le_bytes(h[28..32].try_into().unwrap()), 192000);
        assert_eq!(u16::from_le_bytes(h[32..34].try_into().unwrap()), 4);
        assert_eq!(u32::from_le_bytes(h[40..44].try_into().unwrap()), 1000);
    }

    #[test]
    fn samples_are_clipped_not_wrapped() {
        assert_eq!(to_i16(2.0), 32767);
        assert_eq!(to_i16(-2.0), -32767);
        assert_eq!(to_i16(0.0), 0);
    }
}
