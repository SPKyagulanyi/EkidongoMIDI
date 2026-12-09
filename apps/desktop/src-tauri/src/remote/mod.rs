//! Phone remote: a small web server on the local network (off until the player turns it on in
//! Settings). The phone opens the page from a QR code, enters the PIN, and gets Start/Stop, the
//! sections, registrations and songs. Actions reach the window as "remote-action", which runs them
//! like a pedal press; the window sends the band's state with `remote_state` for the phone to show.

mod gate;
mod http;

use crate::AppState;
use gate::Gate;
use http::{parse_request, route, Response, MAX_REQUEST};
use serde::Serialize;
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// The port tried first, so a phone's bookmark keeps working; another is used if it is taken.
const PREFERRED_PORT: u16 = 8765;

struct Shared {
    pin: String,
    state: Mutex<String>,
    gate: Mutex<Gate>,
}

pub(crate) struct Server {
    stop: Arc<AtomicBool>,
    shared: Arc<Shared>,
    /// The thread that owns the listening socket; the port is free again once it has ended.
    listener: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Server {
    /// Waits for the listener to close (a few ms), so a restart (New PIN) gets the same port back
    /// and the phone's bookmark keeps working.
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.listener.take() {
            let _ = t.join();
        }
    }
}

#[derive(Serialize)]
pub struct RemoteInfo {
    /// The address to open on the phone (without the PIN).
    url: String,
    /// The QR code (an SVG) for the address with the PIN, so scanning it needs no typing.
    qr: String,
}

/// This computer's address on the local network: the one its traffic leaves from. Nothing is sent.
fn lan_ip() -> Option<std::net::IpAddr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.168.0.1:80").or_else(|_| s.connect("8.8.8.8:80")).ok()?;
    let ip = s.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

fn qr_svg(text: &str) -> Result<String, String> {
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M).map_err(|e| e.to_string())?;
    Ok(code.render::<qrcode::render::svg::Color>().min_dimensions(200, 200).quiet_zone(true).build())
}

fn serve(mut stream: TcpStream, from: IpAddr, shared: &Shared, app: &AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    let req = loop {
        if let Some(r) = parse_request(&buf) {
            break r;
        }
        if buf.len() > MAX_REQUEST {
            let _ = stream.write_all(&Response { status: 413, content_type: "text/plain", body: vec![] }.to_bytes());
            return;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let state = shared.state.lock().map(|s| s.clone()).unwrap_or_default();
    let (resp, action) = {
        let Ok(mut gate) = shared.gate.lock() else { return };
        route(&req, from, &mut gate, &shared.pin, &state, Instant::now())
    };
    if let Some(a) = action {
        let _ = app.emit("remote-action", a);
    }
    let _ = stream.write_all(&resp.to_bytes());
}

/// Start the remote with this PIN (a running one is stopped first).
#[tauri::command]
pub fn start_remote(app: AppHandle, state: State<'_, AppState>, pin: String) -> Result<RemoteInfo, String> {
    if pin.len() < 4 || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err("The PIN must be at least 4 digits.".into());
    }
    let mut guard = state.remote.lock().map_err(|e| e.to_string())?;
    guard.take();
    let ip = lan_ip().ok_or("This computer is not on a network. Connect it and the phone to the same Wi-Fi (or the phone's hotspot) and try again.")?;
    let listener = TcpListener::bind(("0.0.0.0", PREFERRED_PORT))
        .or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
        .map_err(|e| format!("Could not start the phone remote: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let url = format!("http://{ip}:{port}/");
    let qr = qr_svg(&format!("{url}#pin={pin}"))?;
    let stop = Arc::new(AtomicBool::new(false));
    let shared = Arc::new(Shared { pin, state: Mutex::new("{}".into()), gate: Mutex::new(Gate::default()) });
    let (stop2, shared2) = (stop.clone(), shared.clone());
    let accept_thread = std::thread::Builder::new()
        .name("phone-remote".into())
        .spawn(move || {
            while !stop2.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, peer)) => {
                        let _ = stream.set_nonblocking(false);
                        let (shared, app) = (shared2.clone(), app.clone());
                        let _ = std::thread::Builder::new().name("phone-remote-req".into()).spawn(move || serve(stream, peer.ip(), &shared, &app));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(30)),
                    Err(_) => std::thread::sleep(Duration::from_millis(200)),
                }
            }
        })
        .map_err(|e| e.to_string())?;
    crate::applog::info(&format!("phone remote on at {url}"));
    *guard = Some(Server { stop, shared, listener: Some(accept_thread) });
    Ok(RemoteInfo { url, qr })
}

#[tauri::command]
pub fn stop_remote(state: State<'_, AppState>) -> Result<(), String> {
    if state.remote.lock().map_err(|e| e.to_string())?.take().is_some() {
        crate::applog::info("phone remote off");
    }
    Ok(())
}

/// The band's state as the phone shows it (a JSON text made by the window).
#[tauri::command]
pub fn remote_state(state: State<'_, AppState>, json: String) -> Result<(), String> {
    let guard = state.remote.lock().map_err(|e| e.to_string())?;
    if let Some(server) = guard.as_ref() {
        if let Ok(mut s) = server.shared.state.lock() {
            *s = json;
        }
    }
    Ok(())
}
