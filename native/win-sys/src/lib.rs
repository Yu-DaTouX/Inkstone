#![cfg(all(target_os = "windows", target_pointer_width = "64"))]

use std::ffi::c_void;
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::OnceLock;

type NapiEnv = *mut c_void;
type NapiValue = *mut c_void;
type NapiCallbackInfo = *mut c_void;
type NapiDeferred = *mut c_void;
type NapiAsyncWork = *mut c_void;
type NapiStatus = i32;
type NapiCallback = unsafe extern "C" fn(NapiEnv, NapiCallbackInfo) -> NapiValue;
type NapiAsyncExecuteCallback = unsafe extern "C" fn(NapiEnv, *mut c_void);
type NapiAsyncCompleteCallback = unsafe extern "C" fn(NapiEnv, NapiStatus, *mut c_void);

const NAPI_OK: NapiStatus = 0;
const NAPI_AUTO_LENGTH: usize = usize::MAX;

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleA(lpModuleName: *const u8) -> *mut c_void;
    fn GetProcAddress(hModule: *mut c_void, lpProcName: *const u8) -> *const c_void;
    fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: i32, dwProcessId: u32) -> *mut c_void;
    fn CloseHandle(hObject: *mut c_void) -> i32;
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(
        system_information_class: u32,
        system_information: *mut c_void,
        system_information_length: u32,
        return_length: *mut u32,
    ) -> i32;

    fn NtQueryInformationProcess(
        process_handle: *mut c_void,
        process_information_class: u32,
        process_information: *mut c_void,
        process_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

#[link(name = "iphlpapi")]
extern "system" {
    fn GetExtendedTcpTable(
        pTcpTable: *mut c_void,
        pdwSize: *mut u32,
        bOrder: i32,
        ulAf: u32,
        tableClass: u32,
        reserved: u32,
    ) -> u32;
}

struct NapiFns {
    create_function: unsafe extern "C" fn(
        NapiEnv,
        *const u8,
        usize,
        NapiCallback,
        *mut c_void,
        *mut NapiValue,
    ) -> NapiStatus,
    set_named_property:
        unsafe extern "C" fn(NapiEnv, NapiValue, *const u8, NapiValue) -> NapiStatus,
    get_cb_info: unsafe extern "C" fn(
        NapiEnv,
        NapiCallbackInfo,
        *mut usize,
        *mut NapiValue,
        *mut NapiValue,
        *mut *mut c_void,
    ) -> NapiStatus,
    get_value_bool: unsafe extern "C" fn(NapiEnv, NapiValue, *mut bool) -> NapiStatus,
    get_value_uint32: unsafe extern "C" fn(NapiEnv, NapiValue, *mut u32) -> NapiStatus,
    get_value_string_utf8:
        unsafe extern "C" fn(NapiEnv, NapiValue, *mut u8, usize, *mut usize) -> NapiStatus,
    get_boolean: unsafe extern "C" fn(NapiEnv, bool, *mut NapiValue) -> NapiStatus,
    create_array_with_length:
        unsafe extern "C" fn(NapiEnv, usize, *mut NapiValue) -> NapiStatus,
    set_element: unsafe extern "C" fn(NapiEnv, NapiValue, u32, NapiValue) -> NapiStatus,
    create_object: unsafe extern "C" fn(NapiEnv, *mut NapiValue) -> NapiStatus,
    create_uint32: unsafe extern "C" fn(NapiEnv, u32, *mut NapiValue) -> NapiStatus,
    create_double: unsafe extern "C" fn(NapiEnv, f64, *mut NapiValue) -> NapiStatus,
    create_string_utf8:
        unsafe extern "C" fn(NapiEnv, *const u8, usize, *mut NapiValue) -> NapiStatus,
    create_string_utf16:
        unsafe extern "C" fn(NapiEnv, *const u16, usize, *mut NapiValue) -> NapiStatus,
    create_promise: unsafe extern "C" fn(NapiEnv, *mut NapiDeferred, *mut NapiValue) -> NapiStatus,
    resolve_deferred: unsafe extern "C" fn(NapiEnv, NapiDeferred, NapiValue) -> NapiStatus,
    reject_deferred: unsafe extern "C" fn(NapiEnv, NapiDeferred, NapiValue) -> NapiStatus,
    create_async_work: unsafe extern "C" fn(
        NapiEnv,
        NapiValue,
        NapiValue,
        NapiAsyncExecuteCallback,
        NapiAsyncCompleteCallback,
        *mut c_void,
        *mut NapiAsyncWork,
    ) -> NapiStatus,
    queue_async_work: unsafe extern "C" fn(NapiEnv, NapiAsyncWork) -> NapiStatus,
    delete_async_work: unsafe extern "C" fn(NapiEnv, NapiAsyncWork) -> NapiStatus,
    throw_error: unsafe extern "C" fn(NapiEnv, *const u8, *const u8) -> NapiStatus,
}

static NAPI: OnceLock<Option<NapiFns>> = OnceLock::new();

unsafe fn resolve_sym(name: &[u8]) -> Option<*const c_void> {
    let exe = GetModuleHandleA(ptr::null());
    if !exe.is_null() {
        let p = GetProcAddress(exe, name.as_ptr());
        if !p.is_null() {
            return Some(p);
        }
    }
    let node_dll = GetModuleHandleA(b"node.dll\0".as_ptr());
    if !node_dll.is_null() {
        let p = GetProcAddress(node_dll, name.as_ptr());
        if !p.is_null() {
            return Some(p);
        }
    }
    None
}

unsafe fn load_napi() -> Option<NapiFns> {
    macro_rules! sym {
        ($name:literal) => {
            std::mem::transmute(resolve_sym(concat!($name, "\0").as_bytes())?)
        };
    }
    Some(NapiFns {
        create_function: sym!("napi_create_function"),
        set_named_property: sym!("napi_set_named_property"),
        get_cb_info: sym!("napi_get_cb_info"),
        get_value_bool: sym!("napi_get_value_bool"),
        get_value_uint32: sym!("napi_get_value_uint32"),
        get_value_string_utf8: sym!("napi_get_value_string_utf8"),
        get_boolean: sym!("napi_get_boolean"),
        create_array_with_length: sym!("napi_create_array_with_length"),
        set_element: sym!("napi_set_element"),
        create_object: sym!("napi_create_object"),
        create_uint32: sym!("napi_create_uint32"),
        create_double: sym!("napi_create_double"),
        create_string_utf8: sym!("napi_create_string_utf8"),
        create_string_utf16: sym!("napi_create_string_utf16"),
        create_promise: sym!("napi_create_promise"),
        resolve_deferred: sym!("napi_resolve_deferred"),
        reject_deferred: sym!("napi_reject_deferred"),
        create_async_work: sym!("napi_create_async_work"),
        queue_async_work: sym!("napi_queue_async_work"),
        delete_async_work: sym!("napi_delete_async_work"),
        throw_error: sym!("napi_throw_error"),
    })
}

fn napi() -> Option<&'static NapiFns> {
    NAPI.get_or_init(|| unsafe { load_napi() }).as_ref()
}

