//! SimConnect wire format: little-endian packets with a 16-byte header
//! (size, protocol, 0xF0000000 | function id, send id) going to the simulator,
//! and (size, protocol, receive id) coming back.

/// Protocol 5 ("KittyHawk"): understood by MSFS 2020 and MSFS 2024.
pub const PROTOCOL_KITTYHAWK: u32 = 5;
/// Protocol 6 ("SunRise"): only MSFS 2024, for its lists of aircraft and liveries.
pub const PROTOCOL_SUNRISE: u32 = 6;
pub const OBJECT_ID_USER: u32 = 0;
pub const UNUSED: u32 = 0xFFFF_FFFF;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum DataType {
    Int32 = 1,
    Float64 = 4,
    String32 = 6,
    String64 = 7,
    String256 = 9,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum Period {
    Never = 0,
    Once = 1,
    VisualFrame = 2,
    SimFrame = 3,
    Second = 4,
}

pub const DATA_REQUEST_FLAG_CHANGED: u32 = 1;

struct Packet {
    buf: Vec<u8>,
}

impl Packet {
    fn new(function: u32) -> Self {
        let mut buf = Vec::with_capacity(256);
        buf.extend_from_slice(&0u32.to_le_bytes()); // size, set in build()
        buf.extend_from_slice(&PROTOCOL_KITTYHAWK.to_le_bytes());
        buf.extend_from_slice(&(0xF000_0000u32 | function).to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes()); // send id, set in build()
        Self { buf }
    }
    fn sunrise(function: u32) -> Self {
        let mut p = Self::new(function);
        p.buf[4..8].copy_from_slice(&PROTOCOL_SUNRISE.to_le_bytes());
        p
    }
    fn u32(mut self, v: u32) -> Self {
        self.buf.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn f32(mut self, v: f32) -> Self {
        self.buf.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn u64(mut self, v: u64) -> Self {
        self.buf.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn f64(mut self, v: f64) -> Self {
        self.buf.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn u8(mut self, v: u8) -> Self {
        self.buf.push(v);
        self
    }
    /// Fixed-length, NUL-padded Latin-1 string.
    fn string(mut self, s: &str, fixed: usize) -> Self {
        let bytes: Vec<u8> = s.chars().map(|c| if (c as u32) < 256 { c as u8 } else { b'?' }).take(fixed.saturating_sub(1).max(1)).collect();
        let n = bytes.len();
        self.buf.extend_from_slice(&bytes);
        self.buf.resize(self.buf.len() + fixed.saturating_sub(n), 0);
        self
    }
    fn build(mut self, send_id: u32) -> Vec<u8> {
        let size = self.buf.len() as u32;
        self.buf[0..4].copy_from_slice(&size.to_le_bytes());
        self.buf[12..16].copy_from_slice(&send_id.to_le_bytes());
        self.buf
    }
}

pub fn open(app_name: &str, send_id: u32) -> Vec<u8> {
    Packet::new(0x01)
        .string(app_name, 256)
        .u32(0)
        .u8(0)
        .string("HK", 3)
        .u32(11)
        .u32(0)
        .u32(62651)
        .u32(3)
        .build(send_id)
}

/// Connect as an MSFS 2024 program.
pub fn open_sunrise(app_name: &str, send_id: u32) -> Vec<u8> {
    Packet::sunrise(0x01).string(app_name, 256).u32(0).u8(0).string("RS", 3).u32(12).u32(2).u32(282_174).u32(999).build(send_id)
}

/// Every aircraft the pilot can choose, with the liveries that go with it (MSFS 2024).
pub fn enumerate_models(request_id: u32, send_id: u32) -> Vec<u8> {
    Packet::sunrise(0x5b).u32(request_id).u32(0).build(send_id)
}

pub fn flight_load(path: &str, send_id: u32) -> Vec<u8> {
    Packet::sunrise(0x3d).string(path, 260).build(send_id)
}

pub fn add_to_facility_definition(define_id: u32, field: &str, send_id: u32) -> Vec<u8> {
    Packet::sunrise(0x45).u32(define_id).string(field, 256).build(send_id)
}

pub fn request_facility_data(define_id: u32, request_id: u32, icao: &str, send_id: u32) -> Vec<u8> {
    Packet::sunrise(0x46).u32(define_id).u32(request_id).string(icao, 16).string("", 4).build(send_id)
}

pub fn add_to_data_definition(define_id: u32, name: &str, unit: Option<&str>, data_type: DataType, send_id: u32) -> Vec<u8> {
    Packet::new(0x0c)
        .u32(define_id)
        .string(name, 256)
        .string(unit.unwrap_or(""), 256)
        .u32(data_type as u32)
        .f32(0.0)
        .u32(UNUSED)
        .build(send_id)
}

#[allow(clippy::too_many_arguments)]
pub fn request_data_on_sim_object(
    request_id: u32,
    define_id: u32,
    object_id: u32,
    period: Period,
    flags: u32,
    origin: u32,
    interval: u32,
    limit: u32,
    send_id: u32,
) -> Vec<u8> {
    Packet::new(0x0e)
        .u32(request_id)
        .u32(define_id)
        .u32(object_id)
        .u32(period as u32)
        .u32(flags)
        .u32(origin)
        .u32(interval)
        .u32(limit)
        .build(send_id)
}

pub const SIMOBJECT_TYPE_AIRCRAFT: u32 = 2;

/// Data for every object of a type within a radius (one message per object).
pub fn request_data_on_sim_object_type(request_id: u32, define_id: u32, radius_m: u32, object_type: u32, send_id: u32) -> Vec<u8> {
    Packet::new(0x0f).u32(request_id).u32(define_id).u32(radius_m).u32(object_type).build(send_id)
}

pub fn subscribe_to_system_event(event_id: u32, name: &str, send_id: u32) -> Vec<u8> {
    Packet::new(0x17).u32(event_id).string(name, 256).build(send_id)
}

/// Give an event of the simulator a number, to send it with.
pub fn map_client_event(event_id: u32, name: &str, send_id: u32) -> Vec<u8> {
    Packet::new(0x04).u32(event_id).string(name, 256).build(send_id)
}

/// Send an event to the user's aircraft, before anything else in the simulator gets to it.
pub fn transmit_client_event(event_id: u32, data: u32, send_id: u32) -> Vec<u8> {
    const HIGHEST: u32 = 1;
    const GROUP_IS_PRIORITY: u32 = 0x10;
    Packet::new(0x05).u32(OBJECT_ID_USER).u32(event_id).u32(data).u32(HIGHEST).u32(GROUP_IS_PRIORITY).build(send_id)
}

/// Write one number to a definition of one variable.
pub fn set_number(define_id: u32, value: f64, send_id: u32) -> Vec<u8> {
    Packet::new(0x10).u32(define_id).u32(OBJECT_ID_USER).u32(0).u32(1).u32(8).f64(value).build(send_id)
}

/// The controls in the cockpit of the current aircraft (input events).
pub fn enumerate_input_events(request_id: u32, send_id: u32) -> Vec<u8> {
    Packet::new(0x4f).u32(request_id).build(send_id)
}

pub fn set_input_event(hash: u64, value: f64, send_id: u32) -> Vec<u8> {
    Packet::new(0x51).u64(hash).u32(8).f64(value).build(send_id)
}

/// Give a block of memory that an aircraft shares a number.
pub fn map_client_data(data_id: u32, name: &str, send_id: u32) -> Vec<u8> {
    Packet::new(0x37).string(name, 256).u32(data_id).build(send_id)
}

/// A definition of the first `size` bytes of such a block.
pub fn add_to_client_data_definition(define_id: u32, size: u32, send_id: u32) -> Vec<u8> {
    Packet::new(0x39).u32(define_id).u32(0).u32(size).f32(0.0).u32(0).build(send_id)
}

/// Have it sent every time the aircraft writes it, when something in it is new.
pub fn request_client_data(data_id: u32, request_id: u32, define_id: u32, send_id: u32) -> Vec<u8> {
    const ON_SET: u32 = 3;
    Packet::new(0x3b).u32(data_id).u32(request_id).u32(define_id).u32(ON_SET).u32(DATA_REQUEST_FLAG_CHANGED).u32(0).u32(0).u32(0).build(send_id)
}

/// One control in the cockpit.
#[derive(Debug, Clone, PartialEq)]
pub struct InputEvent {
    pub name: String,
    pub hash: u64,
}

/// A part of the answer to [`enumerate_input_events`], and whether it was the last part.
pub fn decode_input_events(body: &[u8]) -> Option<(Vec<InputEvent>, bool)> {
    const LIST: u32 = 34;
    let mut r = Reader::new(body);
    let _protocol = r.u32();
    if r.u32() != LIST {
        return None;
    }
    let (_request, count, entry, out_of) = (r.u32(), r.u32() as usize, r.u32(), r.u32());
    let rest = &body[r.pos..];
    let last = entry + 1 >= out_of;
    // An entry is a name of 64, a hash of 8 and a type of 4, and longer in newer versions.
    let size = rest.len().checked_div(count).unwrap_or(0);
    if size < 76 {
        return Some((Vec::new(), last));
    }
    let one = |e: &[u8]| InputEvent { name: Reader::new(e).string(64), hash: u64::from_le_bytes(e[64..72].try_into().unwrap()) };
    Some((rest.chunks_exact(size).take(count).map(one).filter(|e| !e.name.is_empty()).collect(), last))
}

/// Messages from the simulator that the tracker uses.
#[derive(Debug, Clone, PartialEq)]
pub enum Recv {
    Open { application_name: String, version_major: u32 },
    Quit,
    Exception { exception: u32, send_id: u32, index: u32 },
    Event { group_id: u32, event_id: u32, data: u32 },
    SimObjectData { request_id: u32, define_id: u32, object_id: u32, entry: u32, out_of: u32, data: Vec<u8> },
    Other(u32),
}

/// Reader over a received payload.
pub struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }
    fn take(&mut self, n: usize) -> &'a [u8] {
        let end = (self.pos + n).min(self.buf.len());
        let out = &self.buf[self.pos..end];
        self.pos = end;
        out
    }
    pub fn u32(&mut self) -> u32 {
        let b = self.take(4);
        if b.len() < 4 { 0 } else { u32::from_le_bytes(b.try_into().unwrap()) }
    }
    pub fn i32(&mut self) -> i32 {
        self.u32() as i32
    }
    pub fn f32(&mut self) -> f32 {
        f32::from_bits(self.u32())
    }
    pub fn f64(&mut self) -> f64 {
        let b = self.take(8);
        if b.len() < 8 { f64::NAN } else { f64::from_le_bytes(b.try_into().unwrap()) }
    }
    /// Fixed-length NUL-terminated Latin-1 string.
    pub fn string(&mut self, len: usize) -> String {
        let b = self.take(len);
        let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
        b[..end].iter().map(|&c| c as char).collect()
    }
}

/// Decode one message body (everything after the 4-byte size).
pub fn decode(body: &[u8]) -> Option<Recv> {
    if body.len() < 8 {
        return None;
    }
    let mut r = Reader::new(body);
    let _protocol = r.u32();
    let id = r.u32();
    Some(match id {
        1 => Recv::Exception { exception: r.u32(), send_id: r.u32(), index: r.u32() },
        2 => {
            let application_name = r.string(256);
            Recv::Open { application_name, version_major: r.u32() }
        }
        3 => Recv::Quit,
        4 => Recv::Event { group_id: r.u32(), event_id: r.u32(), data: r.u32() },
        // 8 = SIMOBJECT_DATA, 9 = SIMOBJECT_DATA_BYTYPE, 16 = CLIENT_DATA (same layout)
        8 | 9 | 16 => {
            let request_id = r.u32();
            let object_id = r.u32();
            let define_id = r.u32();
            let _flags = r.u32();
            let entry = r.u32();
            let out_of = r.u32();
            let _count = r.u32();
            Recv::SimObjectData { request_id, define_id, object_id, entry, out_of, data: body[r.pos..].to_vec() }
        }
        other => Recv::Other(other),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exception_and_event_decode() {
        let mut body = Vec::new();
        for v in [5u32, 1, 7, 3, 2] {
            body.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(decode(&body), Some(Recv::Exception { exception: 7, send_id: 3, index: 2 }));
    }

    #[test]
    fn sim_object_data_decode() {
        let mut body = Vec::new();
        for v in [5u32, 8, 42, 0, 1, 0, 1, 1, 2] {
            body.extend_from_slice(&v.to_le_bytes());
        }
        body.extend_from_slice(&52.5f64.to_le_bytes());
        let Some(Recv::SimObjectData { request_id, define_id, data, .. }) = decode(&body) else { panic!() };
        assert_eq!((request_id, define_id), (42, 1));
        assert_eq!(Reader::new(&data).f64(), 52.5);
    }
}
