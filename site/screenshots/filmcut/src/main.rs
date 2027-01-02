//! filmcut: recorded takes and sounds in, the film out, in one pass and with a few pictures in memory.
mod codec;
mod film;
mod mp4;
mod picture;
mod sound;
mod take;
mod webm;

use film::{Film, Piece, Placed, Shot};
use picture::{difference, Overlay, Picture, Rect};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, SyncSender};
use std::{collections::BTreeMap, fs, io::BufWriter, process::exit, sync::Arc, thread, time::Instant};
use take::Take;

const HELP: &str = "filmcut measure <film.json>            how long each segment is and where it starts
filmcut last <film.json> <out.jpg>     the film's last picture, without overlays
filmcut cut <film.json> <out.webm>     the whole film
filmcut lengths <sound>...             how long MP3 and WAV files are
Each prints JSON. The manifest is described in README.md.";

/// Seconds between key pictures, and so the longest way a player has to go back.
const KEY_SECONDS: u64 = 5;

#[derive(Serialize)]
struct Report {
    seconds: f64,
    segments: Vec<Placed>,
    #[serde(rename = "cutShort", skip_serializing_if = "Vec::is_empty")]
    cut_short: Vec<Salvaged>,
    #[serde(flatten)]
    cut: Option<Cut>,
}
/// A take whose file is cut short, in seconds.
#[derive(Debug, PartialEq, Serialize)]
struct Salvaged {
    take: String,
    ends: f64,
    /// None when the file does not say how long it was.
    lost: Option<f64>,
}
#[derive(Serialize)]
struct Cut {
    /// Spans [from, to] in which the takes' picture stands still.
    still: Vec<[f64; 2]>,
    /// Pictures encoded; the others were held.
    encoded: usize,
    bytes: u64,
    spent: Spent,
    /// The most memory the program had at one time, in bytes. None where the system does not say.
    #[serde(rename = "peakMemory", skip_serializing_if = "Option::is_none")]
    peak_memory: Option<u64>,
}
/// Where the time went, in seconds.
#[derive(Default, Serialize)]
struct Spent {
    /// From the start to the finished film.
    clock: f64,
    sound: f64,
    /// Reading and decoding takes.
    reading: f64,
    scaling: f64,
    overlays: f64,
    /// Finding where the picture stands still.
    still: f64,
    encoding: f64,
    /// Handing pictures to ffmpeg for the MP4, and waiting for it.
    mp4: f64,
    writing: f64,
}

/// Do `work` and add the seconds it takes to `spent`.
fn timed<T>(spent: &mut f64, work: impl FnOnce() -> T) -> T {
    let began = Instant::now();
    let done = work();
    *spent += began.elapsed().as_secs_f64();
    done
}

fn peak_memory() -> Option<u64> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    let kb = status.lines().find_map(|l| l.strip_prefix("VmHWM:"))?.trim().strip_suffix(" kB")?;
    kb.parse::<u64>().ok().map(|kb| kb * 1024)
}

/// A film's sound is in memory as a whole, 23 MB a minute; one longer than this is a mistake in the manifest.
const LONGEST_SECONDS: f64 = 3600.;

