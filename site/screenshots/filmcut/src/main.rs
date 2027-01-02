//! filmcut: recorded takes and sounds in, the film out, in one pass and with one picture in memory.
mod codec;
mod film;
mod picture;
mod sound;
mod take;
mod webm;

use film::{Film, Piece, Placed, Shot};
use picture::{difference, Overlay, Picture, Rect};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::{collections::BTreeMap, fs, io::BufWriter, process::exit};
use take::Take;

const HELP: &str = "filmcut measure <film.json>            how long each segment is and where it starts
filmcut last <film.json> <out.jpg>     the film's last picture, without overlays
filmcut cut <film.json> <out.webm>     the whole film
Each prints a report as JSON. The manifest is described in README.md.";

/// Seconds between key pictures, and so the longest way a player has to go back.
const KEY_SECONDS: u64 = 5;

#[derive(Serialize)]
struct Report {
    seconds: f64,
    segments: Vec<Placed>,
    #[serde(flatten)]
    cut: Option<Cut>,
}
#[derive(Serialize)]
struct Cut {
    /// Spans [from, to] in which the takes' picture stands still.
    still: Vec<[f64; 2]>,
    /// Pictures encoded; the others were held.
    encoded: usize,
    bytes: u64,
}

/// An opened film: its takes, and the picture that is being put together.
struct Cutter {
    film: Film,
    dir: PathBuf,
    takes: Vec<Take>,
    pieces: Vec<Piece>,
    /// The takes' picture with the band.
    plain: Picture,
    /// What of `plain` is drawn: segment, picture, push.
    drawn: Option<(usize, usize, u64)>,
    overlays: BTreeMap<usize, Overlay>,
}

impl Cutter {
    fn open(manifest: &Path) -> Result<Self, String> {
        let film = Film::read(manifest)?;
        let dir = manifest.parent().unwrap_or(Path::new(".")).to_path_buf();
        let takes = film.segments.iter().map(|s| Take::open(&dir.join(&s.take))).collect::<Result<Vec<_>, _>>()?;
        let pieces = film.pieces(&takes.iter().map(|t| t.end).collect::<Vec<_>>())?;
        Ok(Cutter { film, dir, takes, pieces, plain: Picture::default(), drawn: None, overlays: BTreeMap::new() })
    }

    fn ticks(&self) -> u64 {
        self.pieces.last().map_or(0, |p| p.at + p.ticks)
    }

    fn report(&self, cut: Option<Cut>) -> Report {
        Report { seconds: self.film.seconds(self.ticks()), segments: self.film.placed(&self.pieces), cut }
    }

    /// Draw the take's picture of a shot into `plain` → whether anything was drawn.
    fn draw(&mut self, shot: &Shot) -> Result<bool, String> {
        let what = (shot.segment, shot.picture, shot.pushed);
        if self.drawn == Some(what) {
            return Ok(false);
        }
        let (w, h) = (self.film.width, self.film.height);
        let band = if self.film.segments[shot.segment].full { 0 } else { self.film.band };
        let room = (w, h - band);
        let own = self.takes[shot.segment].read(shot.picture, room)?;
        let size = take::fit((own.w, own.h), room);
        let left = ((room.0 - size.0) / 2) & !1;
        // Under a caption band the picture stays at the top.
        let top = if band > 0 { 0 } else { ((room.1 - size.1) / 2) & !1 };
        if self.drawn.map(|d| d.0) != Some(shot.segment) || shot.pushed > 0 {
            self.plain = Picture::filled(w, h, self.film.colour()?);
        }
        self.plain.place(own, Rect { x: 0., y: 0., w: own.w as f64, h: own.h as f64 }, (left, top, size.0, size.1));
        if let Some(push) = self.film.segments[shot.segment].push {
            let zoom = 1. + (push - 1.) * shot.pushed as f64 / self.pieces[shot.segment].ticks as f64;
            let (fw, fh) = (w as f64 / zoom, h as f64 / zoom);
            let from = Rect { x: (w as f64 - fw) / 2., y: (h as f64 - fh) / 2., w: fw, h: fh };
            let whole = std::mem::take(&mut self.plain);
            self.plain.resize(w, h);
            self.plain.place(&whole, from, (0, 0, w, h));
        }
        self.drawn = Some(what);
        Ok(true)
    }

