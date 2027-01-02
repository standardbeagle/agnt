//! WebM, only as far as a film needs it: a VP9 track and an Opus track out, front to back; one VP8 or VP9 track in.
use crate::sound::{Track, PACKET, RATE};
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

const EBML: u32 = 0x1A45DFA3;
const SEGMENT: u32 = 0x18538067;
const SEEK_HEAD: u32 = 0x114D9B74;
const CUES: u32 = 0x1C53BB6B;
const INFO: u32 = 0x1549A966;
const TIME_SCALE: u32 = 0x2AD7B1;
const DURATION: u32 = 0x4489;
const TRACKS: u32 = 0x1654AE6B;
const TRACK: u32 = 0xAE;
const TRACK_NUMBER: u32 = 0xD7;
const TRACK_TYPE: u32 = 0x83;
const CODEC: u32 = 0x86;
const VIDEO: u32 = 0xE0;
const COLOUR: u32 = 0x55B0;
const MATRIX: u32 = 0x55B1;
const CLUSTER: u32 = 0x1F43B675;
const CLUSTER_TIME: u32 = 0xE7;
const SIMPLE_BLOCK: u32 = 0xA3;
const BLOCK_GROUP: u32 = 0xA0;
const BLOCK: u32 = 0xA1;
const REFERENCE: u32 = 0xFB;
const DISCARD_PADDING: u32 = 0x75A2;

// --- out ---

fn id(out: &mut Vec<u8>, id: u32) {
    let b = id.to_be_bytes();
    out.extend(&b[b.iter().position(|x| *x != 0).unwrap_or(3)..]);
}
fn element(out: &mut Vec<u8>, i: u32, body: &[u8]) {
    id(out, i);
    out.extend((0x0100_0000_0000_0000u64 | body.len() as u64).to_be_bytes());
    out.extend(body);
}
fn uint(out: &mut Vec<u8>, i: u32, v: u64) {
    element(out, i, &v.to_be_bytes());
}
fn sound_ns(samples: usize) -> u64 {
    samples as u64 * 1_000_000_000 / RATE as u64
}

/// What the numbers of a picture mean (codes of ITU-T H.273): the sRGB colours of a screen, as
/// BT.601 in video range (picture.rs). All four are named, although VP9 itself has only the first
/// two (shim.c): in an MP4 made from the film, Chromium takes HD for BT.709 unless it knows all.
fn colour() -> Vec<u8> {
    let mut c = vec![];
    for (i, v) in [(MATRIX, 5), (0x55B9, 1), (0x55BA, 13), (0x55BB, 1)] {
        uint(&mut c, i, v); // matrix BT.601, range 16..235, transfer sRGB, primaries BT.709
    }
    c
}

/// The sound's track entry: stereo Opus, and what a player drops from its front.
fn sound_track(lead: usize) -> Vec<u8> {
    let mut head = b"OpusHead\x01\x02".to_vec();
    head.extend((lead as u16).to_le_bytes());
    head.extend((RATE as u32).to_le_bytes());
    head.extend([0; 3]); // no gain, plain stereo
    let (mut audio, mut track) = (vec![], vec![]);
    element(&mut audio, 0xB5, &(RATE as f64).to_be_bytes());
    uint(&mut audio, 0x9F, 2);
    uint(&mut track, TRACK_NUMBER, 2);
    uint(&mut track, 0x73C5, 2);
    uint(&mut track, TRACK_TYPE, 2);
    uint(&mut track, 0x9C, 0);
    element(&mut track, CODEC, b"A_OPUS");
    element(&mut track, 0x63A2, &head);
    uint(&mut track, 0x56AA, sound_ns(lead));
    // Opus needs 80 ms to settle after a jump.
    uint(&mut track, 0x56BB, 80_000_000);
    element(&mut track, 0xE1, &audio);
    track
}