unsafe fn read_js_string(f: &NapiFns, env: NapiEnv, val: NapiValue) -> Option<String> {
    let mut len: usize = 0;
    if (f.get_value_string_utf8)(env, val, ptr::null_mut(), 0, &mut len) != NAPI_OK {
        return None;
    }
    let mut buf = vec![0u8; len + 1];
    let mut copied: usize = 0;
    if (f.get_value_string_utf8)(env, val, buf.as_mut_ptr(), buf.len(), &mut copied) != NAPI_OK {
        return None;
    }
    buf.truncate(copied);
    String::from_utf8(buf).ok()
}

// 1601-01-01 to 1970-01-01 in 100-nanosecond ticks.
const FILETIME_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
const SYSTEM_PROCESS_INFORMATION: u32 = 5;
const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004u32 as i32;
const STATUS_BUFFER_TOO_SMALL: i32 = 0xC000_0023u32 as i32;
const STATUS_BUFFER_OVERFLOW: i32 = 0x8000_0005u32 as i32;
const DEFAULT_MAX_CMD_CHARS: usize = 4000;

struct ProcessRow {
    pid: u32,
    ppid: u32,
    created: f64,
    name: Vec<u16>,
    command_line: Option<Vec<u16>>,
}

unsafe fn read_unicode_string(entry: *const u8, buf_start: usize, buf_end: usize) -> Vec<u16> {
    let len_bytes = *(entry as *const u16) as usize;
    if len_bytes < 2 {
        return Vec::new();
    }
    let ptr = *(entry.add(8) as *const *const u16);
    if ptr.is_null() {
        return Vec::new();
    }
    let addr = ptr as usize;
    if addr < buf_start || addr.saturating_add(len_bytes) > buf_end {
        return Vec::new();
    }
    std::slice::from_raw_parts(ptr, len_bytes / 2).to_vec()
}

unsafe fn read_command_line(pid: u32, tmp: &mut Vec<u64>, max_chars: usize) -> Option<Vec<u16>> {
    if pid <= 4 {
        return None;
    }
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if handle.is_null() {
        return None;
    }
    let mut need: u32 = 0;
    let mut status = NtQueryInformationProcess(
        handle,
        PROCESS_COMMAND_LINE_INFORMATION,
        tmp.as_mut_ptr() as *mut c_void,
        (tmp.len() * 8) as u32,
        &mut need,
    );
    if (status == STATUS_INFO_LENGTH_MISMATCH
        || status == STATUS_BUFFER_TOO_SMALL
        || status == STATUS_BUFFER_OVERFLOW)
        && need > 0
        && (need as usize) <= 512 * 1024
    {
        let words = ((need as usize) + 7) / 8 + 16;
        if tmp.len() < words {
            tmp.resize(words, 0);
        }
        status = NtQueryInformationProcess(
            handle,
            PROCESS_COMMAND_LINE_INFORMATION,
            tmp.as_mut_ptr() as *mut c_void,
            (tmp.len() * 8) as u32,
            &mut need,
        );
    }
    CloseHandle(handle);
    if status != 0 {
        return None;
    }
    let start = tmp.as_ptr() as usize;
    let end = start + tmp.len() * 8;
    let mut chars = read_unicode_string(tmp.as_ptr() as *const u8, start, end);
    if chars.is_empty() {
        return None;
    }
    if max_chars > 0 && chars.len() > max_chars {
        let mut cut = max_chars;
        if cut > 0 && (0xD800..=0xDBFF).contains(&chars[cut - 1]) {
            cut -= 1;
        }
        chars.truncate(cut);
    }
    Some(chars)
}

