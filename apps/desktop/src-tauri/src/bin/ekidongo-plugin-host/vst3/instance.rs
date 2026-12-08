//! A VST3 instrument instance on the main thread: making and starting it, its window, and saving
//! and loading its sound (the component's state followed by the controller's).

use super::objects::{ComponentHandler, Edits, HostApp, PlugFrame, Stream};
use super::voice::Vst3Voice;
use crate::instrument::{Instrument, Voice, MAX_FRAMES};
use std::cell::Cell;
use std::ffi::c_void;
use std::sync::{Arc, Mutex};
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{ComPtr, ComWrapper};

/// Controllers the plugin may map to parameters, per channel: 0-127, aftertouch, pitch bend.
pub const MAPPED: usize = 130;
pub const AFTERTOUCH: usize = 128;
pub const PITCH_BEND: usize = 129;

pub struct Vst3Instance {
    pub id: u32,
    pub name: String,
    pub sample_rate: f64,
    component: ComPtr<IComponent>,
    controller: Option<ComPtr<IEditController>>,
    separate_controller: bool,
    connections: Option<(ComPtr<IConnectionPoint>, ComPtr<IConnectionPoint>)>,
    pub processor: ComPtr<IAudioProcessor>,
    _host: ComWrapper<HostApp>,
    _handler: ComWrapper<ComponentHandler>,
    frame: ComWrapper<PlugFrame>,
    view: Mutex<Option<ComPtr<IPlugView>>>,
    /// Changes made in the window, for the audio side.
    pub edits: Edits,
    /// Channel counts of the audio buses.
    pub outputs: Vec<i32>,
    pub inputs: Vec<i32>,
    /// Parameter for each channel's controllers (channel * MAPPED + controller).
    pub midi_map: Vec<Option<ParamID>>,
}

// VST3's threading rules are kept by the host: everything here runs on the main thread except
// the processor's calls, which only the audio thread makes.
unsafe impl Send for Vst3Instance {}
unsafe impl Sync for Vst3Instance {}

fn stream_ptr(s: &ComWrapper<Stream>) -> *mut IBStream {
    s.as_com_ref::<IBStream>().map_or(std::ptr::null_mut(), |r| r.as_ptr())
}