/// Where the parts of a file are: a player that has read only its head finds the seek table by it.
fn seek_head(parts: [(u32, u64); 3]) -> Vec<u8> {
    let (mut all, mut out) = (vec![], vec![]);
    for (part, at) in parts {
        let (mut name, mut seek) = (vec![], vec![]);
        id(&mut name, part);
        element(&mut seek, 0x53AB, &name);
        uint(&mut seek, 0x53AC, at);
        element(&mut all, 0x4DBB, &seek);
    }
    element(&mut out, SEEK_HEAD, &all);
    out
}

/// The duration, the seek table and its place are filled in at the end.
pub struct Writer<W: Write + Seek> {
    out: W,
    fps: u64,
    segment: u64,
    duration_at: u64,
    cues_at: u64,
    cluster: Vec<u8>,
    cluster_ms: u64,
    cues: Vec<(u64, u64)>,
    sound: Option<Track>,
    /// Packets of the sound that are written.
    sounded: usize,
}

impl<W: Write + Seek> Writer<W> {
    pub fn new(mut out: W, w: usize, h: usize, fps: u64, sound: Option<Track>) -> io::Result<Self> {
        let (mut head, mut b) = (vec![], vec![]);
        for (i, v) in [(0x4286, 1), (0x42F7, 1), (0x42F2, 4), (0x42F3, 8)] {
            uint(&mut b, i, v);
        }
        element(&mut b, 0x4282, b"webm");
        uint(&mut b, 0x4287, 4);
        uint(&mut b, 0x4285, 2);
        element(&mut head, EBML, &b);
        id(&mut head, SEGMENT);
        head.extend([0x01, 255, 255, 255, 255, 255, 255, 255]);
        let segment = head.len() as u64;
        let mut info = vec![];
        uint(&mut info, TIME_SCALE, 1_000_000);
        element(&mut info, 0x4D80, b"filmcut");
        element(&mut info, 0x5741, b"filmcut");
        element(&mut info, DURATION, &0f64.to_be_bytes());
        let mut info_part = vec![];
        element(&mut info_part, INFO, &info);
        let size = seek_head([(INFO, 0), (TRACKS, 0), (CUES, 0)]).len() as u64;
        head.extend(seek_head([(INFO, size), (TRACKS, size + info_part.len() as u64), (CUES, 0)]));
        let cues_at = head.len() as u64 - 8;
        head.extend(info_part);
        let duration_at = head.len() as u64 - 8;
        let (mut video, mut track, mut tracks) = (vec![], vec![], vec![]);
        uint(&mut video, 0xB0, w as u64);
        uint(&mut video, 0xBA, h as u64);
        element(&mut video, COLOUR, &colour());
        uint(&mut track, TRACK_NUMBER, 1);
        uint(&mut track, 0x73C5, 1);
        uint(&mut track, TRACK_TYPE, 1);
        uint(&mut track, 0x23E383, 1_000_000_000 / fps);
        element(&mut track, CODEC, b"V_VP9");
        element(&mut track, VIDEO, &video);
        element(&mut tracks, TRACK, &track);
        if let Some(s) = &sound {
            element(&mut tracks, TRACK, &sound_track(s.lead));
        }
        element(&mut head, TRACKS, &tracks);
        out.write_all(&head)?;
        Ok(Writer { out, fps, segment, duration_at, cues_at, cluster: vec![], cluster_ms: 0, cues: vec![], sound, sounded: 0 })
    }

    fn ms(&self, tick: u64) -> u64 {
        (tick * 1000 + self.fps / 2) / self.fps
    }

    fn flush(&mut self) -> io::Result<()> {
        if self.cluster.is_empty() {
            return Ok(());
        }
        let mut b = vec![];
        element(&mut b, CLUSTER, &self.cluster);
        self.cluster.clear();
        self.out.write_all(&b)
    }

    /// What a block says of its packet: the track, the time in the cluster, the flags.
    fn block(&self, track: u8, ms: u64, flags: u8, data: &[u8]) -> Vec<u8> {
        let mut b = vec![0x80 | track];
        b.extend(((ms - self.cluster_ms) as i16).to_be_bytes());
        b.push(flags);
        b.extend(data);
        b
    }