fn scan_processes(include_command_line: bool, max_cmd_chars: usize) -> Result<Vec<ProcessRow>, i32> {
    unsafe {
        let mut buf: Vec<u64> = vec![0; 1 << 17];
        let mut need: u32 = 0;
        loop {
            let status = NtQuerySystemInformation(
                SYSTEM_PROCESS_INFORMATION,
                buf.as_mut_ptr() as *mut c_void,
                (buf.len() * 8) as u32,
                &mut need,
            );
            if status == 0 {
                break;
            }
            if status != STATUS_INFO_LENGTH_MISMATCH {
                return Err(status);
            }
            let next_words = ((need as usize) / 8 + 4096).max(buf.len() * 2);
            if next_words > (1 << 24) {
                return Err(status);
            }
            buf.resize(next_words, 0);
        }

        let buf_start = buf.as_ptr() as usize;
        let buf_bytes = buf.len() * 8;
        let buf_end = buf_start + buf_bytes;
        let mut offset: usize = 0;
        let mut rows = Vec::with_capacity(512);
        let mut tmp: Vec<u64> = if include_command_line {
            vec![0; 4096]
        } else {
            Vec::new()
        };

        while offset + 0x60 <= buf_bytes {
            let p = (buf_start + offset) as *const u8;
            let next_entry = *(p as *const u32) as usize;
            let create_time = *(p.add(0x20) as *const i64);
            let name = read_unicode_string(p.add(0x38), buf_start, buf_end);
            let pid = *(p.add(0x50) as *const usize) as u32;
            let ppid = *(p.add(0x58) as *const usize) as u32;

            let created = if create_time > FILETIME_UNIX_EPOCH_100NS {
                ((create_time - FILETIME_UNIX_EPOCH_100NS) / 10_000) as f64
            } else {
                0.0
            };

            let command_line = if include_command_line {
                read_command_line(pid, &mut tmp, max_cmd_chars)
            } else {
                None
            };

            rows.push(ProcessRow {
                pid,
                ppid,
                created,
                name,
                command_line,
            });

            if next_entry == 0 {
                break;
            }
            match offset.checked_add(next_entry) {
                Some(next_offset) if next_offset < buf_bytes => offset = next_offset,
                _ => break,
            }
        }
        Ok(rows)
    }
}

struct TcpListenerRow {
    host: String,
    port: u32,
    pid: u32,
}

const AF_INET: u32 = 2;
const AF_INET6: u32 = 23;
const TCP_TABLE_OWNER_PID_LISTENER: u32 = 3;
const MIB_TCP_STATE_LISTEN: u32 = 2;
const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

