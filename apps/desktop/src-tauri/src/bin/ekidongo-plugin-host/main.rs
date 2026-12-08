//! EkidongoMIDI's plugin host (C3): plays CLAP instruments for the app, in a process of its own so a
//! plugin that crashes cannot take the band with it.
//!
//! The app starts it with pipes: commands come in on stdin, one JSON object per line (see
//! protocol.rs), and replies go out on stdout the same way. When stdin closes (the app quit or
//! stopped it), every instance is shut down and the host exits.

#![cfg_attr(not(test), windows_subsystem = "windows")]

mod audio;
mod clap;
mod plugin;
mod processor;
mod protocol;
mod win;

use audio::{ms_since, AudioMsg};
use plugin::{Instance, Library};
use protocol::{base64_decode, base64_encode, parse, reply, ClockSync, Command};
use serde_json::json;
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

fn send(v: serde_json::Value) {
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(reply(v).as_bytes());
    let _ = out.flush();
}

struct Host {
    epoch: Instant,
    sample_rate: f64,
    audio_tx: mpsc::Sender<AudioMsg>,
    libs: HashMap<String, Library>,
    instances: HashMap<u32, Arc<Instance>>,
    windows: HashMap<u32, windows::Win32::Foundation::HWND>,
    clock: ClockSync,
    peak: Arc<std::sync::atomic::AtomicU32>,
    late: Arc<std::sync::atomic::AtomicU32>,
    played: Arc<std::sync::atomic::AtomicU32>,
}

impl Host {
    fn library(&mut self, path: &str) -> Result<&Library, String> {
        if !self.libs.contains_key(path) {
            let lib = Library::open(path)?;
            self.libs.insert(path.to_string(), lib);
        }
        Ok(&self.libs[path])
    }

    fn unload(&mut self, id: u32) {
        self.close_window(id);
        let Some(inst) = self.instances.remove(&id) else { return };
        let (tx, rx) = mpsc::channel();
        let _ = self.audio_tx.send(AudioMsg::Remove(id, tx));
        let _ = rx.recv_timeout(Duration::from_secs(2));
        inst.shut_down();
    }

    fn close_window(&mut self, id: u32) {
        if let Some(hwnd) = self.windows.remove(&id) {
            if let Some(inst) = self.instances.get(&id) {
                inst.close_gui();
            }
            win::destroy(hwnd);
        }
    }

    fn handle(&mut self, cmd: Command) {
        match cmd {
            Command::Scan { paths } => {
                let mut found = Vec::new();
                for path in paths {
                    // Said first: if this plugin crashes the host, the app knows which one it was.
                    send(json!({ "scanning": path }));
                    match self.library(&path) {
                        Ok(lib) => {
                            for d in lib.descriptors() {
                                found.push(json!({ "path": path, "id": d.id, "name": d.name, "vendor": d.vendor, "features": d.features }));
                            }
                        }
                        Err(e) => found.push(json!({ "path": path, "error": e })),
                    }
                }
                send(json!({ "reply": "scan", "plugins": found }));
            }
            Command::Load { id, path, plugin } => {
                self.unload(id);
                let sr = self.sample_rate;
                let result = self.library(&path).and_then(|lib| Instance::new(lib, id, &plugin, sr));
                match result {
                    Ok(inst) => {
                        let inst = Arc::new(inst);
                        send(json!({ "reply": "load", "id": id, "name": inst.name, "gui": inst.has_gui() }));
                        self.instances.insert(id, inst.clone());
                        let _ = self.audio_tx.send(AudioMsg::Add(inst));
                    }
                    Err(e) => send(json!({ "reply": "load", "id": id, "error": e })),
                }
            }
            Command::Unload { id } => self.unload(id),
            Command::Ev { now, ev } => {
                self.clock.note(ms_since(self.epoch), now);
                for (id, t, s, d1, d2) in ev {
                    let _ = self.audio_tx.send(AudioMsg::Event { id, t: self.clock.ours(t), data: [s, d1, d2] });
                }
            }
            Command::Gui { id, show, title } => {
                if !show {
                    return self.close_window(id);
                }
                if let Some(&hwnd) = self.windows.get(&id) {
                    return win::front(hwnd); // already open: bring it forward
                }
                let Some(inst) = self.instances.get(&id).cloned() else { return };
                let opened = win::create(title.as_deref().unwrap_or(&inst.name)).and_then(|hwnd| match inst.open_gui(hwnd.0, win::scale(hwnd)) {
                    Ok((w, h)) => {
                        win::show(hwnd, w, h);
                        Ok(hwnd)
                    }
                    Err(e) => {
                        win::destroy(hwnd);
                        Err(e)
                    }
                });
                match opened {
                    Ok(hwnd) => {
                        self.windows.insert(id, hwnd);
                        send(json!({ "reply": "gui", "id": id, "open": true }));
                    }
                    Err(e) => send(json!({ "reply": "gui", "id": id, "error": e })),
                }
            }
            Command::Save { id } => match self.instances.get(&id).map(|i| i.save_state()) {
                Some(Ok(data)) => send(json!({ "reply": "state", "id": id, "data": base64_encode(&data) })),
                Some(Err(e)) => send(json!({ "reply": "state", "id": id, "error": e })),
                None => {}
            },
            Command::Restore { id, data } => {
                let r = base64_decode(&data).and_then(|bytes| self.instances.get(&id).ok_or_else(|| "no such instance".to_string())?.load_state(&bytes));
                send(json!({ "reply": "restore", "id": id, "error": r.err() }));
            }
            Command::Meter => {
                let peak = f32::from_bits(self.peak.swap(0, Ordering::Relaxed));
                let late = self.late.swap(0, Ordering::Relaxed);
                let played = self.played.swap(0, Ordering::Relaxed);
                send(json!({ "reply": "meter", "peak": peak, "late": late, "played": played }));
            }
            Command::Panic => {
                let _ = self.audio_tx.send(AudioMsg::Panic);
            }
        }
    }

