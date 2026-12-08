//! Messages between a VST3 plugin's two halves (its audio side and its window side). Plugins built
//! on Steinberg's own toolkit send them through the connection the host makes between the halves,
//! but ask the host to make each message (IHostApplication::createInstance): a message ID plus a
//! list of named values (whole numbers, decimals, text, bytes).

use std::collections::HashMap;
use std::ffi::{c_void, CStr, CString};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use vst3::Steinberg::Vst::IAttributeList_::AttrID;
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{Class, ComWrapper, Interface};

enum Value {
    Int(i64),
    Float(f64),
    Text(Vec<u16>), // UTF-16, without the closing 0
    Bytes(Vec<u8>),
}

#[derive(Default)]
pub struct AttributeList {
    values: Mutex<HashMap<String, Value>>,
}

impl Class for AttributeList {
    type Interfaces = (IAttributeList,);
}

unsafe fn key(id: AttrID) -> Option<String> {
    (!id.is_null()).then(|| CStr::from_ptr(id).to_string_lossy().into_owned())
}

impl AttributeList {
    fn set(&self, id: AttrID, v: Value) -> tresult {
        match unsafe { key(id) } {
            Some(k) => {
                self.values.lock().unwrap_or_else(|e| e.into_inner()).insert(k, v);
                kResultOk
            }
            None => kInvalidArgument,
        }
    }

    fn get<T>(&self, id: AttrID, f: impl FnOnce(&Value) -> Option<T>) -> Option<T> {
        let k = unsafe { key(id) }?;
        self.values.lock().unwrap_or_else(|e| e.into_inner()).get(&k).and_then(f)
    }
}

impl IAttributeListTrait for AttributeList {
    unsafe fn setInt(&self, id: AttrID, value: int64) -> tresult {
        self.set(id, Value::Int(value))
    }

    unsafe fn getInt(&self, id: AttrID, value: *mut int64) -> tresult {
        match self.get(id, |v| if let Value::Int(i) = v { Some(*i) } else { None }) {
            Some(i) if !value.is_null() => {
                *value = i;
                kResultOk
            }
            _ => kResultFalse,
        }
    }

    unsafe fn setFloat(&self, id: AttrID, value: f64) -> tresult {
        self.set(id, Value::Float(value))
    }

    unsafe fn getFloat(&self, id: AttrID, value: *mut f64) -> tresult {
        match self.get(id, |v| if let Value::Float(x) = v { Some(*x) } else { None }) {
            Some(x) if !value.is_null() => {
                *value = x;
                kResultOk
            }
            _ => kResultFalse,
        }
    }

    unsafe fn setString(&self, id: AttrID, string: *const TChar) -> tresult {
        if string.is_null() {
            return kInvalidArgument;
        }
        let mut text = Vec::new();
        let mut p = string;
        while *p != 0 && text.len() < 1 << 20 {
            text.push(*p);
            p = p.add(1);
        }
        self.set(id, Value::Text(text))
    }

    unsafe fn getString(&self, id: AttrID, string: *mut TChar, size_in_bytes: uint32) -> tresult {
        let room = size_in_bytes as usize / 2;
        if string.is_null() || room == 0 {
            return kInvalidArgument;
        }
        match self.get(id, |v| if let Value::Text(t) = v { Some(t.clone()) } else { None }) {
            Some(t) => {
                let n = t.len().min(room - 1);
                for (i, c) in t[..n].iter().enumerate() {
                    *string.add(i) = *c as TChar;
                }
                *string.add(n) = 0;
                kResultOk
            }
            None => kResultFalse,
        }
    }

    unsafe fn setBinary(&self, id: AttrID, data: *const c_void, size_in_bytes: uint32) -> tresult {
        if data.is_null() && size_in_bytes > 0 {
            return kInvalidArgument;
        }
        let bytes = if size_in_bytes == 0 { Vec::new() } else { std::slice::from_raw_parts(data as *const u8, size_in_bytes as usize).to_vec() };
        self.set(id, Value::Bytes(bytes))
    }

    /// The pointer stays valid while the list lives and the value is not replaced (as in Steinberg's own host).
    unsafe fn getBinary(&self, id: AttrID, data: *mut *const c_void, size_in_bytes: *mut uint32) -> tresult {
        if data.is_null() || size_in_bytes.is_null() {
            return kInvalidArgument;
        }
        match self.get(id, |v| if let Value::Bytes(b) = v { Some((b.as_ptr(), b.len())) } else { None }) {
            Some((p, n)) => {
                *data = p as *const c_void;
                *size_in_bytes = n as uint32;
                kResultOk
            }
            None => kResultFalse,
        }
    }
}