fn query_tcp_family(af: u32, out: &mut Vec<TcpListenerRow>) -> Result<(), u32> {
    unsafe {
        let mut size: u32 = 0;
        let first = GetExtendedTcpTable(
            ptr::null_mut(),
            &mut size,
            0,
            af,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        );
        if first != ERROR_INSUFFICIENT_BUFFER && first != 0 {
            return Err(first);
        }
        let mut buf: Vec<u8> = vec![0; (size as usize).saturating_add(16384)];
        for _ in 0..3 {
            let mut cap = buf.len() as u32;
            let code = GetExtendedTcpTable(
                buf.as_mut_ptr() as *mut c_void,
                &mut cap,
                0,
                af,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
            if code == 0 {
                if buf.len() < 4 {
                    return Ok(());
                }
                let count = u32::from_ne_bytes(buf[0..4].try_into().unwrap()) as usize;
                let base = buf.as_ptr().add(4);
                if af == AF_INET {
                    let row_size = 24usize;
                    let max_rows = (buf.len() - 4) / row_size;
                    for i in 0..count.min(max_rows) {
                        let r = base.add(i * row_size);
                        let state = *(r as *const u32);
                        if state != MIB_TCP_STATE_LISTEN {
                            continue;
                        }
                        let addr_raw = *(r.add(4) as *const u32);
                        let port_raw = *(r.add(8) as *const u32);
                        let pid = *(r.add(20) as *const u32);
                        let host = Ipv4Addr::from(addr_raw.to_ne_bytes()).to_string();
                        let port = u16::from_be((port_raw & 0xFFFF) as u16) as u32;
                        out.push(TcpListenerRow { host, port, pid });
                    }
                } else if af == AF_INET6 {
                    let row_size = 56usize;
                    let max_rows = (buf.len() - 4) / row_size;
                    for i in 0..count.min(max_rows) {
                        let r = base.add(i * row_size);
                        let state = *(r.add(48) as *const u32);
                        if state != MIB_TCP_STATE_LISTEN {
                            continue;
                        }
                        let mut addr = [0u8; 16];
                        ptr::copy_nonoverlapping(r, addr.as_mut_ptr(), 16);
                        let port_raw = *(r.add(20) as *const u32);
                        let pid = *(r.add(52) as *const u32);
                        let host = Ipv6Addr::from(addr).to_string();
                        let port = u16::from_be((port_raw & 0xFFFF) as u16) as u32;
                        out.push(TcpListenerRow { host, port, pid });
                    }
                }
                return Ok(());
            }
            if code != ERROR_INSUFFICIENT_BUFFER {
                return Err(code);
            }
            buf.resize((cap as usize).saturating_add(16384), 0);
        }
        Err(ERROR_INSUFFICIENT_BUFFER)
    }
}

// ---- Pure-Rust SHA-256 (FIPS 180-4) for zero-dependency snapshot hashing ----

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

#[inline]
fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    for i in 0..16 {
        w[i] = u32::from_be_bytes([
            block[i * 4],
            block[i * 4 + 1],
            block[i * 4 + 2],
            block[i * 4 + 3],
        ]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let t1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let t2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

fn sha256_hex16(data: &[u8]) -> [u8; 16] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut chunks = data.chunks_exact(64);
    for chunk in &mut chunks {
        let block: &[u8; 64] = chunk.try_into().unwrap();
        sha256_compress(&mut state, block);
    }
    let rem = chunks.remainder();
    let mut pad = [0u8; 128];
    pad[..rem.len()].copy_from_slice(rem);
    pad[rem.len()] = 0x80;
    let total_bits = (data.len() as u64) * 8;
    let pad_len = if rem.len() < 56 { 64 } else { 128 };
    pad[pad_len - 8..pad_len].copy_from_slice(&total_bits.to_be_bytes());
    let b0: &[u8; 64] = pad[0..64].try_into().unwrap();
    sha256_compress(&mut state, b0);
    if pad_len == 128 {
        let b1: &[u8; 64] = pad[64..128].try_into().unwrap();
        sha256_compress(&mut state, b1);
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = [0u8; 16];
    for (wi, &word) in state[0..2].iter().enumerate() {
        for bi in 0..4 {
            let byte = ((word >> (24 - bi * 8)) & 0xff) as usize;
            let idx = wi * 8 + bi * 2;
            out[idx] = HEX[byte >> 4];
            out[idx + 1] = HEX[byte & 0xf];
        }
    }
    out
}

// ---- Non-Git directory snapshot walker matching snapshots.ts ----

const TREE_MAX_FILES: usize = 4000;
const TREE_MAX_DEPTH: usize = 12;
const TREE_CONTENT_MAX_BYTES: usize = 256 * 1024;
const TREE_CONTENT_BUDGET: usize = 12 * 1024 * 1024;

fn is_skip_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "out"
            | "dist"
            | "build"
            | "release"
            | ".next"
            | ".cache"
            | ".turbo"
            | "coverage"
            | "__pycache__"
            | ".venv"
            | "venv"
            | "env"
            | "target"
            | "vendor"
            | ".idea"
            | ".vscode"
            | ".gradle"
            | "obj"
            | "bin"
    )
}

struct WalkFile {
    key: String,
    size: u64,
    mtime_ms: f64,
    hash: Option<[u8; 16]>,
    content: Option<String>,
}

struct WalkResult {
    truncated: bool,
    unreadable: bool,
    unreadable_dirs: u32,
    files: Vec<WalkFile>,
}

struct WalkState {
    truncated: bool,
    unreadable: bool,
    unreadable_dirs: u32,
    stopped: bool,
    found: Vec<(String, PathBuf)>,
}

fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn walk_dir_rec(abs: &Path, rel: &str, depth: usize, state: &mut WalkState) {
    if state.stopped {
        return;
    }
    if depth > TREE_MAX_DEPTH {
        state.truncated = true;
        return;
    }
    let rd = match fs::read_dir(abs) {
        Ok(rd) => rd,
        Err(_) => {
            state.unreadable_dirs += 1;
            if rel.is_empty() {
                state.unreadable = true;
                state.truncated = true;
            }
            return;
        }
    };
    let mut entries: Vec<(String, fs::DirEntry)> = Vec::new();
    for item in rd {
        if let Ok(entry) = item {
            let name = entry.file_name().to_string_lossy().into_owned();
            entries.push((name, entry));
        }
    }
    entries.sort_by(|(a, _), (b, _)| cmp_utf16(a, b));

    let mut files: Vec<(String, fs::DirEntry)> = Vec::new();
    let mut dirs: Vec<(String, std::path::PathBuf)> = Vec::new();
    for (name, entry) in entries {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_file() {
            files.push((name, entry));
        } else if ft.is_dir() && !is_skip_dir(&name) {
            dirs.push((name, entry.path()));
        }
    }

    let remaining = TREE_MAX_FILES.saturating_sub(state.found.len());
    if remaining == 0 {
        state.stopped = true;
        state.truncated = true;
        return;
    }
    let take_len = files.len().min(remaining);
    if take_len < files.len() {
        state.truncated = true;
    }
    for (name, entry) in files.into_iter().take(take_len) {
        let key = if rel.is_empty() {
            name
        } else {
            let mut k = String::with_capacity(rel.len() + 1 + name.len());
            k.push_str(rel);
            k.push('/');
            k.push_str(&name);
            k
        };
        state.found.push((key, entry.path()));
    }
    if state.found.len() >= TREE_MAX_FILES {
        state.stopped = true;
        state.truncated = true;
        return;
    }
    for (name, path) in dirs {
        if state.stopped {
            break;
        }
        let next_rel = if rel.is_empty() {
            name
        } else {
            let mut k = String::with_capacity(rel.len() + 1 + name.len());
            k.push_str(rel);
            k.push('/');
            k.push_str(&name);
            k
        };
        walk_dir_rec(&path, &next_rel, depth + 1, state);
    }
}

// DirEntry::metadata() returns the size and time cached in the directory, which NTFS only
// refreshes once the writer closes its handle; fs::metadata asks the file itself.
fn stat_file(path: &Path) -> Option<(u64, f64)> {
    let meta = fs::metadata(path).ok()?;
    // Match Node's seconds + fractional milliseconds before rounding to f64.
    // A single FILETIME tick can be lost if the full epoch delta is cast first.
    let ticks = i128::from(meta.last_write_time()) - i128::from(FILETIME_UNIX_EPOCH_100NS);
    let mtime_ms = ticks.div_euclid(10_000_000) as f64 * 1000.0
        + ticks.rem_euclid(10_000_000) as f64 / 10_000.0;
    Some((meta.len(), mtime_ms))
}

const STAT_MAX_THREADS: usize = 8;
const STAT_MIN_PER_THREAD: usize = 64;

fn stat_files(found: &[(String, PathBuf)]) -> Vec<Option<(u64, f64)>> {
    let mut out = vec![None; found.len()];
    let fill = |files: &[(String, PathBuf)], slots: &mut [Option<(u64, f64)>]| {
        for ((_, path), slot) in files.iter().zip(slots) {
            *slot = stat_file(path);
        }
    };
    let threads = std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(STAT_MAX_THREADS)
        .min(found.len() / STAT_MIN_PER_THREAD);
    if threads <= 1 {
        fill(found, &mut out);
        return out;
    }
    let size = found.len().div_ceil(threads);
    let mut started = vec![false; threads];
    std::thread::scope(|scope| {
        for ((files, slots), ok) in found.chunks(size).zip(out.chunks_mut(size)).zip(&mut started) {
            // thread::spawn panics when the OS refuses a thread, and panics abort the whole app.
            *ok = std::thread::Builder::new()
                .spawn_scoped(scope, move || fill(files, slots))
                .is_ok();
        }
    });
    for ((files, slots), ok) in found.chunks(size).zip(out.chunks_mut(size)).zip(&started) {
        if !ok {
            fill(files, slots);
        }
    }
    out
}

fn walk_snapshot(root: &str, include_content: bool) -> WalkResult {
    let mut state = WalkState {
        truncated: false,
        unreadable: false,
        unreadable_dirs: 0,
        stopped: false,
        found: Vec::with_capacity(256),
    };
    walk_dir_rec(Path::new(root), "", 0, &mut state);

    let mut budget = TREE_CONTENT_BUDGET;
    let mut out = Vec::with_capacity(state.found.len());
    let stats = stat_files(&state.found);
    for ((key, path), stat) in state.found.into_iter().zip(stats) {
        let Some((size, mtime_ms)) = stat else {
            state.unreadable_dirs += 1;
            continue;
        };
        let mut hash = None;
        let mut content = None;
        if include_content && (size as usize) <= TREE_CONTENT_MAX_BYTES && (size as usize) <= budget
        {
            if let Ok(bytes) = fs::read(&path) {
                hash = Some(sha256_hex16(&bytes));
                if !bytes.contains(&0) {
                    content = Some(String::from_utf8_lossy(&bytes).into_owned());
                }
                budget = budget.saturating_sub(bytes.len());
            }
        }
        out.push(WalkFile {
            key,
            size,
            mtime_ms,
            hash,
            content,
        });
    }
    WalkResult {
        truncated: state.truncated,
        unreadable: state.unreadable,
        unreadable_dirs: state.unreadable_dirs,
        files: out,
    }
}

unsafe extern "C" fn js_list_processes(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let f = match napi() {
        Some(f) => f,
        None => return ptr::null_mut(),
    };
    let mut argc: usize = 2;
    let mut argv: [NapiValue; 2] = [ptr::null_mut(); 2];
    (f.get_cb_info)(
        env,
        info,
        &mut argc,
        argv.as_mut_ptr(),
        ptr::null_mut(),
        ptr::null_mut(),
    );

    let mut include_cmd = false;
    if argc >= 1 && !argv[0].is_null() {
        let mut b = false;
        if (f.get_value_bool)(env, argv[0], &mut b) == NAPI_OK {
            include_cmd = b;
        }
    }
    let mut max_cmd_chars = DEFAULT_MAX_CMD_CHARS;
    if argc >= 2 && !argv[1].is_null() {
        let mut n = 0u32;
        if (f.get_value_uint32)(env, argv[1], &mut n) == NAPI_OK && n > 0 {
            max_cmd_chars = n as usize;
        }
    }

    let rows = match scan_processes(include_cmd, max_cmd_chars) {
        Ok(rows) => rows,
        Err(code) => {
            let msg = format!("NtQuerySystemInformation failed: 0x{:08x}\0", code as u32);
            (f.throw_error)(env, b"EWINPROC\0".as_ptr(), msg.as_ptr());
            return ptr::null_mut();
        }
    };

    let mut arr: NapiValue = ptr::null_mut();
    if (f.create_array_with_length)(env, rows.len(), &mut arr) != NAPI_OK {
        return ptr::null_mut();
    }

    for (idx, row) in rows.iter().enumerate() {
        let mut obj: NapiValue = ptr::null_mut();
        if (f.create_object)(env, &mut obj) != NAPI_OK {
            return ptr::null_mut();
        }

        let mut v_pid: NapiValue = ptr::null_mut();
        (f.create_uint32)(env, row.pid, &mut v_pid);
        (f.set_named_property)(env, obj, b"pid\0".as_ptr(), v_pid);

        let mut v_ppid: NapiValue = ptr::null_mut();
        (f.create_uint32)(env, row.ppid, &mut v_ppid);
        (f.set_named_property)(env, obj, b"ppid\0".as_ptr(), v_ppid);

        let mut v_created: NapiValue = ptr::null_mut();
        (f.create_double)(env, row.created, &mut v_created);
        (f.set_named_property)(env, obj, b"created\0".as_ptr(), v_created);

        if !row.name.is_empty() {
            let mut v_name: NapiValue = ptr::null_mut();
            (f.create_string_utf16)(env, row.name.as_ptr(), row.name.len(), &mut v_name);
            (f.set_named_property)(env, obj, b"name\0".as_ptr(), v_name);
        }

        if let Some(cmd) = &row.command_line {
            let mut v_cmd: NapiValue = ptr::null_mut();
            (f.create_string_utf16)(env, cmd.as_ptr(), cmd.len(), &mut v_cmd);
            (f.set_named_property)(env, obj, b"commandLine\0".as_ptr(), v_cmd);
        }

        (f.set_element)(env, arr, idx as u32, obj);
    }

    arr
}

unsafe extern "C" fn js_list_tcp_listeners(env: NapiEnv, _info: NapiCallbackInfo) -> NapiValue {
    let f = match napi() {
        Some(f) => f,
        None => return ptr::null_mut(),
    };
    let mut rows = Vec::with_capacity(64);
    let r4 = query_tcp_family(AF_INET, &mut rows);
    let r6 = query_tcp_family(AF_INET6, &mut rows);
    if let (Err(c4), Err(c6)) = (r4, r6) {
        let msg = format!("GetExtendedTcpTable failed: v4={}, v6={}\0", c4, c6);
        (f.throw_error)(env, b"EWINTCP\0".as_ptr(), msg.as_ptr());
        return ptr::null_mut();
    }

    let mut arr: NapiValue = ptr::null_mut();
    if (f.create_array_with_length)(env, rows.len(), &mut arr) != NAPI_OK {
        return ptr::null_mut();
    }

    for (idx, row) in rows.iter().enumerate() {
        let mut obj: NapiValue = ptr::null_mut();
        if (f.create_object)(env, &mut obj) != NAPI_OK {
            return ptr::null_mut();
        }

        let mut v_host: NapiValue = ptr::null_mut();
        (f.create_string_utf8)(env, row.host.as_ptr(), row.host.len(), &mut v_host);
        (f.set_named_property)(env, obj, b"host\0".as_ptr(), v_host);

        let mut v_port: NapiValue = ptr::null_mut();
        (f.create_uint32)(env, row.port, &mut v_port);
        (f.set_named_property)(env, obj, b"port\0".as_ptr(), v_port);

        let mut v_pid: NapiValue = ptr::null_mut();
        (f.create_uint32)(env, row.pid, &mut v_pid);
        (f.set_named_property)(env, obj, b"pid\0".as_ptr(), v_pid);

        (f.set_element)(env, arr, idx as u32, obj);
    }

    arr
}

unsafe fn build_walk_result_js(f: &NapiFns, env: NapiEnv, res: &WalkResult) -> NapiValue {
    let mut root_obj: NapiValue = ptr::null_mut();
    if (f.create_object)(env, &mut root_obj) != NAPI_OK {
        return ptr::null_mut();
    }

    let mut v_trunc: NapiValue = ptr::null_mut();
    (f.get_boolean)(env, res.truncated, &mut v_trunc);
    (f.set_named_property)(env, root_obj, b"truncated\0".as_ptr(), v_trunc);

    let mut v_unread: NapiValue = ptr::null_mut();
    (f.get_boolean)(env, res.unreadable, &mut v_unread);
    (f.set_named_property)(env, root_obj, b"unreadable\0".as_ptr(), v_unread);

    let mut v_udirs: NapiValue = ptr::null_mut();
    (f.create_uint32)(env, res.unreadable_dirs, &mut v_udirs);
    (f.set_named_property)(env, root_obj, b"unreadableDirs\0".as_ptr(), v_udirs);

    let mut arr: NapiValue = ptr::null_mut();
    if (f.create_array_with_length)(env, res.files.len(), &mut arr) != NAPI_OK {
        return ptr::null_mut();
    }

    for (idx, file) in res.files.iter().enumerate() {
        let mut obj: NapiValue = ptr::null_mut();
        if (f.create_object)(env, &mut obj) != NAPI_OK {
            return ptr::null_mut();
        }

        let mut v_key: NapiValue = ptr::null_mut();
        (f.create_string_utf8)(env, file.key.as_ptr(), file.key.len(), &mut v_key);
        (f.set_named_property)(env, obj, b"key\0".as_ptr(), v_key);

        let mut v_size: NapiValue = ptr::null_mut();
        (f.create_double)(env, file.size as f64, &mut v_size);
        (f.set_named_property)(env, obj, b"size\0".as_ptr(), v_size);

        let mut v_mtime: NapiValue = ptr::null_mut();
        (f.create_double)(env, file.mtime_ms, &mut v_mtime);
        (f.set_named_property)(env, obj, b"mtimeMs\0".as_ptr(), v_mtime);

        if let Some(hash) = &file.hash {
            let mut v_hash: NapiValue = ptr::null_mut();
            (f.create_string_utf8)(env, hash.as_ptr(), hash.len(), &mut v_hash);
            (f.set_named_property)(env, obj, b"hash\0".as_ptr(), v_hash);
        }

        if let Some(content) = &file.content {
            let mut v_content: NapiValue = ptr::null_mut();
            (f.create_string_utf8)(env, content.as_ptr(), content.len(), &mut v_content);
            (f.set_named_property)(env, obj, b"content\0".as_ptr(), v_content);
        }

        (f.set_element)(env, arr, idx as u32, obj);
    }

    (f.set_named_property)(env, root_obj, b"files\0".as_ptr(), arr);
    root_obj
}

unsafe extern "C" fn js_walk_snapshot(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let f = match napi() {
        Some(f) => f,
        None => return ptr::null_mut(),
    };
    let mut argc: usize = 2;
    let mut argv: [NapiValue; 2] = [ptr::null_mut(); 2];
    (f.get_cb_info)(
        env,
        info,
        &mut argc,
        argv.as_mut_ptr(),
        ptr::null_mut(),
        ptr::null_mut(),
    );

    if argc < 1 || argv[0].is_null() {
        (f.throw_error)(env, b"EINVAL\0".as_ptr(), b"root path required\0".as_ptr());
        return ptr::null_mut();
    }
    let Some(root) = read_js_string(f, env, argv[0]) else {
        (f.throw_error)(env, b"EINVAL\0".as_ptr(), b"invalid root path\0".as_ptr());
        return ptr::null_mut();
    };
    let mut include_content = true;
    if argc >= 2 && !argv[1].is_null() {
        let mut b = true;
        if (f.get_value_bool)(env, argv[1], &mut b) == NAPI_OK {
            include_content = b;
        }
    }

    let res = walk_snapshot(&root, include_content);
    build_walk_result_js(f, env, &res)
}

struct WalkAsyncTask {
    root: String,
    include_content: bool,
    deferred: NapiDeferred,
    work: NapiAsyncWork,
    result: Option<WalkResult>,
}

unsafe extern "C" fn walk_async_execute(_env: NapiEnv, data: *mut c_void) {
    let task = &mut *(data as *mut WalkAsyncTask);
    task.result = Some(walk_snapshot(&task.root, task.include_content));
}

unsafe extern "C" fn walk_async_complete(env: NapiEnv, status: NapiStatus, data: *mut c_void) {
    let task = Box::from_raw(data as *mut WalkAsyncTask);
    if let Some(f) = napi() {
        if status == NAPI_OK {
            if let Some(res) = &task.result {
                let js_val = build_walk_result_js(f, env, res);
                (f.resolve_deferred)(env, task.deferred, js_val);
            } else {
                let mut msg: NapiValue = ptr::null_mut();
                (f.create_string_utf8)(env, b"walk failed".as_ptr(), 11, &mut msg);
                (f.reject_deferred)(env, task.deferred, msg);
            }
        } else {
            let mut msg: NapiValue = ptr::null_mut();
            (f.create_string_utf8)(env, b"walk cancelled".as_ptr(), 14, &mut msg);
            (f.reject_deferred)(env, task.deferred, msg);
        }
        (f.delete_async_work)(env, task.work);
    }
}

unsafe extern "C" fn js_walk_snapshot_async(env: NapiEnv, info: NapiCallbackInfo) -> NapiValue {
    let f = match napi() {
        Some(f) => f,
        None => return ptr::null_mut(),
    };
    let mut argc: usize = 2;
    let mut argv: [NapiValue; 2] = [ptr::null_mut(); 2];
    (f.get_cb_info)(
        env,
        info,
        &mut argc,
        argv.as_mut_ptr(),
        ptr::null_mut(),
        ptr::null_mut(),
    );

    if argc < 1 || argv[0].is_null() {
        (f.throw_error)(env, b"EINVAL\0".as_ptr(), b"root path required\0".as_ptr());
        return ptr::null_mut();
    }
    let Some(root) = read_js_string(f, env, argv[0]) else {
        (f.throw_error)(env, b"EINVAL\0".as_ptr(), b"invalid root path\0".as_ptr());
        return ptr::null_mut();
    };
    let mut include_content = true;
    if argc >= 2 && !argv[1].is_null() {
        let mut b = true;
        if (f.get_value_bool)(env, argv[1], &mut b) == NAPI_OK {
            include_content = b;
        }
    }

    let mut deferred: NapiDeferred = ptr::null_mut();
    let mut promise: NapiValue = ptr::null_mut();
    if (f.create_promise)(env, &mut deferred, &mut promise) != NAPI_OK {
        return ptr::null_mut();
    }

    let mut resource_name: NapiValue = ptr::null_mut();
    (f.create_string_utf8)(env, b"win_sys_walk_snapshot".as_ptr(), 21, &mut resource_name);

    let task = Box::into_raw(Box::new(WalkAsyncTask {
        root,
        include_content,
        deferred,
        work: ptr::null_mut(),
        result: None,
    }));

    let mut work: NapiAsyncWork = ptr::null_mut();
    if (f.create_async_work)(
        env,
        ptr::null_mut(),
        resource_name,
        walk_async_execute,
        walk_async_complete,
        task as *mut c_void,
        &mut work,
    ) != NAPI_OK
    {
        drop(Box::from_raw(task));
        (f.throw_error)(env, b"EASYNC\0".as_ptr(), b"failed to create async work\0".as_ptr());
        return ptr::null_mut();
    }
    (*task).work = work;

    if (f.queue_async_work)(env, work) != NAPI_OK {
        (f.delete_async_work)(env, work);
        drop(Box::from_raw(task));
        (f.throw_error)(env, b"EASYNC\0".as_ptr(), b"failed to queue async work\0".as_ptr());
        return ptr::null_mut();
    }

    promise
}

#[no_mangle]
pub unsafe extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    8
}

