//! A recorded take: the captured pictures of a screencast, or a VP8/VP9 video.
use crate::codec::{jpeg_dimensions, read_jpeg, Decoder};
use crate::picture::Picture;
use crate::webm::{self, CutShort};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

enum Kind {
    /// One JPEG file for each picture.
    Pictures(Vec<PathBuf>),
    /// `shown` holds the packet of each picture. The decoder is there from the first picture read
    /// to `close`, with the first packet it has not had yet.
    Video { file: webm::Reader, decoder: Option<(Decoder, usize)>, shown: Vec<usize> },
}

/// A take that says it is longer than a day is broken.
const LONGEST_US: u64 = 24 * 3_600_000_000;

pub struct Take {
    pub name: String,
    kind: Kind,
    /// When each picture appears, in microseconds.
    pub starts: Vec<u64>,
    pub end: u64,
    pub cut_short: Option<CutShort>,
    /// The picture that is in memory.
    current: Option<(usize, (usize, usize))>,
    picture: Picture,
}

impl Take {
    pub fn open(path: &Path) -> Result<Self, String> {
        let name = path.display().to_string();
        let at = |e: String| format!("{name}: {e}");
        let (kind, starts, end, cut_short) = if path.extension().is_some_and(|e| e == "ffconcat") {
            let (list, end) = read_list(&fs::read_to_string(path).map_err(|e| at(e.to_string()))?).map_err(at)?;
            let dir = path.parent().unwrap_or(Path::new("."));
            let (files, starts) = list.into_iter().map(|(f, t)| (dir.join(f), t)).unzip();
            (Kind::Pictures(files), starts, end, None)
        } else {
            let file = webm::Reader::open(path).map_err(at)?;
            let shown: Vec<usize> = (0..file.blocks.len()).filter(|i| file.blocks[*i].shown).collect();
            let starts = shown.iter().map(|i| file.blocks[*i].us).collect();
            let (end, cut_short) = (file.end_us, file.cut_short);
            (Kind::Video { file, decoder: None, shown }, starts, end, cut_short)
        };
        if end > LONGEST_US {
            return Err(at(format!("{} hours long is not possible", end / 3_600_000_000)));
        }
        Ok(Take { name, kind, starts, end, cut_short, current: None, picture: Picture::default() })
    }

    /// Whether the pictures of a list are there and are JPEGs, by their heads.
    pub fn check_pictures(&self) -> Result<(), String> {
        let Kind::Pictures(files) = &self.kind else { return Ok(()) };
        files.iter().try_for_each(|f| check_jpeg(f).map_err(|e| format!("{}: {}: {e}", self.name, f.display())))
    }

    /// The picture on screen at `us`: the last one that has begun.
    pub fn index_at(&self, us: u64) -> usize {
        self.starts.partition_point(|s| *s <= us).saturating_sub(1)
    }

    /// A picture of the take, already at the size that `fit` gives it in `room` if the decoder can do that.
    pub fn read(&mut self, index: usize, room: (usize, usize)) -> Result<&Picture, String> {
        if self.current != Some((index, room)) {
            self.load(index, room).map_err(|e| format!("{}: picture {index}: {e}", self.name))?;
            self.current = Some((index, room));
        }
        Ok(&self.picture)
    }

    /// Give back the memory of the picture and the decoder. The take can still be read.
    pub fn close(&mut self) {
        (self.current, self.picture) = (None, Picture::default());
        if let Kind::Video { decoder, .. } = &mut self.kind {
            *decoder = None;
        }
    }