/// The file a film is written to until it is done. It goes when this does, unless it became the film.
struct Part(PathBuf);
impl Part {
    fn of(out: &Path) -> Self {
        let mut name = out.as_os_str().to_owned();
        name.push(format!(".{}.part", std::process::id()));
        Part(name.into())
    }
}
impl Drop for Part {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Pictures that are drawn and wait for an encoder, at most.
const AHEAD: usize = 2;

/// Move finished files to their places: all of them, or none.
fn place(files: &[(Part, PathBuf)]) -> Result<(), String> {
    for (i, (part, out)) in files.iter().enumerate() {
        if let Err(e) = fs::rename(&part.0, out) {
            files[..i].iter().for_each(|(_, placed)| drop(fs::remove_file(placed)));
            return Err(format!("{}: {e}", out.display()));
        }
    }
    Ok(())
}

/// A picture of the film, ready to be encoded.
#[derive(Clone)]
struct Drawn {
    picture: Arc<Picture>,
    at: u64,
    /// How many ticks it stays.
    hold: u64,
    key: bool,
}

/// What is known once all pictures are drawn.
struct Seen {
    /// Spans in which the takes' picture stands still, in ticks.
    still: Vec<[u64; 2]>,
    /// The poster, as a JPEG.
    poster: Option<Vec<u8>>,
}

/// An encoded picture, until it is written.
struct Encoded {
    at: u64,
    key: bool,
    data: Vec<u8>,
}

/// An opened film: its takes, and the picture that is being put together.
struct Cutter {
    began: Instant,
    spent: Spent,
    film: Film,
    dir: PathBuf,
    takes: Vec<Take>,
    pieces: Vec<Piece>,
    /// The takes' picture with the band.
    plain: Arc<Picture>,
    /// What of `plain` is drawn: segment, picture, push.
    drawn: Option<(usize, usize, u64)>,
    overlays: BTreeMap<usize, Overlay>,
}

impl Cutter {
    fn open(manifest: &Path) -> Result<Self, String> {
        let began = Instant::now();
        let film = Film::read(manifest)?;
        let dir = manifest.parent().unwrap_or(Path::new(".")).to_path_buf();
        let takes = film.segments.iter().map(|s| Take::open(&dir.join(&s.take))).collect::<Result<Vec<_>, _>>()?;
        let pieces = film.pieces(&takes)?;
        Ok(Cutter { began, spent: Spent::default(), film, dir, takes, pieces, plain: Arc::default(), drawn: None, overlays: BTreeMap::new() })
    }

    fn ticks(&self) -> u64 {
        self.pieces.last().map_or(0, |p| p.at + p.ticks)
    }

    fn report(&self, cut: Option<Cut>) -> Report {
        Report { seconds: self.film.seconds(self.ticks()), segments: self.film.placed(&self.pieces), cut_short: self.cut_short(), cut }
    }

    /// The takes that are cut short, each once, however many segments show it.
    fn cut_short(&self) -> Vec<Salvaged> {
        let takes: BTreeMap<&str, &Take> = self.takes.iter().map(|t| (t.name.as_str(), t)).collect();
        let seconds = |us: u64| us as f64 / 1e6;
        takes.into_iter().filter_map(|(name, t)| t.cut_short.map(|c| Salvaged { take: name.into(), ends: seconds(t.end), lost: c.lost_us.map(seconds) })).collect()
    }

    /// What can be known to be wrong before the work starts.
    fn check(&self) -> Result<(), String> {
        let seconds = self.film.seconds(self.ticks());
        if seconds > LONGEST_SECONDS {
            return Err(format!("the film is {seconds:.0} s long; {LONGEST_SECONDS} s is the most"));
        }
        if let Some(p) = self.film.poster.as_ref().filter(|p| self.film.tick(p.at) >= self.ticks()) {
            return Err(format!("poster {}: there is no picture at {} s, the film is {seconds:.3} s long", p.file, p.at));
        }
        self.takes.iter().try_for_each(Take::check_pictures)?;
        self.film.overlays.iter().try_for_each(|o| open_png(&self.dir.join(&o.picture)).map(|_| ()))
    }