#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(env: NapiEnv, exports: NapiValue) -> NapiValue {
    let f = match napi() {
        Some(f) => f,
        None => return ptr::null_mut(),
    };

    let mut fn_procs: NapiValue = ptr::null_mut();
    if (f.create_function)(
        env,
        b"listProcesses\0".as_ptr(),
        NAPI_AUTO_LENGTH,
        js_list_processes,
        ptr::null_mut(),
        &mut fn_procs,
    ) == NAPI_OK
    {
        (f.set_named_property)(env, exports, b"listProcesses\0".as_ptr(), fn_procs);
    }

    let mut fn_tcp: NapiValue = ptr::null_mut();
    if (f.create_function)(
        env,
        b"listTcpListeners\0".as_ptr(),
        NAPI_AUTO_LENGTH,
        js_list_tcp_listeners,
        ptr::null_mut(),
        &mut fn_tcp,
    ) == NAPI_OK
    {
        (f.set_named_property)(env, exports, b"listTcpListeners\0".as_ptr(), fn_tcp);
    }

    let mut fn_walk: NapiValue = ptr::null_mut();
    if (f.create_function)(
        env,
        b"walkSnapshot\0".as_ptr(),
        NAPI_AUTO_LENGTH,
        js_walk_snapshot,
        ptr::null_mut(),
        &mut fn_walk,
    ) == NAPI_OK
    {
        (f.set_named_property)(env, exports, b"walkSnapshot\0".as_ptr(), fn_walk);
    }

    let mut fn_walk_async: NapiValue = ptr::null_mut();
    if (f.create_function)(
        env,
        b"walkSnapshotAsync\0".as_ptr(),
        NAPI_AUTO_LENGTH,
        js_walk_snapshot_async,
        ptr::null_mut(),
        &mut fn_walk_async,
    ) == NAPI_OK
    {
        (f.set_named_property)(env, exports, b"walkSnapshotAsync\0".as_ptr(), fn_walk_async);
    }

    exports
}
