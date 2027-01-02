//! Safe calls over shim.c: JPEG and VP8/VP9 in, JPEG, VP9 and Opus out.
use crate::picture::Picture;
use std::{ffi::CStr, os::raw::*, ptr};

#[repr(C)]
struct RawDecoder([u8; 0]);
#[repr(C)]
struct RawEncoder([u8; 0]);
#[repr(C)]
struct RawSoundEncoder([u8; 0]);
extern "C" {
    fn jpeg_size(p: *const u8, n: c_ulong, w: *mut c_int, h: *mut c_int) -> c_int;
    fn jpeg_read(p: *const u8, n: c_ulong, w: c_int, h: c_int, planes: *const *mut u8, room: *const usize, err: *mut c_char) -> c_int;
    fn jpeg_write(planes: *const *const u8, room: *const usize, w: c_int, h: c_int, quality: c_int, out: *mut *mut u8, n: *mut c_ulong, err: *mut c_char) -> c_int;
    fn jpeg_free(p: *mut u8);
    fn decoder_open(vp9: c_int) -> *mut RawDecoder;
    fn decoder_packet(d: *mut RawDecoder, p: *const u8, n: c_uint, w: *mut c_int, h: *mut c_int, full: *mut c_int, err: *mut c_char) -> c_int;
    fn decoder_copy(d: *mut RawDecoder, planes: *const *mut u8);
    fn decoder_close(d: *mut RawDecoder);
    fn encoder_open(w: c_int, h: c_int, fps: c_int, crf: c_int, cpu: c_int, realtime: c_int, threads: c_int, err: *mut c_char) -> *mut RawEncoder;
    fn encoder_picture(e: *mut RawEncoder, planes: *const *const u8, w: c_int, h: c_int, at: c_longlong, key: c_int, err: *mut c_char) -> c_int;
    fn encoder_packet(e: *mut RawEncoder, p: *mut *const u8, n: *mut usize, at: *mut c_longlong, key: *mut c_int) -> c_int;
    fn encoder_close(e: *mut RawEncoder);
    fn sound_encoder_open(bitrate: c_int, lead: *mut c_int, err: *mut c_char) -> *mut RawSoundEncoder;
    fn sound_encoder_packet(e: *mut RawSoundEncoder, samples: *const f32, n: c_int, out: *mut u8, room: c_int, err: *mut c_char) -> c_int;
    fn sound_encoder_close(e: *mut RawSoundEncoder);
}

struct Why([c_char; 256]);
impl Why {
    fn new() -> Self {
        Why([0; 256])
    }
    fn text(&self) -> String {
        unsafe { CStr::from_ptr(self.0.as_ptr()) }.to_string_lossy().into_owned()
    }
}

fn planes(p: &mut Picture) -> [*mut u8; 3] {
    let [y, u, v] = &mut p.planes;
    [y.as_mut_ptr(), u.as_mut_ptr(), v.as_mut_ptr()]
}

/// The size a JPEG has.
pub fn jpeg_dimensions(jpeg: &[u8]) -> Result<(usize, usize), String> {
    let (mut w, mut h) = (0, 0);
    match unsafe { jpeg_size(jpeg.as_ptr(), jpeg.len() as c_ulong, &mut w, &mut h) } {
        0 => Ok((w as usize, h as usize)),
        2 => Err("only JPEG pictures with 4:2:0 colour are supported".into()),
        _ => Err("not a JPEG".into()),
    }
}