impl Vst3Instance {
    pub fn new(factory: &ComPtr<IPluginFactory>, cid: TUID, id: u32, sample_rate: f64) -> Result<Vst3Instance, String> {
        let name = unsafe {
            (0..factory.countClasses())
                .find_map(|i| {
                    let mut info: PClassInfo = std::mem::zeroed();
                    (factory.getClassInfo(i, &mut info) == kResultOk && info.cid == cid).then(|| super::text(&info.name))
                })
                .ok_or("this plugin file does not have that instrument")?
        };
        let host = ComWrapper::new(HostApp);
        let host_ptr = host.as_com_ref::<IHostApplication>().ok_or("host")?.as_ptr() as *mut FUnknown;
        unsafe {
            let component: ComPtr<IComponent> = super::create(factory, &cid).ok_or_else(|| format!("could not create {name}"))?;
            if component.initialize(host_ptr) != kResultOk {
                return Err(format!("{name} did not start"));
            }
            let fail = |msg: String| {
                component.terminate();
                msg
            };
            let processor = component.cast::<IAudioProcessor>().ok_or_else(|| fail(format!("{name} makes no sound")))?;
            let (controller, separate_controller) = match component.cast::<IEditController>() {
                Some(c) => (Some(c), false),
                None => {
                    let mut ccid: TUID = [0; 16];
                    let made = (component.getControllerClassId(&mut ccid) == kResultOk)
                        .then(|| super::create::<IEditController>(factory, &ccid))
                        .flatten()
                        .filter(|c| c.initialize(host_ptr) == kResultOk);
                    let sep = made.is_some();
                    (made, sep)
                }
            };
            let connections = if separate_controller {
                match (component.cast::<IConnectionPoint>(), controller.as_ref().and_then(|c| c.cast::<IConnectionPoint>())) {
                    (Some(a), Some(b)) => {
                        a.connect(b.as_ptr());
                        b.connect(a.as_ptr());
                        Some((a, b))
                    }
                    _ => None,
                }
            } else {
                None
            };
            let edits: Edits = Arc::new(Mutex::new(Vec::with_capacity(256)));
            let handler = ComWrapper::new(ComponentHandler { edits: edits.clone() });
            if let (Some(c), Some(h)) = (&controller, handler.as_com_ref::<IComponentHandler>()) {
                c.setComponentHandler(h.as_ptr());
            }
            let (audio, event) = (MediaTypes_::kAudio as MediaType, MediaTypes_::kEvent as MediaType);
            let (input, output) = (BusDirections_::kInput as BusDirection, BusDirections_::kOutput as BusDirection);
            let channels = |dir| -> Vec<i32> {
                (0..component.getBusCount(audio, dir))
                    .map(|i| {
                        let mut info: BusInfo = std::mem::zeroed();
                        if component.getBusInfo(audio, dir, i, &mut info) == kResultOk { info.channelCount.max(0) } else { 0 }
                    })
                    .collect()
            };
            let outputs = channels(output);
            let inputs = channels(input);
            if outputs.is_empty() || component.getBusCount(event, input) == 0 {
                return Err(fail(format!("{name} is not an instrument (it takes no notes or gives no sound)")));
            }
            for i in 0..outputs.len() {
                component.activateBus(audio, output, i as i32, (i == 0) as TBool);
            }
            for i in 0..inputs.len() {
                component.activateBus(audio, input, i as i32, 0);
            }
            for i in 0..component.getBusCount(event, input) {
                component.activateBus(event, input, i, (i == 0) as TBool);
            }
            let mut setup = ProcessSetup {
                processMode: ProcessModes_::kRealtime as int32,
                symbolicSampleSize: SymbolicSampleSizes_::kSample32 as int32,
                maxSamplesPerBlock: MAX_FRAMES as int32,
                sampleRate: sample_rate,
            };
            if processor.setupProcessing(&mut setup) != kResultOk || component.setActive(1) != kResultOk {
                return Err(fail(format!("{name} could not start its audio")));
            }
            // The controller starts from the component's sound.
            if let Some(c) = &controller {
                let s = Stream::new(Vec::new());
                if component.getState(stream_ptr(&s)) == kResultOk {
                    s.seek(0, 0, std::ptr::null_mut());
                    c.setComponentState(stream_ptr(&s));
                }
            }
            let mut midi_map = vec![None; 16 * MAPPED];
            if let Some(mapping) = controller.as_ref().and_then(|c| c.cast::<IMidiMapping>()) {
                for ch in 0..16 {
                    for n in 0..MAPPED {
                        let mut pid: ParamID = 0;
                        if mapping.getMidiControllerAssignment(0, ch as i16, n as CtrlNumber, &mut pid) == kResultOk {
                            midi_map[ch * MAPPED + n] = Some(pid);
                        }
                    }
                }
            }
            Ok(Vst3Instance {
                id,
                name,
                sample_rate,
                component,
                controller,
                separate_controller,
                connections,
                processor,
                _host: host,
                _handler: handler,
                frame: ComWrapper::new(PlugFrame { hwnd: Cell::new(0) }),
                view: Mutex::new(None),
                edits,
                outputs,
                inputs,
                midi_map,
            })
        }
    }
}

const STATE_TAG: &[u8; 4] = b"EKV3";

/// Saved sound: tag, component state length, component state, controller state.
pub fn pack_state(component: &[u8], controller: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + component.len() + controller.len());
    out.extend_from_slice(STATE_TAG);
    out.extend_from_slice(&(component.len() as u32).to_le_bytes());
    out.extend_from_slice(component);
    out.extend_from_slice(controller);
    out
}

pub fn unpack_state(data: &[u8]) -> Option<(&[u8], &[u8])> {
    if data.len() < 8 || &data[..4] != STATE_TAG {
        return None;
    }
    let n = u32::from_le_bytes(data[4..8].try_into().ok()?) as usize;
    let rest = data.get(8..)?;
    (n <= rest.len()).then(|| rest.split_at(n))
}

