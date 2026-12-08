//! What every plugin format gives the host: a plugin file listing its instruments, an instrument
//! instance the main thread looks after (window, sound, shutting down), and the voice the audio
//! thread drives. CLAP (plugin.rs, processor.rs) and VST3 (vst3/) each fill these in.

use std::ffi::c_void;
use std::sync::Arc;

/// Largest block passed to a plugin (longer audio blocks are split).
pub const MAX_FRAMES: u32 = 4096;

thread_local! {
    pub static IS_AUDIO_THREAD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub struct Descriptor {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub features: Vec<String>,
}

/// A loaded plugin file.
pub trait Library {
    fn descriptors(&self) -> Vec<Descriptor>;
    /// Make and start instance `id` of the instrument `plugin_id` at this sample rate.
    fn instantiate(&self, id: u32, plugin_id: &str, sample_rate: f64) -> Result<Arc<dyn Instrument>, String>;
}

/// An instance, as the main thread sees it.
pub trait Instrument: Send + Sync {
    fn name(&self) -> &str;
    fn has_gui(&self) -> bool;
    /// Put the plugin's screen in the window `hwnd`; returns its size in pixels.
    fn open_gui(&self, hwnd: *mut c_void, scale: f64) -> Result<(u32, u32), String>;
    fn close_gui(&self);
    fn save_state(&self) -> Result<Vec<u8>, String>;
    fn load_state(&self, data: &[u8]) -> Result<(), String>;
    /// Anything the plugin asked to be done on the main thread.
    fn main_thread_tick(&self) {}
    /// After the audio thread has let go of it.
    fn shut_down(&self);
    /// The audio thread's side (made on the main thread, which may allocate).
    fn voice(self: Arc<Self>) -> Box<dyn Voice>;
}

/// An instance, as the audio thread drives it.
pub trait Voice: Send {
    fn id(&self) -> u32;
    /// A MIDI message on this frame of the next block.
    fn push(&mut self, frame: u32, data: [u8; 3]);
    /// Render `frames` and add the main output into `mix` (interleaved, `channels` wide).
    fn process(&mut self, frames: u32, steady: i64, mix: &mut [f32], channels: usize);
    /// Before the instance is shut down.
    fn stop(&mut self);
}

/// Open a plugin file by its kind (.clap or .vst3).
pub fn open(path: &str) -> Result<Box<dyn Library>, String> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".clap") {
        Ok(Box::new(crate::plugin::ClapLibrary::open(path)?))
    } else if lower.ends_with(".vst3") {
        Ok(Box::new(crate::vst3::Vst3Library::open(path)?))
    } else {
        Err(format!("{path} is not a CLAP or VST3 plugin"))
    }
}

/// Add a plugin's output channels (one buffer each) into an interleaved mix; mono goes to every side.
pub fn mix_into(bus: &[&[f32]], frames: usize, mix: &mut [f32], channels: usize) {
    if bus.is_empty() {
        return;
    }
    for f in 0..frames {
        for c in 0..channels {
            if let Some(v) = bus[c.min(bus.len() - 1)].get(f) {
                mix[f * channels + c] += *v;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixes_mono_to_both_sides_and_stereo_as_is() {
        let mut mix = vec![0.0; 4];
        mix_into(&[&[1.0, 2.0]], 2, &mut mix, 2);
        assert_eq!(mix, [1.0, 1.0, 2.0, 2.0]);
        mix_into(&[&[1.0, 1.0], &[0.5, 0.5]], 2, &mut mix, 2);
        assert_eq!(mix, [2.0, 1.5, 3.0, 2.5]);
    }
}