pub struct Message {
    id: Mutex<Option<CString>>,
    attributes: ComWrapper<AttributeList>,
}

impl Class for Message {
    type Interfaces = (IMessage,);
}

impl IMessageTrait for Message {
    unsafe fn getMessageID(&self) -> FIDString {
        self.id.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map_or(std::ptr::null(), |s| s.as_ptr())
    }

    unsafe fn setMessageID(&self, id: FIDString) {
        let id = (!id.is_null()).then(|| CStr::from_ptr(id).to_owned());
        *self.id.lock().unwrap_or_else(|e| e.into_inner()) = id;
    }

    /// Borrowed, not counted (as in Steinberg's own host).
    unsafe fn getAttributes(&self) -> *mut IAttributeList {
        self.attributes.as_com_ref::<IAttributeList>().map_or(std::ptr::null_mut(), |r| r.as_ptr())
    }
}

/// Messages made for plugins since the host started (reported by "meter", to check plugins really talk).
static MADE: AtomicUsize = AtomicUsize::new(0);

pub fn made() -> usize {
    MADE.load(Ordering::Relaxed)
}

fn guid(t: &TUID) -> [u8; 16] {
    t.map(|c| c as u8)
}

/// IHostApplication::createInstance: a new message or attribute list, when `cid` asks for one.
pub unsafe fn create(cid: *mut TUID, iid: *mut TUID, obj: *mut *mut c_void) -> tresult {
    if obj.is_null() {
        return kInvalidArgument;
    }
    *obj = std::ptr::null_mut();
    if cid.is_null() || iid.is_null() {
        return kInvalidArgument;
    }
    let (cid, iid) = (guid(&*cid), guid(&*iid));
    let made = if cid == IMessage::IID {
        MADE.fetch_add(1, Ordering::Relaxed);
        ComWrapper::new(Message { id: Mutex::new(None), attributes: ComWrapper::new(AttributeList::default()) }).to_com_ptr::<FUnknown>()
    } else if cid == IAttributeList::IID {
        ComWrapper::new(AttributeList::default()).to_com_ptr::<FUnknown>()
    } else {
        return kNoInterface;
    };
    let Some(made) = made else { return kNoInterface };
    // Hand out the interface the plugin asked for (it owns that reference).
    let unknown = made.as_ptr();
    let mut out = std::ptr::null_mut();
    let r = ((*(*unknown).vtbl).queryInterface)(unknown, iid.as_ptr() as *const TUID, &mut out);
    if r == kResultOk {
        *obj = out;
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use vst3::ComPtr;

    #[test]
    fn makes_messages_that_carry_values() {
        unsafe {
            let mut cid = IMessage::IID.map(|b| b as std::ffi::c_char);
            let mut iid = cid;
            let mut obj = std::ptr::null_mut();
            assert_eq!(create(&mut cid, &mut iid, &mut obj), kResultOk);
            let msg = ComPtr::<IMessage>::from_raw(obj as *mut IMessage).unwrap();
            msg.setMessageID(c"Hello".as_ptr());
            assert_eq!(CStr::from_ptr(msg.getMessageID()).to_str().unwrap(), "Hello");
            let attrs = vst3::ComRef::<IAttributeList>::from_raw(msg.getAttributes()).unwrap();
            attrs.setInt(c"n".as_ptr(), 42);
            let mut n = 0;
            assert_eq!(attrs.getInt(c"n".as_ptr(), &mut n), kResultOk);
            assert_eq!(n, 42);
            let wide: Vec<TChar> = "Hi".encode_utf16().map(|c| c as TChar).chain([0]).collect();
            attrs.setString(c"t".as_ptr(), wide.as_ptr());
            let mut out = [0 as TChar; 8];
            assert_eq!(attrs.getString(c"t".as_ptr(), out.as_mut_ptr(), 16), kResultOk);
            assert_eq!(&out[..3], &wide[..]);
            attrs.setBinary(c"b".as_ptr(), [1u8, 2, 3].as_ptr() as *const c_void, 3);
            let (mut p, mut len) = (std::ptr::null(), 0);
            assert_eq!(attrs.getBinary(c"b".as_ptr(), &mut p, &mut len), kResultOk);
            assert_eq!(std::slice::from_raw_parts(p as *const u8, len as usize), [1, 2, 3]);
            assert_eq!(attrs.getFloat(c"n".as_ptr(), &mut 0.0), kResultFalse);

            let mut other = [0 as std::ffi::c_char; 16];
            assert_eq!(create(&mut other, &mut iid, &mut obj), kNoInterface);
            assert!(obj.is_null());
        }
    }
}
