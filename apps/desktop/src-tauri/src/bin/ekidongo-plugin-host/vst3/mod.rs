//! VST3 instruments. A .vst3 is a folder (Contents\x86_64-win\<name>.vst3 is the DLL) or, in old
//! plugins, the DLL itself. Its factory lists classes; instruments are "Audio Module Class" entries
//! whose sub-categories include "Instrument". Each instance is a component (sound) plus an edit
//! controller (parameters and window), sometimes one object, sometimes two that we connect.

mod instance;
mod message;
mod objects;
mod voice;

use crate::instrument::{Descriptor, Instrument, Library};
use std::ffi::c_char;
use std::path::Path;
use std::sync::Arc;
use vst3::Steinberg::*;
use vst3::{ComPtr, Interface};
use windows::core::{PCSTR, PCWSTR};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

pub use instance::Vst3Instance;
pub use message::made as messages_made;

pub struct Vst3Library {
    factory: ComPtr<IPluginFactory>,
}

/// The DLL inside a .vst3 (a bundle folder or a single file).
pub fn dll_path(path: &str) -> std::path::PathBuf {
    let p = Path::new(path);
    if p.is_dir() {
        let name = p.file_name().map(|n| n.to_os_string()).unwrap_or_default();
        p.join("Contents").join("x86_64-win").join(name)
    } else {
        p.to_path_buf()
    }
}

pub fn text(chars: &[c_char]) -> String {
    let bytes: Vec<u8> = chars.iter().take_while(|&&c| c != 0).map(|&c| c as u8).collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

/// A class id as 32 hex digits (how the app stores which plugin a part uses).
pub fn cid_hex(cid: &TUID) -> String {
    cid.iter().map(|&b| format!("{:02X}", b as u8)).collect()
}

pub fn cid_from_hex(hex: &str) -> Option<TUID> {
    if hex.len() != 32 {
        return None;
    }
    let mut out: TUID = [0; 16];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(hex.get(i * 2..i * 2 + 2)?, 16).ok()? as c_char;
    }
    Some(out)
}

impl Vst3Library {
    pub fn open(path: &str) -> Result<Vst3Library, String> {
        let dll = dll_path(path);
        let wide: Vec<u16> = dll.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
        let module = unsafe { LoadLibraryW(PCWSTR(wide.as_ptr())) }.map_err(|e| format!("could not load {}: {e}", dll.display()))?;
        unsafe {
            if let Some(init) = GetProcAddress(module, PCSTR(c"InitDll".as_ptr().cast())) {
                let init: unsafe extern "system" fn() -> bool = std::mem::transmute(init);
                if !init() {
                    return Err("the plugin refused to start".into());
                }
            }
            let get = GetProcAddress(module, PCSTR(c"GetPluginFactory".as_ptr().cast())).ok_or("not a VST3 plugin (no GetPluginFactory)")?;
            let get: unsafe extern "system" fn() -> *mut IPluginFactory = std::mem::transmute(get);
            let factory = ComPtr::from_raw(get()).ok_or("the plugin has no factory")?;
            Ok(Vst3Library { factory })
        }
    }

    /// The class `plugin_id` (hex) if this file has it.
    fn find(&self, plugin_id: &str) -> Result<TUID, String> {
        cid_from_hex(plugin_id).ok_or_else(|| format!("{plugin_id} is not a VST3 class id"))
    }
}

impl Library for Vst3Library {
    fn descriptors(&self) -> Vec<Descriptor> {
        let mut out = Vec::new();
        unsafe {
            let f2 = self.factory.cast::<IPluginFactory2>();
            let mut vendor = String::new();
            let mut fi: PFactoryInfo = std::mem::zeroed();
            if self.factory.getFactoryInfo(&mut fi) == kResultOk {
                vendor = text(&fi.vendor);
            }
            for i in 0..self.factory.countClasses() {
                let mut info: PClassInfo = std::mem::zeroed();
                if self.factory.getClassInfo(i, &mut info) != kResultOk || text(&info.category) != "Audio Module Class" {
                    continue;
                }
                let mut features = Vec::new();
                let mut class_vendor = vendor.clone();
                if let Some(f2) = &f2 {
                    let mut i2: PClassInfo2 = std::mem::zeroed();
                    if f2.getClassInfo2(i, &mut i2) == kResultOk {
                        features = text(&i2.subCategories).split('|').map(|s| s.to_ascii_lowercase()).filter(|s| !s.is_empty()).collect();
                        let v = text(&i2.vendor);
                        if !v.is_empty() {
                            class_vendor = v;
                        }
                    }
                }
                out.push(Descriptor { id: cid_hex(&info.cid), name: text(&info.name), vendor: class_vendor, features });
            }
        }
        out
    }

    fn instantiate(&self, id: u32, plugin_id: &str, sample_rate: f64) -> Result<Arc<dyn Instrument>, String> {
        let cid = self.find(plugin_id)?;
        Ok(Arc::new(Vst3Instance::new(&self.factory, cid, id, sample_rate)?))
    }
}

/// Make an object of class `cid` with interface `I` from a factory.
pub unsafe fn create<I: Interface>(factory: &ComPtr<IPluginFactory>, cid: &TUID) -> Option<ComPtr<I>> {
    let mut obj = std::ptr::null_mut();
    let iid = I::IID;
    if factory.createInstance(cid.as_ptr(), iid.as_ptr() as FIDString, &mut obj) != kResultOk {
        return None;
    }
    ComPtr::from_raw(obj as *mut I)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn class_ids_survive_hex() {
        let mut cid: TUID = [0; 16];
        for (i, c) in cid.iter_mut().enumerate() {
            *c = (i as u8 * 17) as c_char;
        }
        let hex = cid_hex(&cid);
        assert_eq!(hex.len(), 32);
        assert_eq!(cid_from_hex(&hex), Some(cid));
        assert_eq!(cid_from_hex("xyz"), None);
    }

    #[test]
    fn finds_the_dll_in_a_bundle() {
        assert_eq!(dll_path("C:/nowhere/Synth.vst3"), Path::new("C:/nowhere/Synth.vst3"));
    }
}