/// Read a JPEG into `into`. When `fit` is an eighth, a quarter, ... of the picture in both
/// directions the decoder scales it there itself, which is sharper and cheaper than doing it after.
pub fn read_jpeg(jpeg: &[u8], fit: (usize, usize), into: &mut Picture) -> Result<(), String> {
    let (w, h) = jpeg_dimensions(jpeg)?;
    let eighths = (1..8).any(|n| (w * n).div_ceil(8) == fit.0 && (h * n).div_ceil(8) == fit.1);
    let (w, h) = if eighths { fit } else { (w, h) };
    into.resize(w.next_multiple_of(2), h.next_multiple_of(2));
    let (mut why, room) = (Why::new(), into.planes.each_ref().map(Vec::len));
    let p = planes(into);
    if unsafe { jpeg_read(jpeg.as_ptr(), jpeg.len() as c_ulong, w as c_int, h as c_int, p.as_ptr(), room.as_ptr(), why.0.as_mut_ptr()) } != 0 {
        return Err(why.text());
    }
    into.reframe(w, h);
    into.limit_range();
    Ok(())
}

pub fn write_jpeg(mut picture: Picture, quality: i32) -> Result<Vec<u8>, String> {
    picture.full_range();
    let (w, h) = (picture.w, picture.h);
    picture.reframe(w.next_multiple_of(2), h.next_multiple_of(2));
    let room = picture.planes.each_ref().map(Vec::len);
    let (mut out, mut n, mut why) = (ptr::null_mut(), 0, Why::new());
    let p = picture.planes.each_ref().map(|p| p.as_ptr());
    if unsafe { jpeg_write(p.as_ptr(), room.as_ptr(), w as c_int, h as c_int, quality, &mut out, &mut n, why.0.as_mut_ptr()) } != 0 {
        return Err(why.text());
    }
    let bytes = unsafe { std::slice::from_raw_parts(out, n as usize) }.to_vec();
    unsafe { jpeg_free(out) };
    Ok(bytes)
}

pub struct Decoder(*mut RawDecoder);
// The library does not care which thread calls it, only that one does at a time.
unsafe impl Send for Decoder {}
impl Decoder {
    pub fn new(vp9: bool) -> Result<Self, String> {
        let d = unsafe { decoder_open(vp9 as c_int) };
        if d.is_null() {
            Err("the video decoder did not start".into())
        } else {
            Ok(Decoder(d))
        }
    }
    /// Decode one packet; `into` gets its picture when `want` is set and there is one.
    pub fn packet(&mut self, data: &[u8], want: bool, into: &mut Picture) -> Result<(), String> {
        let (mut w, mut h, mut full, mut why) = (0, 0, 0, Why::new());
        match unsafe { decoder_packet(self.0, data.as_ptr(), data.len() as c_uint, &mut w, &mut h, &mut full, why.0.as_mut_ptr()) } {
            0 if want => {
                into.resize(w as usize, h as usize);
                unsafe { decoder_copy(self.0, planes(into).as_ptr()) };
                if full != 0 {
                    into.limit_range();
                }
                Ok(())
            }
            0 | 2 => Ok(()),
            _ => Err(why.text()),
        }
    }
}
impl Drop for Decoder {
    fn drop(&mut self) {
        unsafe { decoder_close(self.0) }
    }
}

/// How hard the encoder works. The defaults are the film engine's own up to 1080p.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Effort {
    pub crf: i32,
    pub cpu_used: i32,
    pub realtime: bool,
    pub threads: i32,
}
impl Default for Effort {
    fn default() -> Self {
        Effort { crf: 33, cpu_used: 5, realtime: true, threads: 1 }
    }
}

pub struct Packet<'a> {
    pub at: u64,
    pub key: bool,
    pub data: &'a [u8],
}

