//! A VST3 instance on the audio thread. VST3 has no MIDI messages: notes become note events, and
//! controllers, pitch bend and aftertouch become the parameters the plugin maps them to. All
//! Notes Off (and All Sound Off) end the notes this voice knows are sounding.

use super::instance::{Vst3Instance, AFTERTOUCH, MAPPED, PITCH_BEND};
use super::objects::{EventList, ParamChanges};
use crate::instrument::{mix_into, Voice, MAX_FRAMES};
use std::sync::Arc;
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::ComWrapper;

/// What one MIDI message becomes.
#[derive(Debug, PartialEq)]
pub enum Action {
    NoteOn { ch: u8, key: u8, vel: f32 },
    NoteOff { ch: u8, key: u8 },
    /// Controller slot (0-127, AFTERTOUCH, PITCH_BEND) and its value 0..1.
    Control { ch: u8, slot: usize, value: f64 },
    AllNotesOff { ch: u8 },
    None,
}

pub fn translate(data: [u8; 3]) -> Action {
    let ch = data[0] & 0x0f;
    match data[0] & 0xf0 {
        0x90 if data[2] > 0 => Action::NoteOn { ch, key: data[1] & 0x7f, vel: data[2] as f32 / 127.0 },
        0x80 | 0x90 => Action::NoteOff { ch, key: data[1] & 0x7f },
        0xb0 if data[1] == 120 || data[1] == 123 => Action::AllNotesOff { ch },
        0xb0 => Action::Control { ch, slot: (data[1] & 0x7f) as usize, value: data[2] as f64 / 127.0 },
        0xd0 => Action::Control { ch, slot: AFTERTOUCH, value: data[1] as f64 / 127.0 },
        0xe0 => Action::Control { ch, slot: PITCH_BEND, value: ((data[2] as u32) << 7 | data[1] as u32) as f64 / 16383.0 },
        _ => Action::None,
    }
}

pub struct Vst3Voice {
    inst: Arc<Vst3Instance>,
    started: bool,
    _out: Vec<Vec<Vec<f32>>>,
    _inp: Vec<Vec<Vec<f32>>>,
    out_ptrs: Vec<Vec<*mut f32>>,
    _in_ptrs: Vec<Vec<*mut f32>>,
    out_bufs: Vec<AudioBusBuffers>,
    in_bufs: Vec<AudioBusBuffers>,
    events: ComWrapper<EventList>,
    out_events: ComWrapper<EventList>,
    params: ComWrapper<ParamChanges>,
    out_params: ComWrapper<ParamChanges>,
    context: ProcessContext,
    /// Keys sounding per channel (bit = key).
    sounding: [u128; 16],
}

// Raw buffer pointers point into this voice's own buffers, which never move or grow.
unsafe impl Send for Vst3Voice {}

/// Per bus: its channel buffers, pointers to them, and the bus as VST3 sees it.
type Buses = (Vec<Vec<Vec<f32>>>, Vec<Vec<*mut f32>>, Vec<AudioBusBuffers>);

fn buses(channels: &[i32]) -> Buses {
    let mut data: Vec<Vec<Vec<f32>>> = channels.iter().map(|&c| (0..c.max(0)).map(|_| vec![0f32; MAX_FRAMES as usize]).collect()).collect();
    let mut ptrs: Vec<Vec<*mut f32>> = data.iter_mut().map(|bus| bus.iter_mut().map(|c| c.as_mut_ptr()).collect()).collect();
    let bufs = ptrs
        .iter_mut()
        .map(|p| AudioBusBuffers { numChannels: p.len() as int32, silenceFlags: 0, __field0: AudioBusBuffers__type0 { channelBuffers32: p.as_mut_ptr() } })
        .collect();
    (data, ptrs, bufs)
}

impl Vst3Voice {
    pub fn new(inst: Arc<Vst3Instance>) -> Vst3Voice {
        let (out, out_ptrs, out_bufs) = buses(&inst.outputs);
        let (inp, in_ptrs, in_bufs) = buses(&inst.inputs);
        let mut context: ProcessContext = unsafe { std::mem::zeroed() };
        context.sampleRate = inst.sample_rate;
        context.tempo = 120.0;
        context.timeSigNumerator = 4;
        context.timeSigDenominator = 4;
        context.state = (ProcessContext_::StatesAndFlags_::kTempoValid | ProcessContext_::StatesAndFlags_::kTimeSigValid) as uint32;
        Vst3Voice {
            inst,
            started: false,
            _out: out,
            _inp: inp,
            out_ptrs,
            _in_ptrs: in_ptrs,
            out_bufs,
            in_bufs,
            events: EventList::new(true),
            out_events: EventList::new(false),
            params: ParamChanges::new(),
            out_params: ParamChanges::new(),
            context,
            sounding: [0; 16],
        }
    }

