//! One CLAP plugin file (a DLL) and the instances made from it.
//!
//! CLAP's threading rules: creating, activating, state and the window happen on the main thread;
//! start_processing / process / stop_processing on the audio thread. `Instance` is shared between
//! the two (behind an Arc), and the audio thread's own buffers live in `Processor`.

use crate::clap::*;
use crate::instrument::{Descriptor, Instrument, Library, Voice, IS_AUDIO_THREAD, MAX_FRAMES};
use crate::processor::Processor;
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::core::{PCSTR, PCWSTR};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

fn text(p: *const c_char) -> String {
    if p.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned()
    }
}

pub struct ClapLibrary {
    factory: *const clap_plugin_factory,
}

impl ClapLibrary {
    pub fn open(path: &str) -> Result<ClapLibrary, String> {
        let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
        let module = unsafe { LoadLibraryW(PCWSTR(wide.as_ptr())) }.map_err(|e| format!("could not load {path}: {e}"))?;
        let sym = unsafe { GetProcAddress(module, PCSTR(c"clap_entry".as_ptr().cast())) }.ok_or("not a CLAP plugin (no clap_entry)")?;
        let entry = sym as *const clap_plugin_entry;
        let path_c = CString::new(path).map_err(|e| e.to_string())?;
        unsafe {
            let e = &*entry;
            if e.clap_version.major < 1 {
                return Err("this plugin is from a CLAP draft version".into());
            }
            if !(e.init.ok_or("no init")?)(path_c.as_ptr()) {
                return Err("the plugin refused to start".into());
            }
            let factory = (e.get_factory.ok_or("no factory")?)(CLAP_PLUGIN_FACTORY_ID.as_ptr().cast()) as *const clap_plugin_factory;
            if factory.is_null() {
                return Err("the plugin has no instruments".into());
            }
            Ok(ClapLibrary { factory })
        }
    }
}

impl Library for ClapLibrary {
    fn instantiate(&self, id: u32, plugin_id: &str, sample_rate: f64) -> Result<Arc<dyn Instrument>, String> {
        Ok(Arc::new(Instance::new(self, id, plugin_id, sample_rate)?))
    }

    fn descriptors(&self) -> Vec<Descriptor> {
        let mut out = Vec::new();
        unsafe {
            let f = &*self.factory;
            let (Some(count), Some(get)) = (f.get_plugin_count, f.get_plugin_descriptor) else { return out };
            for i in 0..count(self.factory) {
                let d = get(self.factory, i);
                if d.is_null() {
                    continue;
                }
                let d = &*d;
                let mut features = Vec::new();
                let mut p = d.features;
                while !p.is_null() && !(*p).is_null() {
                    features.push(text(*p));
                    p = p.add(1);
                }
                out.push(Descriptor { id: text(d.id), name: text(d.name), vendor: text(d.vendor), features });
            }
        }
        out
    }
}

/// What the plugin asked of the host from any thread, handled on the main thread.
#[derive(Default)]
pub struct HostRequests {
    pub callback: AtomicBool,
    pub restart: AtomicBool,
}

static MAIN_THREAD: std::sync::OnceLock<std::thread::ThreadId> = std::sync::OnceLock::new();

pub fn mark_main_thread() {
    let _ = MAIN_THREAD.set(std::thread::current().id());
}

unsafe fn requests(host: *const clap_host) -> &'static HostRequests {
    &*((*host).host_data as *const HostRequests)
}
unsafe extern "C" fn host_request_callback(host: *const clap_host) {
    requests(host).callback.store(true, Ordering::Release);
}
unsafe extern "C" fn host_request_restart(host: *const clap_host) {
    requests(host).restart.store(true, Ordering::Release);
}
unsafe extern "C" fn host_request_process(_host: *const clap_host) {}

#[repr(C)]
struct ThreadCheck {
    is_main_thread: unsafe extern "C" fn(*const clap_host) -> bool,
    is_audio_thread: unsafe extern "C" fn(*const clap_host) -> bool,
}
unsafe extern "C" fn is_main(_h: *const clap_host) -> bool {
    MAIN_THREAD.get() == Some(&std::thread::current().id())
}
unsafe extern "C" fn is_audio(_h: *const clap_host) -> bool {
    IS_AUDIO_THREAD.with(|c| c.get())
}
static THREAD_CHECK: ThreadCheck = ThreadCheck { is_main_thread: is_main, is_audio_thread: is_audio };

#[repr(C)]
struct Log {
    log: unsafe extern "C" fn(*const clap_host, i32, *const c_char),
}
unsafe extern "C" fn host_log(_h: *const clap_host, severity: i32, msg: *const c_char) {
    // 0 debug .. 4 fatal; the app keeps warnings and worse in its log.
    if severity >= 2 {
        eprintln!("plugin: {}", text(msg));
    }
}
static LOG: Log = Log { log: host_log };