    /// Draw the take's picture of a shot into `plain` → whether anything was drawn.
    fn draw(&mut self, shot: &Shot) -> Result<bool, String> {
        let what = (shot.segment, shot.picture, shot.pushed);
        if self.drawn == Some(what) {
            return Ok(false);
        }
        // A segment that is over needs no memory.
        if let Some((before, ..)) = self.drawn.filter(|d| d.0 != shot.segment) {
            self.takes[before].close();
        }
        let (w, h) = (self.film.width, self.film.height);
        let band = if self.film.segments[shot.segment].full { 0 } else { self.film.band };
        let room = (w, h - band);
        let own = timed(&mut self.spent.reading, || self.takes[shot.segment].read(shot.picture, room))?;
        let scaling = Instant::now();
        let size = take::fit((own.w, own.h), room);
        let left = ((room.0 - size.0) / 2) & !1;
        // Under a caption band the picture stays at the top.
        let top = if band > 0 { 0 } else { ((room.1 - size.1) / 2) & !1 };
        // The picture before may still wait for the encoder, so each is a new one.
        let mut plain = Picture::filled(w, h, self.film.colour()?);
        plain.place(own, Rect { x: 0., y: 0., w: own.w as f64, h: own.h as f64 }, (left, top, size.0, size.1));
        if let Some(push) = self.film.segments[shot.segment].push {
            let zoom = 1. + (push - 1.) * shot.pushed as f64 / self.pieces[shot.segment].ticks as f64;
            let (fw, fh) = (w as f64 / zoom, h as f64 / zoom);
            let from = Rect { x: (w as f64 - fw) / 2., y: (h as f64 - fh) / 2., w: fw, h: fh };
            let whole = std::mem::take(&mut plain);
            plain.resize(w, h);
            plain.place(&whole, from, (0, 0, w, h));
        }
        self.plain = Arc::new(plain);
        self.spent.scaling += scaling.elapsed().as_secs_f64();
        self.drawn = Some(what);
        Ok(true)
    }

    /// The takes' picture with the shot's overlays on it; only those on screen stay in memory.
    fn lay_overlays(&mut self, shot: &Shot) -> Result<Arc<Picture>, String> {
        self.overlays.retain(|i, _| shot.overlays.contains(i));
        if shot.overlays.is_empty() {
            return Ok(self.plain.clone());
        }
        let mut picture = Picture::clone(&self.plain);
        for i in &shot.overlays {
            if !self.overlays.contains_key(i) {
                let laid = &self.film.overlays[*i];
                let (rgba, w, h) = read_png(&self.dir.join(&laid.picture))?;
                self.overlays.insert(*i, Overlay::new(&rgba, w, h, (laid.x, laid.y), laid.opacity));
            }
            self.overlays[i].lay_on(&mut picture);
        }
        Ok(Arc::new(picture))
    }

    fn last(&mut self) -> Result<Vec<u8>, String> {
        let shot = self.film.shots(&self.pieces, &self.takes).pop().ok_or("the film is empty")?;
        self.draw(&shot)?;
        codec::write_jpeg(Arc::unwrap_or_clone(std::mem::take(&mut self.plain)), 92)
    }

    /// Draw the film's pictures into every queue.
    fn draw_all(&mut self, queues: Vec<SyncSender<Drawn>>) -> Result<Seen, String> {
        let poster_at = self.film.poster.as_ref().map(|p| self.film.tick(p.at));
        let mut poster = None;
        let mut still = Still::new(self.film.still_seconds.map(|s| self.film.tick(s)));
        let mut last_key = 0;
        for shot in &self.film.shots(&self.pieces, &self.takes) {
            if self.draw(shot)? {
                timed(&mut self.spent.still, || still.picture(&self.plain, shot.at));
            }
            let laying = Instant::now();
            let picture = self.lay_overlays(shot)?;
            self.spent.overlays += laying.elapsed().as_secs_f64();
            let key = self.pieces[shot.segment].at == shot.at || shot.at - last_key >= KEY_SECONDS * self.film.fps;
            if key {
                last_key = shot.at;
            }
            if poster_at.is_some_and(|t| (shot.at..shot.at + shot.hold).contains(&t)) {
                poster = Some(codec::write_jpeg(Picture::clone(&picture), 92)?);
            }
            let drawn = Drawn { picture, at: shot.at, hold: shot.hold, key };
            if queues.iter().any(|q| q.send(drawn.clone()).is_err()) {
                break; // An encoder has stopped, and says why.
            }
        }
        Ok(Seen { still: still.finish(self.ticks()), poster })
    }