    fn note(&mut self, frame: u32, on: bool, ch: u8, key: u8, vel: f32) {
        let __field0 = if on {
            Event__type0 { noteOn: NoteOnEvent { channel: ch as int16, pitch: key as int16, tuning: 0.0, velocity: vel, length: 0, noteId: -1 } }
        } else {
            Event__type0 { noteOff: NoteOffEvent { channel: ch as int16, pitch: key as int16, velocity: 0.0, noteId: -1, tuning: 0.0 } }
        };
        let r#type = if on { Event_::EventTypes_::kNoteOnEvent } else { Event_::EventTypes_::kNoteOffEvent } as uint16;
        let e = Event { busIndex: 0, sampleOffset: frame as int32, ppqPosition: 0.0, flags: Event_::EventFlags_::kIsLive as uint16, r#type, __field0 };
        unsafe { (*self.events.events.get()).push(e) };
        let bit = 1u128 << key;
        if on {
            self.sounding[ch as usize] |= bit;
        } else {
            self.sounding[ch as usize] &= !bit;
        }
    }
}

impl Voice for Vst3Voice {
    fn id(&self) -> u32 {
        self.inst.id
    }

    fn push(&mut self, frame: u32, data: [u8; 3]) {
        match translate(data) {
            Action::NoteOn { ch, key, vel } => self.note(frame, true, ch, key, vel),
            Action::NoteOff { ch, key } => self.note(frame, false, ch, key, 0.0),
            Action::AllNotesOff { ch } => {
                let keys = self.sounding[ch as usize];
                for key in (0..128u8).filter(|k| keys & (1u128 << k) != 0) {
                    self.note(frame, false, ch, key, 0.0);
                }
            }
            Action::Control { ch, slot, value } => {
                if let Some(id) = self.inst.midi_map[ch as usize * MAPPED + slot] {
                    self.params.add(id, frame as i32, value);
                }
            }
            Action::None => {}
        }
    }

    fn process(&mut self, frames: u32, steady: i64, mix: &mut [f32], channels: usize) {
        let processor = &self.inst.processor;
        unsafe {
            if !self.started {
                processor.setProcessing(1); // some plugins answer "not implemented": still fine
                self.started = true;
            }
            if let Ok(mut edits) = self.inst.edits.try_lock() {
                for (id, v) in edits.drain(..) {
                    self.params.add(id, 0, v);
                }
            }
            (*self.events.events.get()).sort_by_key(|e| e.sampleOffset);
            self.context.projectTimeSamples = steady;
            self.context.continousTimeSamples = steady;
            let list = |w: &ComWrapper<EventList>| w.as_com_ref::<IEventList>().map_or(std::ptr::null_mut(), |r| r.as_ptr());
            let changes = |w: &ComWrapper<ParamChanges>| w.as_com_ref::<IParameterChanges>().map_or(std::ptr::null_mut(), |r| r.as_ptr());
            let mut data = ProcessData {
                processMode: ProcessModes_::kRealtime as int32,
                symbolicSampleSize: SymbolicSampleSizes_::kSample32 as int32,
                numSamples: frames as int32,
                numInputs: self.in_bufs.len() as int32,
                numOutputs: self.out_bufs.len() as int32,
                inputs: if self.in_bufs.is_empty() { std::ptr::null_mut() } else { self.in_bufs.as_mut_ptr() },
                outputs: self.out_bufs.as_mut_ptr(),
                inputParameterChanges: changes(&self.params),
                outputParameterChanges: changes(&self.out_params),
                inputEvents: list(&self.events),
                outputEvents: list(&self.out_events),
                processContext: &mut self.context,
            };
            let ok = processor.process(&mut data) == kResultOk;
            (*self.events.events.get()).clear();
            self.params.clear();
            self.out_params.clear();
            if !ok {
                return;
            }
        }
        if let Some(main) = self.out_ptrs.first() {
            let bus: Vec<&[f32]> = main.iter().map(|&p| unsafe { std::slice::from_raw_parts(p as *const f32, frames as usize) }).collect();
            mix_into(&bus, frames as usize, mix, channels);
        }
    }

    fn stop(&mut self) {
        if self.started {
            unsafe { self.inst.processor.setProcessing(0) };
            self.started = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_midi_into_notes_and_controls() {
        assert_eq!(translate([0x91, 60, 127]), Action::NoteOn { ch: 1, key: 60, vel: 1.0 });
        assert_eq!(translate([0x91, 60, 0]), Action::NoteOff { ch: 1, key: 60 });
        assert_eq!(translate([0x81, 60, 64]), Action::NoteOff { ch: 1, key: 60 });
        assert_eq!(translate([0xba, 123, 0]), Action::AllNotesOff { ch: 10 });
        assert_eq!(translate([0xba, 7, 127]), Action::Control { ch: 10, slot: 7, value: 1.0 });
        assert_eq!(translate([0xe0, 0, 64]), Action::Control { ch: 0, slot: PITCH_BEND, value: 8192.0 / 16383.0 });
        assert_eq!(translate([0xc0, 5, 0]), Action::None);
    }
}