    /// Write the sound that starts before `ms`.
    fn sound_until(&mut self, ms: u64) {
        let Some(sound) = self.sound.take() else { return };
        while let Some(data) = sound.packets.get(self.sounded) {
            let at = (self.sounded * PACKET * 1000 / RATE) as u64;
            if at >= ms {
                break;
            }
            self.sounded += 1;
            if self.sounded < sound.packets.len() {
                let b = self.block(2, at, 0x80, data);
                element(&mut self.cluster, SIMPLE_BLOCK, &b);
            } else {
                let mut group = vec![];
                element(&mut group, BLOCK, &self.block(2, at, 0, data));
                uint(&mut group, DISCARD_PADDING, sound_ns(sound.tail));
                element(&mut self.cluster, BLOCK_GROUP, &group);
            }
        }
        self.sound = Some(sound);
    }

    /// Pictures come in time order, the first at 0. A cluster starts at each key picture and after five seconds.
    pub fn packet(&mut self, tick: u64, key: bool, data: &[u8]) -> io::Result<()> {
        let ms = self.ms(tick);
        self.sound_until(ms);
        if key || self.cluster.is_empty() || ms - self.cluster_ms > 5000 {
            self.flush()?;
            if key {
                self.cues.push((ms, self.out.stream_position()? - self.segment));
            }
            self.cluster_ms = ms;
            uint(&mut self.cluster, CLUSTER_TIME, ms);
        }
        let b = self.block(1, ms, if key { 0x80 } else { 0 }, data);
        element(&mut self.cluster, SIMPLE_BLOCK, &b);
        Ok(())
    }

    /// → the size of the file.
    pub fn finish(mut self, ticks: u64) -> io::Result<u64> {
        self.sound_until(u64::MAX);
        self.flush()?;
        let mut cues = vec![];
        for (t, pos) in &self.cues {
            let (mut at, mut point) = (vec![], vec![]);
            uint(&mut at, 0xF7, 1);
            uint(&mut at, 0xF1, *pos);
            uint(&mut point, 0xB3, *t);
            element(&mut point, 0xB7, &at);
            element(&mut cues, 0xBB, &point);
        }
        let mut b = vec![];
        element(&mut b, CUES, &cues);
        let cues_start = self.out.stream_position()? - self.segment;
        self.out.write_all(&b)?;
        let end = self.out.stream_position()?;
        self.out.seek(SeekFrom::Start(self.duration_at))?;
        self.out.write_all(&(ticks as f64 * 1000. / self.fps as f64).to_be_bytes())?;
        self.out.seek(SeekFrom::Start(self.cues_at))?;
        self.out.write_all(&cues_start.to_be_bytes())?;
        self.out.seek(SeekFrom::Start(self.segment - 8))?;
        self.out.write_all(&(0x0100_0000_0000_0000u64 | (end - self.segment)).to_be_bytes())?;
        self.out.flush()?;
        Ok(end)
    }
}

// --- in ---

/// The colour matrix of a file that names none.
const UNSPECIFIED: u64 = 2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Block {
    pub us: u64,
    pub key: bool,
    /// False for a packet that only prepares later ones.
    pub shown: bool,
    at: u64,
    len: usize,
}

/// Where the packets of a file's video track are. Their data stays on disk until it is asked for.
pub struct Reader {
    file: BufReader<File>,
    pub vp9: bool,
    pub blocks: Vec<Block>,
    pub end_us: u64,
    pub cut_short: Option<CutShort>,
}

/// The file ends before it should: its recorder was stopped, or it was not copied whole.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CutShort {
    /// What is missing of the length the file says it has. None: it does not say.
    pub lost_us: Option<u64>,
}