impl Instrument for Vst3Instance {
    fn name(&self) -> &str {
        &self.name
    }
    fn has_gui(&self) -> bool {
        self.controller.is_some()
    }

    fn open_gui(&self, hwnd: *mut c_void, scale: f64) -> Result<(u32, u32), String> {
        let c = self.controller.as_ref().ok_or_else(|| format!("{} has no window", self.name))?;
        unsafe {
            let view = ComPtr::<IPlugView>::from_raw(c.createView(ViewType::kEditor)).ok_or_else(|| format!("{} has no window", self.name))?;
            if view.isPlatformTypeSupported(kPlatformTypeHWND) != kResultTrue {
                return Err(format!("{} cannot show its window here", self.name));
            }
            self.frame.hwnd.set(hwnd as isize);
            if let Some(f) = self.frame.as_com_ref::<IPlugFrame>() {
                view.setFrame(f.as_ptr());
            }
            if let Some(cs) = view.cast::<IPlugViewContentScaleSupport>() {
                cs.setContentScaleFactor(scale as f32);
            }
            if view.attached(hwnd, kPlatformTypeHWND) != kResultOk {
                view.setFrame(std::ptr::null_mut());
                return Err(format!("{} could not open its window", self.name));
            }
            let mut r: ViewRect = std::mem::zeroed();
            view.getSize(&mut r);
            *self.view.lock().map_err(|e| e.to_string())? = Some(view);
            Ok(((r.right - r.left).max(100) as u32, (r.bottom - r.top).max(100) as u32))
        }
    }

    fn close_gui(&self) {
        let view = self.view.lock().ok().and_then(|mut v| v.take());
        if let Some(view) = view {
            unsafe {
                view.removed();
                view.setFrame(std::ptr::null_mut());
            }
        }
    }

    fn save_state(&self) -> Result<Vec<u8>, String> {
        let comp = Stream::new(Vec::new());
        if unsafe { self.component.getState(stream_ptr(&comp)) } != kResultOk {
            return Err(format!("{} could not save its sound", self.name));
        }
        let ctrl = Stream::new(Vec::new());
        if let Some(c) = &self.controller {
            unsafe { c.getState(stream_ptr(&ctrl)) };
        }
        Ok(pack_state(&comp.bytes(), &ctrl.bytes()))
    }

    fn load_state(&self, data: &[u8]) -> Result<(), String> {
        let (comp, ctrl) = unpack_state(data).ok_or("that is not a saved VST3 sound")?;
        unsafe {
            if self.component.setState(stream_ptr(&Stream::new(comp.to_vec()))) != kResultOk {
                return Err(format!("{} could not load that sound", self.name));
            }
            if let Some(c) = &self.controller {
                c.setComponentState(stream_ptr(&Stream::new(comp.to_vec())));
                if !ctrl.is_empty() {
                    c.setState(stream_ptr(&Stream::new(ctrl.to_vec())));
                }
            }
        }
        Ok(())
    }

    fn shut_down(&self) {
        self.close_gui();
        unsafe {
            self.component.setActive(0);
            if let Some((a, b)) = &self.connections {
                a.disconnect(b.as_ptr());
                b.disconnect(a.as_ptr());
            }
            if let Some(c) = &self.controller {
                c.setComponentHandler(std::ptr::null_mut());
                if self.separate_controller {
                    c.terminate();
                }
            }
            self.component.terminate();
        }
    }

    fn voice(self: Arc<Self>) -> Box<dyn Voice> {
        Box::new(Vst3Voice::new(self))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_sound_keeps_both_parts() {
        let packed = pack_state(b"component", b"ctrl");
        assert_eq!(unpack_state(&packed), Some((&b"component"[..], &b"ctrl"[..])));
        assert_eq!(unpack_state(b"EKV3\xff\0\0\0abc"), None);
        assert_eq!(unpack_state(b"nope"), None);
    }
}