unsafe extern "C" fn host_get_extension(_host: *const clap_host, id: *const c_char) -> *const c_void {
    match CStr::from_ptr(id).to_bytes() {
        b"clap.thread-check" => (&THREAD_CHECK as *const ThreadCheck).cast(),
        b"clap.log" => (&LOG as *const Log).cast(),
        _ => std::ptr::null(),
    }
}

pub struct Instance {
    pub id: u32,
    pub name: String,
    plugin: *const clap_plugin,
    _host: Box<clap_host>,
    pub requests: Box<HostRequests>,
    gui: *const clap_plugin_gui,
    state: *const clap_plugin_state,
    /// Channel counts of the audio ports (outputs, inputs).
    pub outputs: Vec<u32>,
    pub inputs: Vec<u32>,
    gui_open: AtomicBool,
}

// The plugin pointer is used by the main thread and the audio thread under CLAP's own rules.
unsafe impl Send for Instance {}
unsafe impl Sync for Instance {}

static HOST_NAME: &[u8] = b"EkidongoMIDI\0";
static HOST_VENDOR: &[u8] = b"EkidongoMIDI\0";
static HOST_URL: &[u8] = b"https://github.com/SPKyagulanyi\0";
static HOST_VERSION: &[u8] = b"1.0\0";

impl Instance {
    /// Create, initialise and activate instance `id` of plugin `plugin_id`, at this sample rate.
    pub fn new(lib: &ClapLibrary, id: u32, plugin_id: &str, sample_rate: f64) -> Result<Instance, String> {
        let requests = Box::<HostRequests>::default();
        let host = Box::new(clap_host {
            clap_version: CLAP_VERSION,
            host_data: (&*requests as *const HostRequests) as *mut c_void,
            name: HOST_NAME.as_ptr().cast(),
            vendor: HOST_VENDOR.as_ptr().cast(),
            url: HOST_URL.as_ptr().cast(),
            version: HOST_VERSION.as_ptr().cast(),
            get_extension: Some(host_get_extension),
            request_restart: Some(host_request_restart),
            request_process: Some(host_request_process),
            request_callback: Some(host_request_callback),
        });
        let pid = CString::new(plugin_id).map_err(|e| e.to_string())?;
        unsafe {
            let f = &*lib.factory;
            let plugin = (f.create_plugin.ok_or("no create_plugin")?)(lib.factory, &*host, pid.as_ptr());
            if plugin.is_null() {
                return Err(format!("could not create {plugin_id}"));
            }
            let p = &*plugin;
            if !(p.init.ok_or("no init")?)(plugin) {
                (p.destroy.ok_or("no destroy")?)(plugin);
                return Err(format!("{plugin_id} did not start"));
            }
            let ext = |name: &[u8]| p.get_extension.map_or(std::ptr::null(), |g| g(plugin, name.as_ptr().cast()));
            let ports = ext(CLAP_EXT_AUDIO_PORTS) as *const clap_plugin_audio_ports;
            let channels = |is_input: bool| -> Vec<u32> {
                if ports.is_null() {
                    return if is_input { vec![] } else { vec![2] };
                }
                let pp = &*ports;
                let (Some(count), Some(get)) = (pp.count, pp.get) else { return vec![] };
                (0..count(plugin, is_input))
                    .map(|i| {
                        let mut info: clap_audio_port_info = std::mem::zeroed();
                        if get(plugin, i, is_input, &mut info) { info.channel_count } else { 2 }
                    })
                    .collect()
            };
            let outputs = channels(false);
            let inputs = channels(true);
            let name = text((*p.desc).name);
            if !(p.activate.ok_or("no activate")?)(plugin, sample_rate, 1, MAX_FRAMES) {
                (p.destroy.ok_or("no destroy")?)(plugin);
                return Err(format!("{name} could not start its audio"));
            }
            Ok(Instance {
                id,
                name,
                plugin,
                _host: host,
                requests,
                gui: ext(CLAP_EXT_GUI).cast(),
                state: ext(CLAP_EXT_STATE).cast(),
                outputs,
                inputs,
                gui_open: AtomicBool::new(false),
            })
        }
    }

    /// Run whatever the plugin asked for on the main thread.
    pub fn main_thread_tick(&self) {
        if self.requests.callback.swap(false, Ordering::AcqRel) {
            unsafe {
                if let Some(f) = (*self.plugin).on_main_thread {
                    f(self.plugin);
                }
            }
        }
    }