struct Scan {
    file: BufReader<File>,
    at: u64,
}
impl Scan {
    fn bytes<const N: usize>(&mut self) -> io::Result<[u8; N]> {
        let mut b = [0; N];
        self.file.read_exact(&mut b)?;
        self.at += N as u64;
        Ok(b)
    }
    /// An id keeps its length bits, a size loses them. A size of all ones is unknown.
    fn number(&mut self, keep: bool) -> io::Result<(u64, bool)> {
        let [first] = self.bytes()?;
        let more = first.leading_zeros();
        if more > 7 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("not WebM at byte {}", self.at)));
        }
        let mut v = if keep { first as u64 } else { first as u64 & ((1u64 << (7 - more)) - 1) };
        for _ in 0..more {
            let [b] = self.bytes()?;
            v = v << 8 | b as u64;
        }
        Ok((v, !keep && v == (1u64 << (7 * (more + 1))) - 1))
    }
    fn body(&mut self, len: u64) -> io::Result<Vec<u8>> {
        let mut b = vec![0; len.min(1 << 20) as usize];
        self.file.read_exact(&mut b)?;
        self.at += b.len() as u64;
        Ok(b)
    }
    fn skip(&mut self, to: u64) -> io::Result<()> {
        self.file.seek_relative(to as i64 - self.at as i64)?;
        self.at = to;
        Ok(())
    }
}

