//! The audio thread's side of a plugin instance: its buffers, its events for the next block, and
//! the process call (see plugin.rs for the main thread's side).

use crate::clap::*;
use crate::plugin::{Instance, MAX_FRAMES};
use std::ffi::c_void;

unsafe extern "C" fn events_size(list: *const clap_input_events) -> u32 {
    (*((*list).ctx as *const Vec<clap_event_midi>)).len() as u32
}
unsafe extern "C" fn events_get(list: *const clap_input_events, index: u32) -> *const clap_event_header {
    let v = &*((*list).ctx as *const Vec<clap_event_midi>);
    v.get(index as usize).map_or(std::ptr::null(), |e| &e.header)
}
unsafe extern "C" fn out_push(_list: *const clap_output_events, _event: *const clap_event_header) -> bool {
    true // the host does not use what plugins send back
}

/// An instance as the audio thread drives it: its buffers and its started flag.
pub struct Processor {
    pub inst: std::sync::Arc<Instance>,
    started: bool,
    /// One buffer per channel per port: outputs first, then inputs.
    out: Vec<Vec<Vec<f32>>>,
    inp: Vec<Vec<Vec<f32>>>,
    pub events: Vec<clap_event_midi>,
}

impl Processor {
    pub fn new(inst: std::sync::Arc<Instance>) -> Processor {
        let alloc = |ports: &[u32]| ports.iter().map(|&c| (0..c).map(|_| vec![0f32; MAX_FRAMES as usize]).collect()).collect();
        let out = alloc(&inst.outputs);
        let inp = alloc(&inst.inputs);
        Processor { inst, started: false, out, inp, events: Vec::new() }
    }

    pub fn push(&mut self, frame: u32, data: [u8; 3]) {
        self.events.push(clap_event_midi {
            header: clap_event_header {
                size: std::mem::size_of::<clap_event_midi>() as u32,
                time: frame,
                space_id: CLAP_CORE_EVENT_SPACE_ID,
                type_: CLAP_EVENT_MIDI,
                flags: 0,
            },
            port_index: 0,
            data,
        });
    }

    /// Render `frames` (at most MAX_FRAMES) and add the main output into `mix` (interleaved, `channels` wide).
    pub fn process(&mut self, frames: u32, steady: i64, mix: &mut [f32], channels: usize) {
        let plugin = self.inst.raw();
        unsafe {
            let p = &*plugin;
            if !self.started {
                self.started = p.start_processing.is_some_and(|f| f(plugin));
                if !self.started {
                    self.events.clear();
                    return;
                }
            }
            self.events.sort_by_key(|e| e.header.time);
            let mut out_ptrs: Vec<Vec<*mut f32>> = self.out.iter_mut().map(|port| port.iter_mut().map(|c| c.as_mut_ptr()).collect()).collect();
            let mut in_ptrs: Vec<Vec<*mut f32>> = self.inp.iter_mut().map(|port| port.iter_mut().map(|c| { c[..frames as usize].fill(0.0); c.as_mut_ptr() }).collect()).collect();
            let mut outs: Vec<clap_audio_buffer> = out_ptrs.iter_mut().map(|v| clap_audio_buffer { data32: v.as_mut_ptr(), data64: std::ptr::null_mut(), channel_count: v.len() as u32, latency: 0, constant_mask: 0 }).collect();
            let ins: Vec<clap_audio_buffer> = in_ptrs.iter_mut().map(|v| clap_audio_buffer { data32: v.as_mut_ptr(), data64: std::ptr::null_mut(), channel_count: v.len() as u32, latency: 0, constant_mask: 0 }).collect();
            let in_events = clap_input_events { ctx: (&self.events as *const Vec<clap_event_midi>) as *mut c_void, size: Some(events_size), get: Some(events_get) };
            let out_events = clap_output_events { ctx: std::ptr::null_mut(), try_push: Some(out_push) };
            let proc = clap_process {
                steady_time: steady,
                frames_count: frames,
                transport: std::ptr::null(),
                audio_inputs: ins.as_ptr(),
                audio_outputs: outs.as_mut_ptr(),
                audio_inputs_count: ins.len() as u32,
                audio_outputs_count: outs.len() as u32,
                in_events: &in_events,
                out_events: &out_events,
            };
            let status = p.process.map_or(CLAP_PROCESS_ERROR, |f| f(plugin, &proc));
            self.events.clear();
            if status == CLAP_PROCESS_ERROR {
                return;
            }
        }
        let Some(main) = self.out.first() else { return };
        for f in 0..frames as usize {
            for c in 0..channels {
                let src = &main[c.min(main.len().saturating_sub(1))];
                if let Some(v) = src.get(f) {
                    mix[f * channels + c] += *v;
                }
            }
        }
    }

    /// Audio thread, before the instance is shut down.
    pub fn stop(&mut self) {
        if self.started {
            let plugin = self.inst.raw();
            unsafe {
                if let Some(f) = (*plugin).stop_processing {
                    f(plugin);
                }
            }
            self.started = false;
        }
    }
}