    fn tick(&mut self) {
        for hwnd in win::pump() {
            if let Some((&id, _)) = self.windows.iter().find(|(_, h)| h.0 as isize == hwnd) {
                self.close_window(id);
                send(json!({ "reply": "gui", "id": id, "open": false }));
            }
        }
        for inst in self.instances.values() {
            inst.main_thread_tick();
            if inst.requests.restart.swap(false, Ordering::AcqRel) {
                eprintln!("{} asked for a restart (not supported yet)", inst.name);
            }
        }
    }
}

fn main() {
    plugin::mark_main_thread();
    win::dpi_aware();
    let epoch = Instant::now();
    let (audio_tx, audio_rx) = mpsc::channel();
    let audio = match audio::start(epoch, audio_rx) {
        Ok(a) => a,
        Err(e) => {
            send(json!({ "reply": "ready", "error": e }));
            return;
        }
    };
    if let Err(e) = win::register() {
        eprintln!("{e}");
    }
    send(json!({ "reply": "ready", "sampleRate": audio.sample_rate }));
    let (cmd_tx, cmd_rx) = mpsc::channel::<Option<String>>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            match line {
                Ok(l) => {
                    if cmd_tx.send(Some(l)).is_err() {
                        return;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = cmd_tx.send(None);
    });
    let mut host = Host { epoch, sample_rate: audio.sample_rate, audio_tx, libs: HashMap::new(), instances: HashMap::new(), windows: HashMap::new(), clock: ClockSync::default(), peak: audio.peak.clone(), late: audio.late.clone(), played: audio.played.clone() };
    let mut last_latency = 0u32;
    'run: loop {
        loop {
            match cmd_rx.try_recv() {
                Ok(Some(line)) => match parse(&line) {
                    Ok(cmd) => host.handle(cmd),
                    Err(e) => send(json!({ "reply": "error", "error": e })),
                },
                Ok(None) | Err(mpsc::TryRecvError::Disconnected) => break 'run,
                Err(mpsc::TryRecvError::Empty) => break,
            }
        }
        host.tick();
        let lat = audio.latency_us.load(Ordering::Relaxed);
        if lat.abs_diff(last_latency) > 2000 {
            last_latency = lat;
            send(json!({ "reply": "latency", "ms": lat as f64 / 1000.0 }));
        }
        std::thread::sleep(Duration::from_millis(3));
    }
    let ids: Vec<u32> = host.instances.keys().copied().collect();
    for id in ids {
        host.unload(id);
    }
    drop(audio.stream);
}
