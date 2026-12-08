//! The plugin host's sound: one output stream on Windows' speaker (cpal, WASAPI). The audio thread
//! owns every running instance's `Processor`; the main thread sends it instances and events.
//!
//! Each block knows when its first frame will be heard (cpal's playback timestamp), so an event due
//! at time t lands on the frame that is heard at t: the speaker's delay is allowed for, as long as
//! the event arrives early enough (the app works far enough ahead for that).

use crate::plugin::{Instance, IS_AUDIO_THREAD, MAX_FRAMES};
use crate::processor::Processor;
use crate::protocol::frame_in_block;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Arc;
use std::time::Instant;

pub enum AudioMsg {
    Add(Arc<Instance>),
    /// Stop processing it; the sender is told when it is safe to shut it down.
    Remove(u32, Sender<()>),
    /// An event for instance `id`, due at `t` ms on our clock.
    Event { id: u32, t: f64, data: [u8; 3] },
    Panic,
}

pub struct Audio {
    pub stream: cpal::Stream,
    pub sample_rate: f64,
    /// The speaker's delay last measured, in µs.
    pub latency_us: Arc<AtomicU32>,
    /// The loudest sample since it was last read (f32 bits).
    pub peak: Arc<AtomicU32>,
    /// Events that arrived after their moment (played at once), and all events, since last read.
    pub late: Arc<AtomicU32>,
    pub played: Arc<AtomicU32>,
}

pub fn ms_since(epoch: Instant) -> f64 {
    epoch.elapsed().as_secs_f64() * 1000.0
}

struct Engine {
    epoch: Instant,
    sample_rate: f64,
    channels: usize,
    rx: Receiver<AudioMsg>,
    procs: Vec<Processor>,
    pending: Vec<(u32, f64, [u8; 3])>,
    steady: i64,
    latency_us: Arc<AtomicU32>,
    peak: Arc<AtomicU32>,
    late: Arc<AtomicU32>,
    played: Arc<AtomicU32>,
    scratch: Vec<f32>,
}

impl Engine {
    fn render(&mut self, out: &mut [f32], latency_ms: f64) {
        IS_AUDIO_THREAD.with(|c| c.set(true));
        while let Ok(m) = self.rx.try_recv() {
            match m {
                AudioMsg::Add(inst) => self.procs.push(Processor::new(inst)),
                AudioMsg::Remove(id, done) => {
                    self.procs.retain_mut(|p| {
                        if p.inst.id != id {
                            return true;
                        }
                        p.stop();
                        false
                    });
                    self.pending.retain(|e| e.0 != id);
                    let _ = done.send(());
                }
                AudioMsg::Event { id, t, data } => self.pending.push((id, t, data)),
                AudioMsg::Panic => {
                    self.pending.clear();
                    for p in &mut self.procs {
                        for ch in 0..16u8 {
                            p.push(0, [0xB0 | ch, 123, 0]);
                            p.push(0, [0xB0 | ch, 120, 0]);
                        }
                    }
                }
            }
        }
        out.fill(0.0);
        let frames_total = (out.len() / self.channels) as u32;
        let heard = ms_since(self.epoch) + latency_ms;
        self.latency_us.store((latency_ms * 1000.0) as u32, Ordering::Relaxed);
        let mut done = 0u32;
        while done < frames_total {
            let frames = (frames_total - done).min(MAX_FRAMES);
            let block_heard = heard + done as f64 * 1000.0 / self.sample_rate;
            // Events due in this block go to their instance, on their frame.
            let (sr, procs, late, played) = (self.sample_rate, &mut self.procs, &self.late, &self.played);
            self.pending.retain(|&(id, t, data)| match frame_in_block(t, block_heard, sr, frames) {
                Some(f) => {
                    played.fetch_add(1, Ordering::Relaxed);
                    if t < block_heard - 1.0 {
                        late.fetch_add(1, Ordering::Relaxed);
                    }
                    if let Some(p) = procs.iter_mut().find(|p| p.inst.id == id) {
                        p.push(f, data);
                    }
                    false
                }
                None => true,
            });
            let len = frames as usize * self.channels;
            self.scratch.resize(len, 0.0);
            self.scratch.fill(0.0);
            for p in &mut self.procs {
                p.process(frames, self.steady, &mut self.scratch[..len], self.channels);
            }
            let start = done as usize * self.channels;
            out[start..start + len].copy_from_slice(&self.scratch[..len]);
            let loudest = self.scratch[..len].iter().fold(0f32, |m, s| m.max(s.abs()));
            if loudest > f32::from_bits(self.peak.load(Ordering::Relaxed)) {
                self.peak.store(loudest.to_bits(), Ordering::Relaxed);
            }
            self.steady += frames as i64;
            done += frames;
        }
    }
}

/// Open Windows' speaker and start the audio thread.
pub fn start(epoch: Instant, rx: Receiver<AudioMsg>) -> Result<Audio, String> {
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or("no speaker found")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let sample_rate = config.sample_rate() as f64;
    let channels = config.channels() as usize;
    let latency_us = Arc::new(AtomicU32::new(0));
    let peak = Arc::new(AtomicU32::new(0));
    let (late, played) = (Arc::new(AtomicU32::new(0)), Arc::new(AtomicU32::new(0)));
    let mut engine = Engine { epoch, sample_rate, channels, rx, procs: Vec::new(), pending: Vec::new(), steady: 0, latency_us: latency_us.clone(), peak: peak.clone(), late: late.clone(), played: played.clone(), scratch: Vec::new() };
    let err = |e: cpal::StreamError| eprintln!("audio: {e}");
    let latency_of = |info: &cpal::OutputCallbackInfo| {
        let ts = info.timestamp();
        ts.playback.duration_since(&ts.callback).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
    };
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => device.build_output_stream(&config.config(), move |out: &mut [f32], info| engine.render(out, latency_of(info)), err, None),
        cpal::SampleFormat::I16 => {
            let mut buf = Vec::new();
            device.build_output_stream(
                &config.config(),
                move |out: &mut [i16], info| {
                    buf.resize(out.len(), 0.0);
                    engine.render(&mut buf, latency_of(info));
                    for (o, s) in out.iter_mut().zip(&buf) {
                        *o = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
                    }
                },
                err,
                None,
            )
        }
        f => return Err(format!("the speaker wants {f:?} samples, which the plugin host cannot make")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(Audio { stream, sample_rate, latency_us, peak, late, played })
}