pub struct Encoder(*mut RawEncoder);
impl Encoder {
    pub fn new(w: usize, h: usize, fps: u64, e: &Effort) -> Result<Self, String> {
        let mut why = Why::new();
        let raw = unsafe { encoder_open(w as c_int, h as c_int, fps as c_int, e.crf, e.cpu_used, e.realtime as c_int, e.threads.clamp(1, 64), why.0.as_mut_ptr()) };
        if raw.is_null() {
            Err(format!("the video encoder did not start: {}", why.text()))
        } else {
            Ok(Encoder(raw))
        }
    }
    /// Show `picture` from tick `at` until the next one.
    pub fn picture(&mut self, picture: &Picture, at: u64, key: bool, sink: impl FnMut(Packet) -> Result<(), String>) -> Result<(), String> {
        let (w, h) = (picture.w as c_int, picture.h as c_int);
        let p = picture.planes.each_ref().map(|p| p.as_ptr());
        self.encode(p.as_ptr(), w, h, at, key, sink).map(|_| ())
    }
    /// Hand over what the encoder still holds.
    pub fn finish(&mut self, mut sink: impl FnMut(Packet) -> Result<(), String>) -> Result<(), String> {
        while self.encode(ptr::null(), 0, 0, 0, false, &mut sink)? > 0 {}
        Ok(())
    }
    #[allow(clippy::too_many_arguments)]
    fn encode(&mut self, p: *const *const u8, w: c_int, h: c_int, at: u64, key: bool, mut sink: impl FnMut(Packet) -> Result<(), String>) -> Result<usize, String> {
        let mut why = Why::new();
        if unsafe { encoder_picture(self.0, p, w, h, at as c_longlong, key as c_int, why.0.as_mut_ptr()) } != 0 {
            return Err(why.text());
        }
        let (mut data, mut n, mut at, mut key, mut count) = (ptr::null(), 0usize, 0, 0, 0);
        while unsafe { encoder_packet(self.0, &mut data, &mut n, &mut at, &mut key) } != 0 {
            sink(Packet { at: at as u64, key: key != 0, data: unsafe { std::slice::from_raw_parts(data, n) } })?;
            count += 1;
        }
        Ok(count)
    }
}
impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe { encoder_close(self.0) }
    }
}