    pub fn save_state(&self) -> Result<Vec<u8>, String> {
        unsafe extern "C" fn write(s: *const clap_ostream, buf: *const c_void, size: u64) -> i64 {
            let v = &mut *((*s).ctx as *mut Vec<u8>);
            v.extend_from_slice(std::slice::from_raw_parts(buf as *const u8, size as usize));
            size as i64
        }
        if self.state.is_null() {
            return Err(format!("{} cannot save its sound", self.name));
        }
        let mut data: Vec<u8> = Vec::new();
        let stream = clap_ostream { ctx: (&mut data as *mut Vec<u8>).cast(), write: Some(write) };
        let ok = unsafe { ((*self.state).save.ok_or("no save")?)(self.plugin, &stream) };
        if ok { Ok(data) } else { Err(format!("{} could not save its sound", self.name)) }
    }

    pub fn load_state(&self, data: &[u8]) -> Result<(), String> {
        struct Reader<'a> {
            data: &'a [u8],
            at: usize,
        }
        unsafe extern "C" fn read(s: *const clap_istream, buf: *mut c_void, size: u64) -> i64 {
            let r = &mut *((*s).ctx as *mut Reader);
            let n = (size as usize).min(r.data.len() - r.at);
            std::ptr::copy_nonoverlapping(r.data[r.at..].as_ptr(), buf as *mut u8, n);
            r.at += n;
            n as i64
        }
        if self.state.is_null() {
            return Err(format!("{} cannot load a sound", self.name));
        }
        let mut reader = Reader { data, at: 0 };
        let stream = clap_istream { ctx: (&mut reader as *mut Reader).cast(), read: Some(read) };
        let ok = unsafe { ((*self.state).load.ok_or("no load")?)(self.plugin, &stream) };
        if ok { Ok(()) } else { Err(format!("{} could not load that sound", self.name)) }
    }

    pub fn has_gui(&self) -> bool {
        !self.gui.is_null()
    }

    /// Embed the plugin's window in `hwnd`; returns its size.
    pub fn open_gui(&self, hwnd: *mut c_void, scale: f64) -> Result<(u32, u32), String> {
        if self.gui.is_null() {
            return Err(format!("{} has no window", self.name));
        }
        unsafe {
            let g = &*self.gui;
            let api = CLAP_WINDOW_API_WIN32.as_ptr().cast();
            if !g.is_api_supported.is_some_and(|f| f(self.plugin, api, false)) || !(g.create.ok_or("no create")?)(self.plugin, api, false) {
                return Err(format!("{} cannot show its window here", self.name));
            }
            self.gui_open.store(true, Ordering::Release);
            // Plugins that would rather ask Windows themselves ignore this.
            if let Some(set_scale) = g.set_scale {
                set_scale(self.plugin, scale);
            }
            let (mut w, mut h) = (800u32, 600u32);
            if let Some(get) = g.get_size {
                get(self.plugin, &mut w, &mut h);
            }
            let window = clap_window { api, handle: hwnd };
            if !(g.set_parent.ok_or("no set_parent")?)(self.plugin, &window) {
                self.close_gui();
                return Err(format!("{} could not open its window", self.name));
            }
            if let Some(show) = g.show {
                show(self.plugin);
            }
            Ok((w, h))
        }
    }

    pub fn close_gui(&self) {
        if !self.gui_open.swap(false, Ordering::AcqRel) || self.gui.is_null() {
            return;
        }
        unsafe {
            let g = &*self.gui;
            if let Some(hide) = g.hide {
                hide(self.plugin);
            }
            if let Some(destroy) = g.destroy {
                destroy(self.plugin);
            }
        }
    }

    /// Main thread, after the audio thread has stopped processing it.
    pub fn shut_down(&self) {
        self.close_gui();
        unsafe {
            let p = &*self.plugin;
            if let Some(d) = p.deactivate {
                d(self.plugin);
            }
            if let Some(d) = p.destroy {
                d(self.plugin);
            }
        }
    }

    pub fn raw(&self) -> *const clap_plugin {
        self.plugin
    }
}

impl Instrument for Instance {
    fn name(&self) -> &str {
        &self.name
    }
    fn has_gui(&self) -> bool {
        Instance::has_gui(self)
    }
    fn open_gui(&self, hwnd: *mut c_void, scale: f64) -> Result<(u32, u32), String> {
        Instance::open_gui(self, hwnd, scale)
    }
    fn close_gui(&self) {
        Instance::close_gui(self)
    }
    fn save_state(&self) -> Result<Vec<u8>, String> {
        Instance::save_state(self)
    }
    fn load_state(&self, data: &[u8]) -> Result<(), String> {
        Instance::load_state(self, data)
    }
    fn main_thread_tick(&self) {
        Instance::main_thread_tick(self);
        if self.requests.restart.swap(false, Ordering::AcqRel) {
            eprintln!("{} asked for a restart (not supported yet)", self.name);
        }
    }
    fn shut_down(&self) {
        Instance::shut_down(self)
    }
    fn voice(self: Arc<Self>) -> Box<dyn Voice> {
        Box::new(Processor::new(self))
    }
}