    /// Sound, pictures and encoding run side by side, each on a thread; this one writes the file.
    /// Whoever fails lets go of its queues, and so stops the ones before it.
    fn cut(&mut self, out: &Path) -> Result<Cut, String> {
        self.check()?;
        let part = Part::of(out);
        let io = |e: std::io::Error| format!("{}: {e}", part.0.display());
        let (w, h, fps, ticks) = (self.film.width, self.film.height, self.film.fps, self.ticks());
        let (film, dir) = (self.film.clone(), self.dir.clone());
        let seconds = film.seconds(ticks);
        let file = BufWriter::new(fs::File::create(&part.0).map_err(io)?);
        let (queue, drawn) = sync_channel(AHEAD);
        let mut queues = vec![queue];
        // ffmpeg reads the pictures from a pipe and the sound from a file, so it starts once the sound is mixed.
        let mp4 = film.mp4.as_ref().map(|file| {
            let (queue, drawn) = sync_channel(AHEAD);
            queues.push(queue);
            let out = dir.join(file);
            (Part::of(&out), film.sound.as_ref().map(|_| Part::of(&out.with_extension("sound"))), drawn, out)
        });
        let samples = mp4.as_ref().and_then(|(_, sound, ..)| sound.as_ref()).map(|p| p.0.clone());
        let (ready, mixed) = channel();
        // Packets are small, and wait here until the sound is done: the file begins with it.
        let (sink, packets) = channel();
        let cutter = &mut *self;
        let film = &film;
        let (still, poster, mp4, encoded, bytes, spent) = thread::scope(|threads| {
            let folder = &dir;
            let sound = threads.spawn(move || {
                let mut spent = 0.;
                let track = |s: &sound::Sound| {
                    let all = s.mix(folder, seconds)?;
                    samples.map_or(Ok(()), |file| sound::write(&all, &file))?;
                    let _ = ready.send(()); // Without an MP4 nobody waits for it.
                    sound::encode(&all)
                };
                let track = timed(&mut spent, || film.sound.as_ref().map(track).transpose())?;
                Ok((track, spent))
            });
            let pictures = threads.spawn(move || cutter.draw_all(queues));
            let encoder = threads.spawn(move || encode(codec::Encoder::new(w, h, fps, &film.effort)?, drawn, sink));
            let mp4 = mp4.map(|(part, sound, drawn, out)| {
                threads.spawn(move || {
                    // Without its sound there is no film; the thread that mixes it says why.
                    let whole = sound.is_none() || mixed.recv().is_ok();
                    let spent = if whole { mp4::encode(film, drawn, sound.as_ref().map(|p| p.0.as_path()), &part.0)? } else { 0. };
                    Ok(((part, out), spent))
                })
            });
            let (track, sound) = joined(sound)?;
            let mut writing = 0.;
            let mut webm = webm::Writer::new(file, w, h, fps, track).map_err(io)?;
            for Encoded { at, key, data } in packets {
                timed(&mut writing, || webm.packet(at, key, &data)).map_err(io)?;
            }
            let Seen { still, poster } = joined(pictures)?;
            let (encoded, encoding) = joined(encoder)?;
            let (mp4, feeding) = mp4.map(joined).transpose()?.unzip();
            let bytes = timed(&mut writing, || webm.finish(ticks)).map_err(io)?;
            let spent = Spent { sound, encoding, mp4: feeding.unwrap_or(0.), writing, ..Spent::default() };
            Ok::<_, String>((still, poster, mp4, encoded, bytes, spent))
        })?;
        let mut files = vec![(part, out.to_path_buf())];
        files.extend(mp4);
        if let Some((poster, jpeg)) = film.poster.as_ref().zip(poster) {
            let out = dir.join(&poster.file);
            let part = Part::of(&out);
            fs::write(&part.0, jpeg).map_err(|e| format!("{}: {e}", out.display()))?;
            files.push((part, out));
        }
        place(&files)?;
        let still = still.into_iter().map(|s| s.map(|t| self.film.seconds(t))).collect();
        let clock = self.began.elapsed().as_secs_f64();
        let Spent { reading, scaling, overlays, still: stills, .. } = self.spent;
        let spent = Spent { clock, reading, scaling, overlays, still: stills, ..spent };
        Ok(Cut { still, encoded, bytes, spent, peak_memory: peak_memory() })
    }
}

/// Encode all that is drawn → how many pictures, and the seconds it took.
fn encode(mut encoder: codec::Encoder, drawn: Receiver<Drawn>, sink: Sender<Encoded>) -> Result<(usize, f64), String> {
    let (mut encoded, mut spent) = (0, 0.);
    let mut hand_over = |p: codec::Packet| sink.send(Encoded { at: p.at, key: p.key, data: p.data.to_vec() }).map_err(|_| "nobody writes the film".to_string());
    for d in drawn {
        timed(&mut spent, || encoder.picture(&d.picture, d.at, d.key, &mut hand_over))?;
        encoded += 1;
    }
    timed(&mut spent, || encoder.finish(&mut hand_over))?;
    Ok((encoded, spent))
}

/// What a thread came to; if it panicked, so does this one.
fn joined<T>(thread: thread::ScopedJoinHandle<Result<T, String>>) -> Result<T, String> {
    thread.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))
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

