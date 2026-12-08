//! The objects a VST3 host hands to plugins (COM classes written in Rust with the vst3 crate):
//! the host itself, the edit callback, the window frame, a byte stream for saved sounds, and the
//! event and parameter lists of each audio block.

use std::cell::{Cell, UnsafeCell};
use std::ffi::c_void;
use std::sync::{Arc, Mutex};
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{Class, ComRef, ComWrapper};

fn copy_wide(src: &str, dst: &mut [TChar]) {
    let mut n = 0;
    for (d, s) in dst.iter_mut().zip(src.encode_utf16()) {
        *d = s as TChar;
        n += 1;
    }
    if let Some(end) = dst.get_mut(n.min(dst.len() - 1)) {
        *end = 0;
    }
}

pub struct HostApp;

impl Class for HostApp {
    type Interfaces = (IHostApplication,);
}

impl IHostApplicationTrait for HostApp {
    unsafe fn getName(&self, name: *mut String128) -> tresult {
        copy_wide("EkidongoMIDI", &mut *name);
        kResultOk
    }
    /// Messages and attribute lists, for plugins whose two halves talk to each other (message.rs).
    unsafe fn createInstance(&self, cid: *mut TUID, iid: *mut TUID, obj: *mut *mut c_void) -> tresult {
        super::message::create(cid, iid, obj)
    }
}

/// Parameter changes made in the plugin's window, waiting to reach its audio side.
pub type Edits = Arc<Mutex<Vec<(ParamID, ParamValue)>>>;

pub struct ComponentHandler {
    pub edits: Edits,
}

impl Class for ComponentHandler {
    type Interfaces = (IComponentHandler,);
}

impl IComponentHandlerTrait for ComponentHandler {
    unsafe fn beginEdit(&self, _id: ParamID) -> tresult {
        kResultOk
    }
    unsafe fn performEdit(&self, id: ParamID, value: ParamValue) -> tresult {
        if let Ok(mut e) = self.edits.lock() {
            e.push((id, value));
        }
        kResultOk
    }
    unsafe fn endEdit(&self, _id: ParamID) -> tresult {
        kResultOk
    }
    unsafe fn restartComponent(&self, _flags: int32) -> tresult {
        kResultOk
    }
}

/// The window holding a plugin's screen: the plugin asks it to change size.
pub struct PlugFrame {
    pub hwnd: Cell<isize>,
}

impl Class for PlugFrame {
    type Interfaces = (IPlugFrame,);
}

impl IPlugFrameTrait for PlugFrame {
    unsafe fn resizeView(&self, view: *mut IPlugView, rect: *mut ViewRect) -> tresult {
        if rect.is_null() {
            return kInvalidArgument;
        }
        let r = &*rect;
        crate::win::resize(windows::Win32::Foundation::HWND(self.hwnd.get() as *mut c_void), (r.right - r.left).max(1) as u32, (r.bottom - r.top).max(1) as u32);
        if let Some(v) = ComRef::<IPlugView>::from_raw(view) {
            v.onSize(rect);
        }
        kResultTrue
    }
}

/// Bytes in memory, read and written by plugins saving or loading their sound.
pub struct Stream {
    data: UnsafeCell<Vec<u8>>,
    pos: Cell<usize>,
}

impl Stream {
    pub fn new(data: Vec<u8>) -> ComWrapper<Stream> {
        ComWrapper::new(Stream { data: UnsafeCell::new(data), pos: Cell::new(0) })
    }
    pub fn bytes(&self) -> Vec<u8> {
        unsafe { (*self.data.get()).clone() }
    }
}

impl Class for Stream {
    type Interfaces = (IBStream,);
}

impl IBStreamTrait for Stream {
    unsafe fn read(&self, buffer: *mut c_void, n: int32, read: *mut int32) -> tresult {
        let data = &*self.data.get();
        let at = self.pos.get().min(data.len());
        let k = (n.max(0) as usize).min(data.len() - at);
        std::ptr::copy_nonoverlapping(data[at..].as_ptr(), buffer as *mut u8, k);
        self.pos.set(at + k);
        if !read.is_null() {
            *read = k as int32;
        }
        kResultOk
    }
    unsafe fn write(&self, buffer: *mut c_void, n: int32, written: *mut int32) -> tresult {
        let data = &mut *self.data.get();
        let bytes = std::slice::from_raw_parts(buffer as *const u8, n.max(0) as usize);
        let at = self.pos.get();
        if data.len() < at + bytes.len() {
            data.resize(at + bytes.len(), 0);
        }
        data[at..at + bytes.len()].copy_from_slice(bytes);
        self.pos.set(at + bytes.len());
        if !written.is_null() {
            *written = n;
        }
        kResultOk
    }
    unsafe fn seek(&self, pos: int64, mode: int32, result: *mut int64) -> tresult {
        let len = (*self.data.get()).len() as i64;
        let base = match mode {
            0 => 0,
            1 => self.pos.get() as i64,
            2 => len,
            _ => return kInvalidArgument,
        };
        let p = (base + pos).clamp(0, len);
        self.pos.set(p as usize);
        if !result.is_null() {
            *result = p;
        }
        kResultOk
    }
    unsafe fn tell(&self, pos: *mut int64) -> tresult {
        if !pos.is_null() {
            *pos = self.pos.get() as int64;
        }
        kResultOk
    }
}

/// One audio block's notes for a plugin (or, as its output list, a place for what it sends back).
pub struct EventList {
    pub events: UnsafeCell<Vec<Event>>,
    keep: bool,
}

impl EventList {
    pub fn new(keep: bool) -> ComWrapper<EventList> {
        ComWrapper::new(EventList { events: UnsafeCell::new(Vec::with_capacity(512)), keep })
    }
}