/// Opus, stereo at 48 kHz.
pub struct SoundEncoder {
    raw: *mut RawSoundEncoder,
    lead: usize,
}
impl SoundEncoder {
    pub fn new(bitrate: i32) -> Result<Self, String> {
        let (mut lead, mut why) = (0, Why::new());
        let raw = unsafe { sound_encoder_open(bitrate, &mut lead, why.0.as_mut_ptr()) };
        if raw.is_null() {
            Err(format!("the sound encoder did not start: {}", why.text()))
        } else {
            Ok(SoundEncoder { raw, lead: lead as usize })
        }
    }
    /// Samples the encoder puts before the first one it is given.
    pub fn lead(&self) -> usize {
        self.lead
    }
    pub fn packet(&mut self, samples: &[[f32; 2]]) -> Result<Vec<u8>, String> {
        // The room libopus recommends.
        let (mut out, mut why) = (vec![0; 4000], Why::new());
        let n = unsafe { sound_encoder_packet(self.raw, samples.as_ptr().cast(), samples.len() as c_int, out.as_mut_ptr(), out.len() as c_int, why.0.as_mut_ptr()) };
        if n < 0 {
            return Err(why.text());
        }
        out.truncate(n as usize);
        out.shrink_to_fit();
        Ok(out)
    }
}
impl Drop for SoundEncoder {
    fn drop(&mut self) {
        unsafe { sound_encoder_close(self.raw) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_jpeg_of_any_size_comes_back() {
        for (w, h) in [(64, 48), (64, 49), (63, 48), (37, 21), (1920, 981)] {
            let mut was = Picture::filled(w, h, [200, 60, 40]);
            // A light last row and column: what lies next to the edge must not be lost or moved.
            was.planes[0].chunks_mut(w).for_each(|row| row[w - 1] = 220);
            was.planes[0][(h - 1) * w..].fill(220);
            let mut back = Picture::default();
            read_jpeg(&write_jpeg(was.clone(), 95).unwrap(), (w, h), &mut back).unwrap();
            assert_eq!((back.w, back.h), (w, h));
            for k in 0..3 {
                assert_eq!(back.planes[k].len(), was.planes[k].len());
                let off = was.planes[k].iter().zip(&back.planes[k]).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
                assert!(off < 12, "{w}x{h} plane {k}: {off}");
            }
        }
    }

    #[test]
    fn a_half_written_jpeg_is_refused() {
        let mut p = Picture::filled(640, 480, [200, 60, 40]);
        p.planes[0].iter_mut().enumerate().for_each(|(i, v)| *v = (i * 7919 % 200) as u8 + 20);
        let jpeg = write_jpeg(p, 90).unwrap();
        for fit in [(640, 480), (320, 240)] {
            read_jpeg(&jpeg, fit, &mut Picture::default()).unwrap();
            let why = read_jpeg(&jpeg[..jpeg.len() / 2], fit, &mut Picture::default()).unwrap_err();
            assert!(why.contains("end"), "{why}");
        }
    }

    #[test]
    fn a_jpeg_with_other_colour_planes_is_refused() {
        let mut jpeg = write_jpeg(Picture::filled(64, 49, [9, 9, 9]), 90).unwrap();
        // Behind the frame header's marker, length, depth, size and count comes Y's id and its sampling.
        let y = jpeg.windows(2).position(|m| m == [0xFF, 0xC0]).unwrap() + 11;
        assert_eq!(jpeg[y], 0x22);
        for sampling in [0x11, 0x21, 0x12] {
            jpeg[y] = sampling; // 4:4:4, 4:2:2, 4:4:0
            assert!(read_jpeg(&jpeg, (64, 49), &mut Picture::default()).unwrap_err().contains("4:2:0"));
        }
    }

    #[test]
    fn planes_too_small_for_the_library_are_refused() {
        let jpeg = write_jpeg(Picture::filled(64, 49, [9, 9, 9]), 90).unwrap();
        let (mut small, mut why) = (Picture::filled(64, 49, [0, 0, 0]), Why::new());
        let (room, p) = (small.planes.each_ref().map(Vec::len), planes(&mut small));
        let failed = unsafe { jpeg_read(jpeg.as_ptr(), jpeg.len() as c_ulong, 64, 49, p.as_ptr(), room.as_ptr(), why.0.as_mut_ptr()) };
        assert!(failed != 0 && why.text().contains("too small"));
    }

    #[test]
    fn a_film_says_bt601_and_video_with_another_matrix_is_refused() {
        let (mut encoder, mut key) = (Encoder::new(64, 48, 30, &Effort::default()).unwrap(), Vec::<u8>::new());
        let mut keep = |p: Packet| {
            key.extend(p.data);
            Ok(())
        };
        encoder.picture(&Picture::filled(64, 48, [200, 60, 40]), 0, true, &mut keep).unwrap();
        encoder.finish(&mut keep).unwrap();
        let read = |data: &[u8]| Decoder::new(true).unwrap().packet(data, true, &mut Picture::default());
        // Behind a byte of flags and three of sync code: the matrix in three bits, then the range in one.
        assert_eq!(key[4] >> 4, 0b0010);
        read(&key).unwrap();
        key[4] = key[4] & 0x1F | 0b010 << 5; // BT.709
        assert!(read(&key).unwrap_err().contains("BT.601"));
    }

    #[test]
    fn a_picture_after_a_still_part_is_not_a_key_picture() {
        for realtime in [true, false] {
            let effort = Effort { realtime, cpu_used: if realtime { 5 } else { 2 }, ..Effort::default() };
            let (mut encoder, mut keys) = (Encoder::new(320, 180, 30, &effort).unwrap(), vec![]);
            let mut note = |p: Packet| {
                if p.key {
                    keys.push(p.at);
                }
                Ok(())
            };
            // Five pictures in a row, then one that stays for two seconds, six times.
            for n in 0..36u64 {
                let mut p = Picture::filled(320, 180, [20, 40, 30]);
                p.planes[0].chunks_mut(320).skip(n as usize * 4).take(20).for_each(|row| row[40..200].fill(200));
                encoder.picture(&p, n / 6 * 65 + n % 6, n == 0, &mut note).unwrap();
            }
            encoder.finish(&mut note).unwrap();
            assert_eq!(keys, [0], "realtime {realtime}");
        }
    }
}