/// A PNG with its head read, which says that it has transparency.
fn open_png(path: &Path) -> Result<png::Reader<std::io::BufReader<fs::File>>, String> {
    let at = |e: String| format!("{}: {e}", path.display());
    let mut decoder = png::Decoder::new(std::io::BufReader::new(fs::File::open(path).map_err(|e| at(e.to_string()))?));
    decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let reader = decoder.read_info().map_err(|e| at(e.to_string()))?;
    match reader.output_color_type().0 {
        png::ColorType::Rgba | png::ColorType::GrayscaleAlpha => Ok(reader),
        other => Err(at(format!("a PNG with transparency is needed, this one is {other:?}"))),
    }
}

fn read_png(path: &Path) -> Result<(Vec<u8>, usize, usize), String> {
    let mut reader = open_png(path)?;
    let mut data = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut data).map_err(|e| format!("{}: {e}", path.display()))?;
    data.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::GrayscaleAlpha => data.as_chunks::<2>().0.iter().flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        _ => data,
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

/// The length of each sound file in seconds, in the order they are given.
#[derive(Serialize)]
struct Lengths {
    seconds: Vec<f64>,
}
fn lengths(files: &[String]) -> Result<String, String> {
    let seconds = files.iter().map(|f| sound::length(Path::new(f))).collect::<Result<_, _>>()?;
    serde_json::to_string(&Lengths { seconds }).map_err(|e| e.to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some((_, files)) = args.split_first().filter(|(what, files)| *what == "lengths" && !files.is_empty()) {
        match lengths(files) {
            Ok(report) => println!("{report}"),
            Err(e) => {
                eprintln!("filmcut: {e}");
                exit(1)
            }
        }
        return;
    }
    match run(&args).and_then(|r| serde_json::to_string(&r).map(|json| (json, r.cut_short)).map_err(|e| e.to_string())) {
        Ok((report, cut_short)) => {
            for s in cut_short {
                let lost = s.lost.map_or("it does not say how much is lost".into(), |lost| format!("{lost:.3} s are lost"));
                eprintln!("filmcut: {}: the file is cut short and ends at {:.3} s; {lost}", s.take, s.ends);
            }
            println!("{report}")
        }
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
        film.close();
        let again = film.read(film.index_at(600_000), (128, 112)).unwrap();
        assert!(*again == one, "a take that gave its memory back can be read again");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_report_says_where_the_time_went_and_the_memory() {
        let (dir, report) = cut("spent");
        let report = serde_json::to_value(&report).unwrap();
        let spent = report["spent"].as_object().unwrap();
        let clock = spent["clock"].as_f64().unwrap();
        for phase in ["reading", "scaling", "overlays", "still", "encoding", "writing"] {
            let s = spent[phase].as_f64().unwrap();
            assert!(s > 0. && s < clock, "{phase}: {s} of {clock}");
        }
        assert!(spent["sound"].as_f64().unwrap() < 0.01, "the film is silent");
        if cfg!(target_os = "linux") {
            // More than one picture, less than a machine.
            assert!((1 << 20..1 << 32).contains(&report["peakMemory"].as_u64().unwrap()));
        }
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
    fn a_take_as_large_as_an_odd_room_is_shown_line_for_line() {
        let (dir, _) = cut("odd");
        // Every other line is bright: scaled by one line, they would run into each other.
        let mut lines = Picture::filled(128, 97, [6, 37, 28]);
        lines.planes[0].chunks_mut(128).step_by(2).for_each(|r| r.fill(235));
        fs::write(dir.join("lines.jpg"), codec::write_jpeg(lines, 100).unwrap()).unwrap();
        fs::write(dir.join("lines.ffconcat"), "file 'lines.jpg'\nduration 1\n").unwrap();
        let film = r##"{"width":128,"height":112,"fps":10,"band":15,"ground":"#06251c","segments":[{"id":"s","take":"lines.ffconcat"}]}"##;
        fs::write(dir.join("odd.json"), film).unwrap();
        let mut c = Cutter::open(&dir.join("odd.json")).unwrap();
        let shot = c.film.shots(&c.pieces, &c.takes).pop().unwrap();
        c.draw(&shot).unwrap();
        for y in 0..97 {
            assert_eq!(luma(&c.plain, 60, y) > 200, y % 2 == 0, "line {y}: {}", luma(&c.plain, 60, y));
        }
        assert!((97..112).all(|y| luma(&c.plain, 60, y) < 60), "the band begins under the last line");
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

    /// What ffmpeg, which makes the MP4, reads from it: pictures or sound, as they are in memory.
    fn decoded(file: &Path, as_what: &[&str]) -> Vec<u8> {
        let done = std::process::Command::new("ffmpeg").args(["-nostdin", "-v", "error", "-i"]).arg(file).args(as_what).arg("-").output().expect("these tests need ffmpeg");
        assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
        done.stdout
    }

    #[test]
    fn the_mp4_and_the_poster_show_the_film() {
        let (dir, _) = cut("mp4");
        sound::tests::tone(&dir.join("line.wav"), 48_000, 1, 1., 440., 0.2);
        let more = r#"{"mp4":"film.mp4","poster":{"file":"poster.jpg","at":0.6},
            "sound":{"voice":{"lines":[{"file":"line.wav","at":1.5}],"lufs":-16,"truePeakDb":-1.5},"bed":null,"effects":{"gainDb":0,"events":[]},"limiter":null},"#;
        let film = fs::read_to_string(dir.join("film.json")).unwrap().replacen('{', more, 1);
        fs::write(dir.join("film.json"), film).unwrap();
        let report = run(&["cut".into(), dir.join("film.json").display().to_string(), dir.join("out.webm").display().to_string()]).unwrap();
        assert!(report.cut.unwrap().spent.mp4 > 0.);

        let all = decoded(&dir.join("film.mp4"), &["-map", "0:v", "-f", "rawvideo", "-pix_fmt", "yuv420p"]);
        let pictures: Vec<&[u8]> = all.chunks(128 * 112 * 3 / 2).collect();
        assert_eq!(pictures.len(), 30, "a picture per tick");
        let mut webm = Take::open(&dir.join("out.webm")).unwrap();
        let off = |a: &[u8], b: &[u8]| a.iter().zip(b).map(|(a, b)| a.abs_diff(*b) as f64).sum::<f64>() / a.len() as f64;
        for (tick, mp4) in pictures.iter().enumerate() {
            let i = webm.index_at(tick as u64 * 100_000);
            let same = webm.read(i, (128, 112)).unwrap().planes.concat();
            assert!(off(mp4, &same) < 2., "tick {tick}: {} levels off the WebM", off(mp4, &same));
        }
        let heard = decoded(&dir.join("film.mp4"), &["-map", "0:a", "-f", "f32le", "-ac", "1", "-ar", "1000"]);
        let loud = |from: usize, to: usize| heard[from * 4..to * 4].as_chunks::<4>().0.iter().map(|s| f32::from_le_bytes(*s).abs()).fold(0., f32::max);
        assert!((2950..3060).contains(&(heard.len() / 4)), "{} ms of sound", heard.len() / 4);
        assert!(loud(0, 1400) < 0.01 && loud(1600, 2400) > 0.1 && loud(2600, 2950) < 0.01);

        // The story's first picture, with the overlay that lies on it from 0.5 to 1 s.
        let mut poster = Picture::default();
        codec::read_jpeg(&fs::read(dir.join("poster.jpg")).unwrap(), (128, 112), &mut poster).unwrap();
        assert!(luma(&poster, 20, 40) > 200 && luma(&poster, 60, 40) < 60 && luma(&poster, 108, 104) > 200);
        assert!(!fs::read_dir(&dir).unwrap().any(|f| f.unwrap().file_name().to_string_lossy().ends_with(".part")));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_poster_or_an_mp4_that_cannot_be_made_stops_the_film() {
        let (dir, _) = cut("extras");
        let film = fs::read_to_string(dir.join("film.json")).unwrap();
        let with = |more: &str| refused(&dir, &film.replacen('{', &format!("{{{more},"), 1));
        assert!(with(r#""poster":{"file":"p.jpg","at":3}"#).contains("p.jpg: there is no picture at 3 s"));
        assert!(with(r#""poster":{"file":"p.jpg","at":-1}"#).contains("before the film"));
        assert!(with(r#""poster":{"file":"gone/p.jpg","at":1}"#).contains("gone/p.jpg"));
        let why = with(r#""mp4":"gone/film.mp4""#);
        assert!(why.contains("for the MP4") && why.contains("No such file"), "{why}");
        // What is finished goes again when another file finds no place.
        fs::create_dir(dir.join("taken.mp4")).unwrap();
        assert!(with(r#""mp4":"taken.mp4""#).contains("taken.mp4"));
        let sound = r#""sound":{"voice":{"lines":[{"file":"gone.wav","at":0}],"lufs":-16,"truePeakDb":-1.5},"bed":null,"effects":{"gainDb":0,"events":[]},"limiter":null}"#;
        assert!(with(&format!(r#""mp4":"film.mp4",{sound}"#)).contains("gone.wav"), "the MP4 waits for no sound that does not come");
        assert!(!dir.join("film.mp4").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Cut `film` in a folder that `cut` made → the error, after a look that nothing is left behind.
    fn refused(dir: &Path, film: &str) -> String {
        fs::write(dir.join("bad.json"), film).unwrap();
        let why = run(&["cut".into(), dir.join("bad.json").display().to_string(), dir.join("bad.webm").display().to_string()]).err().unwrap();
        let left: Vec<_> = fs::read_dir(dir).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).filter(|f| f.ends_with(".part") || f == "bad.webm").collect();
        assert!(left.is_empty(), "{left:?}");
        why
    }

    #[test]
    fn a_take_cut_short_is_used_and_reported_and_its_lost_part_is_refused() {
        let (dir, _) = cut("short");
        // The story begins a cluster at 0.5 s: without it the cold open is left.
        let all = fs::read(dir.join("out.webm")).unwrap();
        let cluster = all.windows(4).rposition(|w| w == [0x1F, 0x43, 0xB6, 0x75]).unwrap();
        fs::write(dir.join("take.webm"), &all[..cluster]).unwrap();
        let film = |cuts: &str| {
            format!(
                r##"{{"width":128,"height":112,"fps":10,"ground":"#000000","segments":[{{"id":"s","take":"take.webm"{cuts}}},{{"id":"again","take":"take.webm","cuts":[[0,0.5]]}}]}}"##
            )
        };
        fs::write(dir.join("short.json"), film("")).unwrap();
        let args = ["cut".into(), dir.join("short.json").display().to_string(), dir.join("short.webm").display().to_string()];
        let report = run(&args).unwrap();
        let [s] = &report.cut_short[..] else { panic!("{:?}", report.cut_short) };
        assert!(s.take.ends_with("take.webm"), "{s:?}");
        assert_eq!((s.ends, s.lost, report.segments[0].seconds), (0.5, Some(2.5), 0.5));
        let why = refused(&dir, &film(r#","cuts":[[0,0.3],[0.4,2.9]]"#));
        assert!(why.contains("segment s") && why.contains("take.webm") && why.contains("lost"), "{why}");
        // A whole take is still cut at its end without a word.
        fs::copy(dir.join("out.webm"), dir.join("take.webm")).unwrap();
        fs::write(dir.join("short.json"), film(r#","cuts":[[0,9]]"#)).unwrap();
        let report = run(&args).unwrap();
        assert_eq!((report.segments[0].seconds, report.cut_short), (3., vec![]));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_is_missing_or_damaged_is_refused_and_leaves_nothing_behind() {
        let (dir, _) = cut("refused");
        let film = fs::read_to_string(dir.join("film.json")).unwrap();
        // The sound's file is missing too: pictures are looked at before it.
        let sound = r#"{"sound":{"voice":{"lines":[{"file":"gone.wav","at":0}],"lufs":-16,"truePeakDb":-1.5},"bed":null,"effects":{"gainDb":0,"events":[]},"limiter":null},"#;
        let early = film.replacen('{', sound, 1);
        assert!(refused(&dir, &early).contains("gone.wav"));
        assert!(refused(&dir, &early.replace("o.png", "gone.png")).contains("gone.png"));
        fs::copy(dir.join("a.jpg"), dir.join("jpeg.png")).unwrap();
        assert!(refused(&dir, &early.replace("o.png", "jpeg.png")).contains("jpeg.png"));
        let list = fs::read_to_string(dir.join("t.ffconcat")).unwrap();
        fs::write(dir.join("gap.ffconcat"), list.replace("b.jpg", "gone.jpg")).unwrap();
        assert!(refused(&dir, &early.replace("t.ffconcat", "gap.ffconcat")).contains("gone.jpg"));
        // Ten takes of 400 s are more than an hour.
        fs::write(dir.join("long.ffconcat"), "file 'a.jpg'\nduration 400\n").unwrap();
        let segments = [r#"{"id":"long","take":"long.ffconcat"}"#; 10].join(",");
        let why = refused(&dir, &early.replace(r#""segments":["#, &format!(r#""segments":[{segments},"#)));
        assert!(why.contains("3600 s is the most"), "{why}");
        // Half a picture is found when it is its turn, in the middle of the encode.
        let jpeg = fs::read(dir.join("b.jpg")).unwrap();
        fs::write(dir.join("half.jpg"), &jpeg[..jpeg.len() - 40]).unwrap();
        fs::write(dir.join("half.ffconcat"), list.replace("b.jpg", "half.jpg")).unwrap();
        assert!(refused(&dir, &film.replace("t.ffconcat", "half.ffconcat")).contains("half.jpg"));
        // The film cannot take the place of a folder.
        fs::create_dir(dir.join("folder")).unwrap();
        assert!(run(&["cut".into(), dir.join("film.json").display().to_string(), dir.join("folder").display().to_string()]).is_err());
        assert!(!fs::read_dir(&dir).unwrap().any(|f| f.unwrap().file_name().to_string_lossy().ends_with(".part")));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn films_of_one_name_do_not_share_their_part() {
        assert_ne!(Part::of(Path::new("a.webm")).0, Part::of(Path::new("a.mkv")).0);
    }

    #[test]
    fn errors_name_what_is_wrong() {
        let e = |a: &[&str]| run(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>()).err().unwrap();
        assert!(e(&["cut", "/nowhere/film.json", "x.webm"]).contains("/nowhere/film.json"));
        assert!(e(&["trim"]).contains("filmcut cut"));
    }
}