impl Class for EventList {
    type Interfaces = (IEventList,);
}

impl IEventListTrait for EventList {
    unsafe fn getEventCount(&self) -> int32 {
        (*self.events.get()).len() as int32
    }
    unsafe fn getEvent(&self, index: int32, e: *mut Event) -> tresult {
        match (&*self.events.get()).get(index as usize) {
            Some(ev) if !e.is_null() => {
                std::ptr::copy_nonoverlapping(ev, e, 1);
                kResultOk
            }
            _ => kInvalidArgument,
        }
    }
    unsafe fn addEvent(&self, e: *mut Event) -> tresult {
        if self.keep && !e.is_null() {
            (*self.events.get()).push(std::ptr::read(e));
        }
        kResultOk
    }
}

/// One parameter's changes within a block.
pub struct ParamQueue {
    id: Cell<ParamID>,
    points: UnsafeCell<Vec<(int32, ParamValue)>>,
}

impl Class for ParamQueue {
    type Interfaces = (IParamValueQueue,);
}

impl IParamValueQueueTrait for ParamQueue {
    unsafe fn getParameterId(&self) -> ParamID {
        self.id.get()
    }
    unsafe fn getPointCount(&self) -> int32 {
        (*self.points.get()).len() as int32
    }
    unsafe fn getPoint(&self, index: int32, offset: *mut int32, value: *mut ParamValue) -> tresult {
        match (&*self.points.get()).get(index as usize) {
            Some(&(o, v)) => {
                if !offset.is_null() {
                    *offset = o;
                }
                if !value.is_null() {
                    *value = v;
                }
                kResultOk
            }
            None => kInvalidArgument,
        }
    }
    unsafe fn addPoint(&self, offset: int32, value: ParamValue, index: *mut int32) -> tresult {
        let points = &mut *self.points.get();
        if points.len() == points.capacity() {
            return kResultFalse; // full: never grow on the audio thread
        }
        points.push((offset, value));
        if !index.is_null() {
            *index = points.len() as int32 - 1;
        }
        kResultOk
    }
}

/// A block's parameter changes: a fixed set of queues, made up front.
pub struct ParamChanges {
    queues: Vec<ComWrapper<ParamQueue>>,
    used: Cell<usize>,
}

const QUEUES: usize = 64;
const POINTS: usize = 64;

impl ParamChanges {
    pub fn new() -> ComWrapper<ParamChanges> {
        let queues = (0..QUEUES).map(|_| ComWrapper::new(ParamQueue { id: Cell::new(0), points: UnsafeCell::new(Vec::with_capacity(POINTS)) })).collect();
        ComWrapper::new(ParamChanges { queues, used: Cell::new(0) })
    }

    pub fn clear(&self) {
        self.used.set(0);
    }

    fn queue_for(&self, id: ParamID) -> Option<&ParamQueue> {
        let used = self.used.get();
        if let Some(q) = self.queues[..used].iter().find(|q| q.id.get() == id) {
            return Some(q);
        }
        let q = self.queues.get(used)?;
        q.id.set(id);
        unsafe { (*q.points.get()).clear() };
        self.used.set(used + 1);
        Some(q)
    }

    /// The host's own changes (controllers, edits from the window).
    pub fn add(&self, id: ParamID, offset: i32, value: ParamValue) {
        if let Some(q) = self.queue_for(id) {
            unsafe { q.addPoint(offset, value, std::ptr::null_mut()) };
        }
    }
}

impl Class for ParamChanges {
    type Interfaces = (IParameterChanges,);
}

impl IParameterChangesTrait for ParamChanges {
    unsafe fn getParameterCount(&self) -> int32 {
        self.used.get() as int32
    }
    unsafe fn getParameterData(&self, index: int32) -> *mut IParamValueQueue {
        if index < 0 || index as usize >= self.used.get() {
            return std::ptr::null_mut();
        }
        self.queues[index as usize].as_com_ref::<IParamValueQueue>().map_or(std::ptr::null_mut(), |r| r.as_ptr())
    }
    unsafe fn addParameterData(&self, id: *const ParamID, index: *mut int32) -> *mut IParamValueQueue {
        if id.is_null() {
            return std::ptr::null_mut();
        }
        match self.queue_for(*id) {
            Some(q) => {
                let i = self.queues.iter().position(|w| std::ptr::eq(&**w, q)).unwrap_or(0);
                if !index.is_null() {
                    *index = i as int32;
                }
                self.queues[i].as_com_ref::<IParamValueQueue>().map_or(std::ptr::null_mut(), |r| r.as_ptr())
            }
            None => std::ptr::null_mut(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_reads_back_what_was_written_and_seeks() {
        let s = Stream::new(Vec::new());
        let mut data = *b"hello";
        let mut n = 0;
        unsafe {
            s.write(data.as_mut_ptr().cast(), 5, &mut n);
            assert_eq!(n, 5);
            s.seek(1, 0, std::ptr::null_mut());
            let mut out = [0u8; 8];
            s.read(out.as_mut_ptr().cast(), 8, &mut n);
            assert_eq!((&out[..n as usize], n), (&b"ello"[..], 4));
        }
        assert_eq!(s.bytes(), b"hello");
    }

    #[test]
    fn parameter_changes_group_points_by_parameter() {
        let p = ParamChanges::new();
        p.add(7, 0, 0.5);
        p.add(9, 10, 1.0);
        p.add(7, 20, 0.25);
        unsafe {
            assert_eq!(p.getParameterCount(), 2);
            let q = ComRef::<IParamValueQueue>::from_raw(p.getParameterData(0)).unwrap();
            assert_eq!((q.getParameterId(), q.getPointCount()), (7, 2));
        }
        p.clear();
        unsafe { assert_eq!(p.getParameterCount(), 0) };
    }
}