    /// Lay the shot's overlays on `picture`; only those on screen stay in memory.
    fn lay_overlays(&mut self, shot: &Shot, picture: &mut Picture) -> Result<(), String> {
        self.overlays.retain(|i, _| shot.overlays.contains(i));
        for i in &shot.overlays {
            if !self.overlays.contains_key(i) {
                let laid = &self.film.overlays[*i];
                let (rgba, w, h) = read_png(&self.dir.join(&laid.picture))?;
                self.overlays.insert(*i, Overlay::new(&rgba, w, h, (laid.x, laid.y), laid.opacity));
            }
            self.overlays[i].lay_on(picture);
        }
        Ok(())
    }

    fn last(&mut self) -> Result<Vec<u8>, String> {
        let shot = self.film.shots(&self.pieces, &self.takes).pop().ok_or("the film is empty")?;
        self.draw(&shot)?;
        codec::write_jpeg(std::mem::take(&mut self.plain), 92)
    }

    fn cut(&mut self, out: &Path) -> Result<Cut, String> {
        let seconds = self.film.seconds(self.ticks());
        let sound = self.film.sound.as_ref().map(|s| s.track(&self.dir, seconds)).transpose()?;
        let part = out.with_extension("part");
        let io = |e: std::io::Error| format!("{}: {e}", part.display());
        let (w, h, fps) = (self.film.width, self.film.height, self.film.fps);
        let file = BufWriter::new(fs::File::create(&part).map_err(io)?);
        let mut webm = webm::Writer::new(file, w, h, fps, sound).map_err(io)?;
        let mut encoder = codec::Encoder::new(w, h, fps, &self.film.effort)?;
        let mut still = Still::new(self.film.still_seconds.map(|s| self.film.tick(s)));
        let mut shown = Picture::default();
        let (mut last_key, mut encoded) = (0, 0);
        let shots = self.film.shots(&self.pieces, &self.takes);
        for shot in &shots {
            if self.draw(shot)? {
                still.picture(&self.plain, shot.at);
            }
            shown.clone_from(&self.plain);
            self.lay_overlays(shot, &mut shown)?;
            let key = self.pieces[shot.segment].at == shot.at || shot.at - last_key >= KEY_SECONDS * fps;
            if key {
                last_key = shot.at;
            }
            encoder.picture(&mut shown, shot.at, key, |p| webm.packet(p.at, p.key, p.data).map_err(io))?;
            encoded += 1;
        }
        encoder.finish(|p| webm.packet(p.at, p.key, p.data).map_err(io))?;
        let bytes = webm.finish(self.ticks()).map_err(io)?;
        fs::rename(&part, out).map_err(|e| format!("{}: {e}", out.display()))?;
        let still = still.finish(self.ticks()).into_iter().map(|s| s.map(|t| self.film.seconds(t))).collect();
        Ok(Cut { still, encoded, bytes })
    }
}

/// Finds where the picture stands still, as ffmpeg's freezedetect does: each picture is compared
/// with the one the span began with.
struct Still {
    least: Option<u64>,
    began: u64,
    first: Vec<u8>,
    spans: Vec<[u64; 2]>,
}
impl Still {
    const NOISE: f64 = 0.003;
    fn new(least: Option<u64>) -> Self {
        Still { least, began: 0, first: vec![], spans: vec![] }
    }
    fn picture(&mut self, picture: &Picture, at: u64) {
        if self.least.is_none() {
            return;
        }
        let small = picture.small(480);
        if self.first.is_empty() || difference(&self.first, &small) > Self::NOISE {
            self.close(at);
            (self.began, self.first) = (at, small);
        }
    }
    fn close(&mut self, at: u64) {
        if self.least.is_some_and(|n| at > self.began && at - self.began >= n) {
            self.spans.push([self.began, at]);
        }
    }
    fn finish(mut self, end: u64) -> Vec<[u64; 2]> {
        self.close(end);
        self.spans
    }
}