    fn load(&mut self, index: usize, room: (usize, usize)) -> Result<(), String> {
        match &mut self.kind {
            Kind::Pictures(files) => {
                let f = &files[index];
                let jpeg = fs::read(f).map_err(|e| e.to_string());
                jpeg.and_then(|jpeg| read_jpeg(&jpeg, fit(jpeg_dimensions(&jpeg)?, room), &mut self.picture)).map_err(|e| format!("{}: {e}", f.display()))
            }
            Kind::Video { file, decoder, shown } => {
                let want = shown[index];
                // Start at the key picture before it, unless decoding on from here is shorter.
                let key = (0..=want).rev().find(|i| file.blocks[*i].key).unwrap_or(0);
                let (decoder, next) = match decoder {
                    Some(d) => d,
                    None => decoder.insert((Decoder::new(file.vp9)?, key)),
                };
                if *next > want || *next < key {
                    *next = key;
                }
                while *next <= want {
                    let data = file.data(file.blocks[*next]).map_err(|e| e.to_string())?;
                    // A packet may repeat the picture before it, so every one is kept.
                    decoder.packet(&data, true, &mut self.picture)?;
                    *next += 1;
                }
                if self.picture.w == 0 {
                    return Err("the video starts without a picture".into());
                }
                Ok(())
            }
        }
    }
}

fn check_jpeg(path: &Path) -> Result<(), String> {
    let (mut file, mut head) = (fs::File::open(path).map_err(|e| e.to_string())?, vec![]);
    (&mut file).take(1 << 16).read_to_end(&mut head).map_err(|e| e.to_string())?;
    if jpeg_dimensions(&head).is_err() {
        // A colour profile or a preview can make the head longer than that.
        file.read_to_end(&mut head).map_err(|e| e.to_string())?;
        jpeg_dimensions(&head)?;
    }
    Ok(())
}

/// The size `own` is shown at in `room`: all of it when the proportions are the same, even when its
/// height is odd, and else the largest even size that fits.
pub fn fit(own: (usize, usize), room: (usize, usize)) -> (usize, usize) {
    if own.0 * room.1 == own.1 * room.0 {
        return room;
    }
    let k = (room.0 as f64 / own.0 as f64).min(room.1 as f64 / own.1 as f64);
    let side = |own: usize, room: usize| (((own as f64 * k / 2.).round() * 2.) as usize).clamp(2, room & !1);
    (side(own.0, room.0), side(own.1, room.1))
}

/// (file, start in microseconds) of each entry of an ffconcat list, and the end of the list.
fn read_list(script: &str) -> Result<(Vec<(String, u64)>, u64), String> {
    let (mut list, mut t, mut file) = (vec![], 0u64, None::<String>);
    for (n, l) in script.lines().enumerate() {
        if let Some(f) = l.strip_prefix("file ") {
            let f = f.trim();
            let f = f.strip_prefix('\'').and_then(|f| f.strip_suffix('\'')).unwrap_or(f);
            file = Some(f.replace("'\\''", "'"));
        } else if let Some(d) = l.strip_prefix("duration ") {
            let s = d.trim().parse::<f64>().ok().filter(|s| *s >= 0.).ok_or(format!("line {}: bad duration {d}", n + 1))?;
            list.push((file.take().ok_or(format!("line {}: duration without a file", n + 1))?, t));
            t += (s * 1e6).round() as u64;
        }
    }
    if list.is_empty() {
        Err("no pictures in the list".into())
    } else {
        Ok((list, t))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_engines_list() {
        let s = "ffconcat version 1.0\nfile 'a.jpg'\noption framerate 1000\nduration 0.500000\nfile 'it'\\''s.jpg'\nduration 1.000000\nfile 'it'\\''s.jpg'\n";
        assert_eq!(read_list(s).unwrap(), (vec![("a.jpg".into(), 0), ("it's.jpg".into(), 500_000)], 1_500_000));
        assert!(read_list("ffconcat version 1.0\n").is_err());
        assert!(read_list("duration 1\n").is_err());
    }

    #[test]
    fn a_take_fits_its_room_and_keeps_its_shape() {
        assert_eq!(fit((3840, 1960), (1920, 980)), (1920, 980));
        assert_eq!(fit((3840, 1960), (2560, 1307)), (2560, 1306));
        assert_eq!(fit((1000, 1000), (1920, 980)), (980, 980));
        assert_eq!(fit((1000, 1307), (2560, 1307)), (1000, 1306));
        assert_eq!(fit((1920, 981), (1920, 981)), (1920, 981));
        assert_eq!(fit((3840, 1962), (1920, 981)), (1920, 981));
    }
}