impl Reader {
    pub fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        let mut s = Scan { file: BufReader::new(file), at: 0 };
        let (mut scale, mut length) = (1_000_000u64, 0f64);
        let (mut track, mut cluster) = (0u64, 0i64);
        let (mut number, mut kind, mut codec) = (0u64, 0u64, String::new());
        // Codes of ITU-T H.273, for the track entry that is being read and for the video track.
        let (mut matrix, mut video_matrix) = (UNSPECIFIED, UNSPECIFIED);
        let mut found: Option<(u64, String)> = None;
        let mut blocks: Vec<Block> = vec![];
        // How far the elements that say their size reach.
        let mut reach = 0;
        let as_uint = |b: &[u8]| b.iter().fold(0u64, |v, b| v << 8 | *b as u64);
        let mut scan = || -> io::Result<()> {
            // One flat walk: the elements that hold others are stepped into, the rest is stepped over.
            while s.at < size {
                let (id, _) = s.number(true)?;
                let (len, unknown) = s.number(false)?;
                let start = s.at;
                if !unknown {
                    reach = reach.max(start + len);
                }
                match id as u32 {
                    SEGMENT | INFO | TRACKS | VIDEO | COLOUR | CLUSTER | BLOCK_GROUP => continue,
                    _ if unknown => return Err(io::Error::new(io::ErrorKind::InvalidData, "an element without a size")),
                    TRACK => {
                        (number, kind, codec, matrix) = (0, 0, String::new(), UNSPECIFIED);
                        continue;
                    }
                    TIME_SCALE => scale = as_uint(&s.body(len)?),
                    DURATION => {
                        let b = s.body(len)?;
                        length = if b.len() == 4 { f32::from_be_bytes([b[0], b[1], b[2], b[3]]) as f64 } else { f64::from_bits(as_uint(&b)) };
                    }
                    TRACK_NUMBER => number = as_uint(&s.body(len)?),
                    TRACK_TYPE => kind = as_uint(&s.body(len)?),
                    CODEC => codec = String::from_utf8_lossy(&s.body(len)?).trim_end_matches('\0').into(),
                    MATRIX => matrix = as_uint(&s.body(len)?),
                    CLUSTER_TIME => cluster = as_uint(&s.body(len)?) as i64,
                    REFERENCE => {
                        if let Some(b) = blocks.last_mut() {
                            b.key = false;
                        }
                    }
                    i @ (SIMPLE_BLOCK | BLOCK) => {
                        let (of, _) = s.number(false)?;
                        let [t0, t1, flags] = s.bytes()?;
                        if of == track {
                            if flags & 0x06 != 0 {
                                return Err(io::Error::new(io::ErrorKind::InvalidData, "laced packets are not supported"));
                            }
                            let t = (cluster + i16::from_be_bytes([t0, t1]) as i64).max(0) as u64;
                            blocks.push(Block {
                                us: (t as u128 * scale as u128 / 1000) as u64,
                                key: i == BLOCK || flags & 0x80 != 0,
                                shown: flags & 0x08 == 0,
                                at: s.at,
                                len: (start + len).saturating_sub(s.at) as usize,
                            });
                        }
                    }
                    _ => {}
                }
                // Number, type, codec and colours of a track come in any order.
                if found.is_none() && kind == 1 && number > 0 && !codec.is_empty() {
                    found = Some((number, codec.clone()));
                    track = number;
                }
                if track > 0 && number == track {
                    video_matrix = matrix;
                }
                s.skip(start + len)?;
            }
            Ok(())
        };
        // A recorder that was stopped leaves its last element short; what came before it counts.
        let broke_off = match scan() {
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => true,
            r => r.map(|_| false).map_err(|e| e.to_string())?,
        };
        blocks.retain(|b| b.at + b.len as u64 <= size);
        let vp9 = match found.as_ref().map(|f| f.1.as_str()) {
            Some("V_VP8") => false,
            Some("V_VP9") => true,
            Some(c) => return Err(format!("{c} video; only VP8 and VP9 are read")),
            None => return Err("no video track".into()),
        };
        // The codec may name a matrix too; the decoder checks that one (shim.c).
        if ![UNSPECIFIED, 5, 6].contains(&video_matrix) {
            return Err(format!("its container names colour matrix {video_matrix}; only BT.601 (5 or 6) is read"));
        }
        let shown: Vec<u64> = blocks.iter().filter(|b| b.shown).map(|b| b.us).collect();
        if !shown.is_sorted() {
            return Err("its pictures are not in time order".into());
        }
        let last = *shown.last().ok_or("no pictures")?;
        let step = if shown.len() > 1 { (last - shown[0]) / (shown.len() as u64 - 1) } else { 40_000 };
        let said = Some((length * scale as f64 / 1000.) as u64).filter(|said| *said > last);
        let cut_short = broke_off || reach > size;
        // The last picture of a whole file stays as long as the file says. In one that was cut
        // short it is only the last that was saved, and others came after it.
        let end_us = match said {
            Some(said) if cut_short => said.min(last + step),
            Some(said) => said,
            None => last + step,
        };
        let cut_short = cut_short.then(|| CutShort { lost_us: said.map(|said| said - end_us) });
        Ok(Reader { file: s.file, vp9, blocks, end_us, cut_short })
    }

    pub fn data(&mut self, b: Block) -> io::Result<Vec<u8>> {
        let mut data = vec![0; b.len];
        self.file.seek(SeekFrom::Start(b.at))?;
        self.file.read_exact(&mut data)?;
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("filmcut-{}-{name}", std::process::id()));
        std::fs::write(&p, bytes).unwrap();
        p
    }
    fn written() -> Vec<u8> {
        let mut out = io::Cursor::new(vec![]);
        let mut w = Writer::new(&mut out, 320, 200, 30, None).unwrap();
        for (tick, key, data) in [(0, true, b"first".as_slice()), (1, false, b"second"), (180, false, b"late"), (200, true, b"key")] {
            w.packet(tick, key, data).unwrap();
        }
        w.finish(210).unwrap();
        out.into_inner()
    }

    #[test]
    fn reads_what_it_writes() {
        let p = file("back.webm", &written());
        let mut r = Reader::open(&p).unwrap();
        std::fs::remove_file(&p).unwrap();
        let blocks = r.blocks.clone();
        assert!(r.vp9);
        assert_eq!(blocks.iter().map(|b| (b.us, b.key)).collect::<Vec<_>>(), [(0, true), (33_000, false), (6_000_000, false), (6_667_000, true)]);
        assert_eq!(r.data(blocks[2]).unwrap(), b"late");
        assert_eq!((r.end_us, r.cut_short), (7_000_000, None));
    }

    #[test]
    fn a_file_cut_short_keeps_its_whole_packets() {
        let all = written();
        let key = all.windows(3).rposition(|w| w == b"key").unwrap();
        let cluster = all.windows(4).rposition(|w| w == CLUSTER.to_be_bytes()).unwrap();
        // Inside a packet, inside an element's size, and between two elements.
        for end in [key + 1, cluster + 6, cluster] {
            let p = file("short.webm", &all[..end]);
            let r = Reader::open(&p).unwrap();
            std::fs::remove_file(&p).unwrap();
            assert_eq!(r.blocks.len(), 3);
            // Three pictures in six seconds: the last one gets a step of three, which the file's seven seconds cut to one.
            assert_eq!((r.end_us, r.cut_short), (7_000_000, Some(CutShort { lost_us: Some(0) })), "cut at {end}");
        }
    }

    #[test]
    fn a_file_cut_short_ends_a_step_after_its_last_picture() {
        let mut out = io::Cursor::new(vec![]);
        let mut w = Writer::new(&mut out, 320, 200, 30, None).unwrap();
        for tick in (0..300).step_by(3) {
            w.packet(tick, tick % 30 == 0, b"picture").unwrap();
        }
        w.finish(300).unwrap();
        let mut all = out.into_inner();
        // The cluster of the picture at 4 s is the fifth.
        let clusters: Vec<usize> = all.windows(4).enumerate().filter(|(_, w)| *w == CLUSTER.to_be_bytes()).map(|(i, _)| i).collect();
        all.truncate(clusters[4]);
        let open = |bytes: &[u8]| {
            let p = file("step.webm", bytes);
            let r = Reader::open(&p).unwrap();
            std::fs::remove_file(&p).unwrap();
            (r.end_us, r.cut_short)
        };
        assert_eq!(open(&all), (4_000_000, Some(CutShort { lost_us: Some(6_000_000) })));
        // Neither a length nor a size, as a recorder writes them while it runs: nothing says that more should follow.
        let duration = all.windows(2).position(|w| w == (DURATION as u16).to_be_bytes()).unwrap() + 10;
        all[duration..duration + 8].fill(0);
        let whole = open(&all);
        let segment = all.windows(4).position(|w| w == SEGMENT.to_be_bytes()).unwrap() + 4;
        all[segment + 1..segment + 8].fill(255);
        assert_eq!((whole, open(&all)), ((4_000_000, Some(CutShort { lost_us: None })), (4_000_000, None)));
    }

    #[test]
    fn other_files_are_refused() {
        let p = file("other.webm", b"\x00\x00\x00\x20ftypisom");
        assert!(Reader::open(&p).is_err());
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn a_container_with_another_matrix_is_refused() {
        let named = [[0x55, 0xB1].as_slice(), &0x0100_0000_0000_0008u64.to_be_bytes()].concat();
        let all = written();
        let at = all.windows(named.len()).position(|w| w == named).unwrap() + named.len() + 7;
        let open = |bytes: &[u8]| {
            let p = file("matrix.webm", bytes);
            let r = Reader::open(&p).map(|r| r.blocks.len());
            std::fs::remove_file(&p).unwrap();
            r
        };
        let with = |matrix: u8| {
            let mut all = all.clone();
            all[at] = matrix;
            open(&all)
        };
        for ok in [2, 5, 6] {
            assert_eq!(with(ok), Ok(4), "matrix {ok}");
        }
        for other in [0, 1, 9] {
            assert!(with(other).unwrap_err().contains(&format!("matrix {other};")), "matrix {other}");
        }
        // A file that says nothing of its colours: another name for the element hides it.
        let mut silent = all.clone();
        silent[at - 7 - named.len() + 1] = 0xBF;
        silent[at] = 1;
        assert_eq!(open(&silent), Ok(4));
    }

    #[test]
    fn the_head_says_where_each_part_is() {
        let all = written();
        let segment = all.windows(4).position(|w| w == SEGMENT.to_be_bytes()).unwrap() + 12;
        for part in [INFO, TRACKS, CUES] {
            // SeekID: 4 bytes of id behind an 8-byte size; SeekPosition: id, 8-byte size, 8 bytes.
            let named = all.windows(4).position(|w| w == part.to_be_bytes()).unwrap();
            let at = u64::from_be_bytes(all[named + 14..named + 22].try_into().unwrap()) as usize;
            assert_eq!(all[segment + at..segment + at + 4], part.to_be_bytes());
        }
    }

    #[test]
    fn pictures_out_of_order_are_refused() {
        let mut out = io::Cursor::new(vec![]);
        let mut w = Writer::new(&mut out, 320, 200, 30, None).unwrap();
        for tick in [0, 90, 30] {
            w.packet(tick, true, b"key").unwrap();
        }
        w.finish(100).unwrap();
        let p = file("order.webm", &out.into_inner());
        assert!(Reader::open(&p).err().unwrap().contains("time order"));
        std::fs::remove_file(&p).unwrap();
    }

    /// Each block of a film in the order of the file: track, milliseconds, whether it stands in a group.
    fn order(all: &[u8]) -> Vec<(u8, u64, bool)> {
        let (mut at, mut cluster, mut out) = (0, 0, vec![]);
        while at < all.len() {
            let id_len = all[at].leading_zeros() as usize + 1;
            let id = all[at..at + id_len].iter().fold(0u32, |v, b| v << 8 | *b as u32);
            at += id_len;
            // The writer's sizes are all eight bytes long.
            let size = (u64::from_be_bytes(all[at..at + 8].try_into().unwrap()) & 0x00FF_FFFF_FFFF_FFFF) as usize;
            at += 8;
            match id {
                SEGMENT | CLUSTER | BLOCK_GROUP => continue,
                CLUSTER_TIME => cluster = u64::from_be_bytes(all[at..at + 8].try_into().unwrap()),
                SIMPLE_BLOCK | BLOCK => out.push((all[at] & 0x7F, cluster + u16::from_be_bytes([all[at + 1], all[at + 2]]) as u64, id == BLOCK)),
                _ => {}
            }
            at += size;
        }
        out
    }

    #[test]
    fn sound_lies_between_the_pictures_it_belongs_to() {
        let mut out = io::Cursor::new(vec![]);
        // 12 s of sound and pictures, the last one key and a second long.
        let sound = Track { packets: vec![b"sound".to_vec(); 601], lead: 312, tail: 648 };
        let mut w = Writer::new(&mut out, 320, 200, 30, Some(sound)).unwrap();
        for tick in (0..360).step_by(15) {
            w.packet(tick, tick == 0 || tick == 330, b"picture").unwrap();
        }
        w.finish(360).unwrap();
        let all = out.into_inner();
        let blocks = order(&all);
        assert!(blocks.is_sorted_by_key(|b| b.1), "out of time order");
        let sounds: Vec<_> = blocks.iter().filter(|b| b.0 == 2).collect();
        assert_eq!((sounds.len(), sounds[1].1, sounds[600].1), (601, 20, 12_000));
        // Only the last packet says how much of it is not to be played: 13.5 ms.
        assert_eq!(sounds.iter().position(|b| b.2), Some(600));
        let padding = all.windows(2).rposition(|w| w == (DISCARD_PADDING as u16).to_be_bytes()).unwrap() + 10;
        assert_eq!(u64::from_be_bytes(all[padding..padding + 8].try_into().unwrap()), 13_500_000);
        // The reader of takes goes by the pictures.
        let p = file("sound.webm", &all);
        let r = Reader::open(&p).unwrap();
        std::fs::remove_file(&p).unwrap();
        assert_eq!((r.blocks.len(), r.end_us), (24, 12_000_000));
    }
}