fn read_png(path: &Path) -> Result<(Vec<u8>, usize, usize), String> {
    let at = |e: String| format!("{}: {e}", path.display());
    let mut decoder = png::Decoder::new(std::io::BufReader::new(fs::File::open(path).map_err(|e| at(e.to_string()))?));
    decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().map_err(|e| at(e.to_string()))?;
    let mut data = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut data).map_err(|e| at(e.to_string()))?;
    data.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => data,
        png::ColorType::GrayscaleAlpha => data.as_chunks::<2>().0.iter().flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        other => return Err(at(format!("a PNG with transparency is needed, this one is {other:?}"))),
    };
    Ok((rgba, info.width as usize, info.height as usize))
}

fn run(args: &[String]) -> Result<Report, String> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["measure", film] => Ok(Cutter::open(Path::new(film))?.report(None)),
        ["last", film, out] => {
            let mut c = Cutter::open(Path::new(film))?;
            fs::write(out, c.last()?).map_err(|e| format!("{out}: {e}"))?;
            Ok(c.report(None))
        }
        ["cut", film, out] => {
            let mut c = Cutter::open(Path::new(film))?;
            let cut = c.cut(Path::new(out))?;
            Ok(c.report(Some(cut)))
        }
        _ => Err(HELP.into()),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args).and_then(|r| serde_json::to_string(&r).map_err(|e| e.to_string())) {
        Ok(report) => println!("{report}"),
        Err(e) => {
            eprintln!("filmcut: {e}");
            exit(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A picture whose left `bright` columns are white.
    fn bar(bright: usize) -> Picture {
        let mut p = Picture::filled(128, 96, [6, 37, 28]);
        p.planes[0].chunks_mut(128).for_each(|r| r[..bright].fill(235));
        p
    }
    fn jpeg(dir: &Path, name: &str, bright: usize) {
        fs::write(dir.join(name), codec::write_jpeg(bar(bright), 95).unwrap()).unwrap();
    }
    fn luma(p: &Picture, x: usize, y: usize) -> u8 {
        p.planes[0][y * p.w + x]
    }

    /// Two pictures of 1 s and 1.5 s; the film adds a band, a cold open pushing in, and an overlay.
    fn cut(name: &str) -> (PathBuf, Report) {
        let dir = std::env::temp_dir().join(format!("filmcut-{}-{name}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        jpeg(&dir, "a.jpg", 32);
        jpeg(&dir, "b.jpg", 96);
        fs::write(dir.join("t.ffconcat"), "ffconcat version 1.0\nfile 'a.jpg'\nduration 1\nfile 'b.jpg'\nduration 1.5\nfile 'b.jpg'\n").unwrap();
        let mut e = png::Encoder::new(fs::File::create(dir.join("o.png")).unwrap(), 16, 8);
        e.set_color(png::ColorType::Rgba);
        e.write_header().unwrap().write_image_data(&[255; 16 * 8 * 4]).unwrap();
        fs::write(
            dir.join("film.json"),
            r##"{"width":128,"height":112,"fps":10,"band":16,"ground":"#06251c","stillSeconds":0.6,"effort":{"crf":10},
            "segments":[{"id":"open","take":"t.ffconcat","cuts":[[1.2,1.7]],"push":1.5},{"id":"story","take":"t.ffconcat"}],
            "overlays":[{"picture":"o.png","x":100,"y":100,"during":[[0.5,1.0]]}]}"##,
        )
        .unwrap();
        let report = run(&["cut".into(), dir.join("film.json").display().to_string(), dir.join("out.webm").display().to_string()]).unwrap();
        (dir, report)
    }

    #[test]
    fn a_film_comes_out_as_the_manifest_says() {
        let (dir, report) = cut("whole");
        assert_eq!(report.seconds, 3.);
        assert_eq!(report.segments[1], Placed { id: "story".into(), start: 0.5, seconds: 2.5 });
        assert_eq!(report.cut.as_ref().unwrap().still, [[0.5, 1.5], [1.5, 3.]]);
        let mut film = Take::open(&dir.join("out.webm")).unwrap();
        assert_eq!(film.end, 3_000_000);
        let mut at = |s: f64| {
            let i = film.index_at((s * 1e6) as u64);
            film.read(i, (128, 112)).unwrap().clone()
        };
        // The push moves the edge at 96 outwards: 64 + 32 * 1.4 = 109.
        let (first, pushed) = (at(0.), at(0.4));
        assert!(luma(&first, 90, 40) > 200 && luma(&first, 103, 40) < 60);
        assert!(luma(&pushed, 103, 40) > 200 && luma(&pushed, 120, 40) < 60);
        // The story's two pictures, the band, and the overlay in it for its half second.
        let (one, later, two) = (at(0.6), at(1.2), at(2.9));
        assert!(luma(&one, 20, 40) > 200 && luma(&one, 60, 40) < 60 && luma(&two, 60, 40) > 200);
        assert!(luma(&two, 20, 104) < 60);
        assert!(luma(&one, 108, 104) > 200 && luma(&later, 108, 104) < 60);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_finished_film_can_be_a_take_again_and_gives_its_last_picture() {
        let (dir, _) = cut("again");
        fs::write(
            dir.join("card.json"),
            r##"{"width":128,"height":112,"fps":10,"band":16,"ground":"#000000","segments":[{"id":"s","take":"out.webm","cuts":[[0.5,1.3]],"full":true}]}"##,
        )
        .unwrap();
        let jpg = dir.join("last.jpg");
        run(&["last".into(), dir.join("card.json").display().to_string(), jpg.display().to_string()]).unwrap();
        let mut p = Picture::default();
        codec::read_jpeg(&fs::read(&jpg).unwrap(), (128, 112), &mut p).unwrap();
        assert!(luma(&p, 20, 40) > 200 && luma(&p, 60, 40) < 60);
        assert!(luma(&p, 4, 40) > 200, "a full picture is not fitted above the band");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_film_gets_its_sound() {
        let (dir, silent) = cut("sound");
        sound::tests::tone(&dir.join("line.wav"), 32_000, 1, 1., 440., 0.2);
        let film = fs::read_to_string(dir.join("film.json")).unwrap();
        let sound = r#""sound":{"voice":{"lines":[{"file":"line.wav","at":0.5}],"lufs":-16,"truePeakDb":-1.5},"bed":null,"effects":{"gainDb":0,"events":[]},"limiter":null},"#;
        fs::write(dir.join("film.json"), film.replacen('{', &format!("{{{sound}"), 1)).unwrap();
        let (film, out) = (dir.join("film.json").display().to_string(), dir.join("sound.webm"));
        let report = run(&["cut".into(), film, out.display().to_string()]).unwrap();
        assert_eq!(report.seconds, silent.seconds);
        // Three seconds at 128 kbit/s, and the same pictures.
        let more = report.cut.unwrap().bytes - silent.cut.unwrap().bytes;
        assert!((5_000..60_000).contains(&more), "{more}");
        assert_eq!(Take::open(&out).unwrap().end, 3_000_000);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn errors_name_what_is_wrong() {
        let e = |a: &[&str]| run(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>()).err().unwrap();
        assert!(e(&["cut", "/nowhere/film.json", "x.webm"]).contains("/nowhere/film.json"));
        assert!(e(&["trim"]).contains("filmcut cut"));
    }
}
