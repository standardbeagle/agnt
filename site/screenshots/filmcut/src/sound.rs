//! The film's sound: voice lines brought to one loudness, music ducked under them, effects, and a
//! limiter over the sum. It is mixed as a whole, beside the pictures, and kept as Opus packets.
use crate::codec::SoundEncoder;
use ebur128::{EbuR128, Mode};
use rubato::{audioadapter_buffers::direct::InterleavedSlice, Fft, FixedSync, Resampler};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::f32::consts::FRAC_1_SQRT_2;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use symphonia::core::{codecs::audio::AudioDecoderOptions, errors::Error, formats::TrackType, io::MediaSourceStream};

/// Samples a second, of everything in here.
pub const RATE: usize = 48_000;
/// Samples in an Opus packet: 20 ms.
pub const PACKET: usize = 960;
const BITRATE: i32 = 128_000;

/// Seconds a voice line or an effect may be longer than the film: files end in silence, and that may pass the film's end.
const SPARE_SECONDS: f64 = 10.;

/// What plays when, and how loud. The engine's `filmSound` writes it. Times are seconds unless named `Ms`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sound {
    pub voice: Voice,
    pub bed: Option<Bed>,
    pub effects: Effects,
    /// Over the sum of several parts; the voice alone has its own peak limit.
    pub limiter: Option<Limiter>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Voice {
    pub lines: Vec<Line>,
    /// Integrated loudness of all lines together (EBU R128).
    pub lufs: f64,
    /// Limit for the peaks of the voice as the one channel it is recorded in; on each side of the film it is 3 dB lower.
    pub true_peak_db: f64,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Line {
    pub file: String,
    pub at: f64,
}
/// Music, looped to the film's length.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bed {
    pub file: String,
    pub gain_db: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub duck: Duck,
}
/// A compressor on the music that listens to the voice. `threshold` and `knee` are amplitudes, as in ffmpeg.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Duck {
    pub threshold: f64,
    pub ratio: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub knee: f64,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Effects {
    pub gain_db: f64,
    pub events: Vec<Effect>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Effect {
    pub name: String,
    pub file: String,
    pub at: f64,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limiter {
    pub limit: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
}

/// The finished sound, as the file holds it.
pub struct Track {
    pub packets: Vec<Vec<u8>>,
    /// Samples a player drops from the front: the encoder's own delay.
    pub lead: usize,
    /// Samples it drops from the end: the last packet is longer than the film.
    pub tail: usize,
}

pub type Frames = Vec<[f32; 2]>;

impl Sound {
    pub fn check(&self) -> Result<(), String> {
        let early = self.voice.lines.iter().map(|l| (&l.file, l.at)).chain(self.effects.events.iter().map(|e| (&e.file, e.at))).find(|(_, at)| at.is_nan() || *at < 0.);
        if let Some((file, at)) = early {
            return Err(format!("sound {file}: starts at {at}, before the film"));
        }
        if self.voice.lines.is_empty() {
            return Err("sound: there are no voice lines to set the loudness by".into());
        }
        if self.bed.as_ref().is_some_and(|b| b.duck.ratio < 1. || b.duck.knee < 1. || b.duck.threshold <= 0.) {
            return Err("sound: duck has a ratio and a knee of at least 1 and a threshold above 0".into());
        }
        if let Some(b) = self.bed.as_ref().filter(|b| [b.fade_in, b.fade_out].iter().any(|s| !(s.is_finite() && *s >= 0.))) {
            return Err(format!("sound {}: fades are 0 seconds or more, got {} and {}", b.file, b.fade_in, b.fade_out));
        }
        let duck = self.bed.as_ref().map(|b| ("duck", b.duck.attack_ms, b.duck.release_ms));
        let limiter = self.limiter.as_ref().map(|l| ("limiter", l.attack_ms, l.release_ms));
        for (what, attack, release) in duck.into_iter().chain(limiter) {
            if [attack, release].iter().any(|ms| !(ms.is_finite() && *ms >= 0.)) {
                return Err(format!("sound: {what}'s attackMs and releaseMs are 0 or more, got {attack} and {release}"));
            }
        }
        Ok(())
    }

    /// The sound of a film this long. Files are relative to `dir`.
    pub fn mix(&self, dir: &Path, seconds: f64) -> Result<Frames, String> {
        let mut film = vec![[0.; 2]; samples(seconds)];
        let most = seconds + SPARE_SECONDS;
        for line in &self.voice.lines {
            let sound = read(&dir.join(&line.file), most).map_err(|why| format!("voice line {why}"))?;
            let over = samples(line.at).saturating_add(audible(&sound)).saturating_sub(film.len());
            if over > 0 {
                let over = over as f64 / RATE as f64;
                return Err(format!("voice line {}: starts at {} s and speaks until {over:.3} s after the film's end at {seconds:.3} s", line.file, line.at));
            }
            add(&mut film, &sound, line.at, 1.);
        }
        level(&mut film, &self.voice)?;
        if let Some(bed) = &self.bed {
            // Nothing after the film's end is heard. The second more keeps the resampler's own end out of the film.
            bed.lay_under(&mut film, &read_start(&dir.join(&bed.file), seconds + 1.)?)?;
        }
        let mut files = BTreeMap::new();
        for e in &self.effects.events {
            if !files.contains_key(&e.file) {
                files.insert(&e.file, read(&dir.join(&e.file), most).map_err(|why| format!("effect {}: {why}", e.name))?);
            }
            add(&mut film, &files[&e.file], e.at, amplitude(self.effects.gain_db));
        }
        if let Some(l) = &self.limiter {
            l.hold(&mut film);
        }
        Ok(film)
    }
}

fn samples(seconds: f64) -> usize {
    (seconds * RATE as f64).round() as usize
}
fn amplitude(db: f64) -> f32 {
    10f64.powf(db / 20.) as f32
}

/// Samples until the last one that can be heard: 50 dB under the sound's peak or louder. Spoken lines end in near silence.
fn audible(sound: &Frames) -> usize {
    let loud = |s: &[f32; 2]| s[0].abs().max(s[1].abs());
    let peak = sound.iter().map(loud).fold(0., f32::max);
    sound.iter().rposition(|s| loud(s) > peak * amplitude(-50.)).map_or(0, |last| last + 1)
}

/// How far a fade of `length` seconds has come after `t`, 0..1. One of no length is over at once.
fn faded(t: f64, length: f64) -> f64 {
    if length > 0. {
        (t / length).min(1.)
    } else {
        1.
    }
}

/// Add a sound to the film from `at` on; what would sound after the film's end is left out.
fn add(film: &mut Frames, sound: &Frames, at: f64, gain: f32) {
    for (out, s) in film.iter_mut().skip(samples(at)).zip(sound) {
        out[0] += s[0] * gain;
        out[1] += s[1] * gain;
    }
}

/// Bring the whole voice to its loudness with one gain, and its peaks under their limit.
fn level(film: &mut Frames, voice: &Voice) -> Result<(), String> {
    let why = |e: ebur128::Error| format!("the voice's loudness: {e}");
    let mut meter = EbuR128::new(2, RATE as u32, Mode::I).map_err(why)?;
    meter.add_frames_f32(film.as_flattened()).map_err(why)?;
    let is = meter.loudness_global().map_err(why)?;
    if !is.is_finite() {
        return Err("the voice is silent".into());
    }
    let gain = amplitude(voice.lufs - is);
    film.as_flattened_mut().iter_mut().for_each(|s| *s *= gain);
    let limit = (amplitude(voice.true_peak_db) * FRAC_1_SQRT_2) as f64;
    Limiter { limit, attack_ms: 5., release_ms: 60. }.hold(film);
    Ok(())
}

impl Bed {
    /// Lay the music under the film, which holds only the voice so far.
    fn lay_under(&self, film: &mut Frames, music: &Frames) -> Result<(), String> {
        if music.is_empty() {
            return Err(format!("{}: there is no sound in it", self.file));
        }
        let gain = amplitude(self.gain_db);
        let end = film.len() as f64 / RATE as f64;
        let mut ducker = Ducker::new(&self.duck);
        for (i, (out, m)) in film.iter_mut().zip(music.iter().cycle()).enumerate() {
            let t = i as f64 / RATE as f64;
            let fade = faded(t, self.fade_in) * faded(end - t, self.fade_out);
            let gain = gain * fade as f32 * ducker.gain(*out);
            out[0] += m[0] * gain;
            out[1] += m[1] * gain;
        }
        Ok(())
    }
}

/// The ducking compressor while it runs. All levels are in dB of power.
struct Ducker {
    threshold: f64,
    knee: f64,
    /// dB taken off for each dB over the threshold.
    slope: f64,
    attack: f64,
    release: f64,
    /// Mean power of the voice, rising at the attack's pace and falling at the release's.
    power: f64,
}
impl Ducker {
    fn new(d: &Duck) -> Self {
        // ffmpeg's times are four time constants: after `attack` the level is 98 % there.
        let pace = |ms: f64| (4000. / (ms * RATE as f64)).min(1.);
        Ducker { threshold: 20. * d.threshold.log10(), knee: 20. * d.knee.log10(), slope: 1. - 1. / d.ratio, attack: pace(d.attack_ms), release: pace(d.release_ms), power: 0. }
    }
    fn gain(&mut self, voice: [f32; 2]) -> f32 {
        let power = ((voice[0].abs() + voice[1].abs()) as f64 / 2.).powi(2);
        self.power += (power - self.power) * if power > self.power { self.attack } else { self.release };
        let over = 10. * self.power.log10() - self.threshold;
        if over <= -self.knee / 2. {
            return 1.;
        }
        // Inside the knee the slope sets in gradually.
        let counted = if over < self.knee / 2. { (over + self.knee / 2.).powi(2) / (2. * self.knee) } else { over };
        amplitude(-counted * self.slope)
    }
}

/// Finds the wave at three points between two samples (a windowed sinc over the sixteen around them).
struct Between([[f32; 16]; 3]);
impl Between {
    fn new() -> Self {
        use std::f64::consts::PI;
        Between([0.25, 0.5, 0.75].map(|part| {
            std::array::from_fn(|k| {
                let x = k as f64 - 7. - part;
                ((PI * x).sin() / (PI * x) * (0.5 + 0.5 * (PI * x / 8.).cos())) as f32
            })
        }))
    }
    /// The highest of the wave between sample `i` and the next, or 0 where no sample near is over `worth`.
    fn peak(&self, film: &Frames, i: usize, worth: f32) -> f32 {
        let Some(near) = i.checked_sub(7).and_then(|from| film.get(from..from + 16)) else { return 0. };
        if near[6..10].as_flattened().iter().all(|s| s.abs() <= worth) {
            return 0.;
        }
        let at = |taps: &[f32; 16], side: usize| taps.iter().zip(near).map(|(t, s)| t * s[side]).sum::<f32>().abs();
        self.0.iter().map(|taps| at(taps, 0).max(at(taps, 1))).fold(0., f32::max)
    }
}

impl Limiter {
    /// Hold the wave under the limit, between the samples too. The gain is down by the time a peak comes and recovers after it.
    fn hold(&self, film: &mut Frames) {
        let limit = self.limit as f32;
        let between = Between::new();
        let mut gains = vec![1f32; film.len()];
        for i in 0..film.len() {
            gains[i] = gains[i].min(limit / film[i][0].abs().max(film[i][1].abs()));
            let over = limit / between.peak(film, i, limit / 2.);
            gains[i] = gains[i].min(over);
            if let Some(next) = gains.get_mut(i + 1) {
                *next = next.min(over);
            }
        }
        let step = |ms: f64| (1000. / (ms * RATE as f64)) as f32;
        let (down, up) = (step(self.attack_ms), step(self.release_ms));
        for i in (1..gains.len()).rev() {
            gains[i - 1] = gains[i - 1].min(gains[i] + down);
        }
        for i in 1..gains.len() {
            gains[i] = gains[i].min(gains[i - 1] + up);
        }
        for (s, g) in film.iter_mut().zip(&gains) {
            *s = s.map(|v| v * g);
        }
    }
}

/// An MP3 or WAV file, mono or stereo, as stereo at `RATE`. One of more than `most` seconds is refused.
fn read(path: &Path, most: f64) -> Result<Frames, String> {
    decode(path, most).and_then(|s| s.whole(most)).and_then(Decoded::at_rate).map_err(|e| format!("{}: {e}", path.display()))
}

/// The same of a file that may be longer: about its first `seconds`.
fn read_start(path: &Path, seconds: f64) -> Result<Frames, String> {
    decode(path, seconds).and_then(Decoded::at_rate).map_err(|e| format!("{}: {e}", path.display()))
}

/// How many seconds of sound a file has. One that is longer than any film is refused.
pub fn length(path: &Path) -> Result<f64, String> {
    let most = crate::LONGEST_SECONDS;
    decode(path, most).and_then(|s| s.whole(most)).map(|s| s.seconds()).map_err(|e| format!("{}: {e}", path.display()))
}

/// Write the samples as they are: 32-bit floats, little-endian, left and right in turn.
pub fn write(film: &Frames, path: &Path) -> Result<(), String> {
    let save = || {
        let mut file = BufWriter::new(File::create(path)?);
        film.as_flattened().iter().try_for_each(|s| file.write_all(&s.to_le_bytes()))?;
        file.flush()
    };
    save().map_err(|e: std::io::Error| format!("{}: {e}", path.display()))
}

/// A file's sound as stereo, at the file's own rate.
struct Decoded {
    sound: Frames,
    rate: usize,
}
impl Decoded {
    fn seconds(&self) -> f64 {
        self.sound.len() as f64 / self.rate as f64
    }
    /// Refuse what `decode` stopped reading at `most` seconds.
    fn whole(self, most: f64) -> Result<Self, String> {
        if self.seconds() > most {
            return Err(format!("longer than {most:.3} s, the most that is read here"));
        }
        Ok(self)
    }
    fn at_rate(self) -> Result<Frames, String> {
        if self.rate == RATE {
            Ok(self.sound)
        } else {
            resample(&self.sound, self.rate)
        }
    }
}

/// Read a sound file, but no further than the packet that passes `most` seconds.
fn decode(path: &Path, most: f64) -> Result<Decoded, String> {
    let text = |e: Error| e.to_string();
    let file = MediaSourceStream::new(Box::new(File::open(path).map_err(|e| e.to_string())?), Default::default());
    let mut format = symphonia::default::get_probe().probe(&Default::default(), file, Default::default(), Default::default()).map_err(text)?;
    let track = format.default_track(TrackType::Audio).ok_or("there is no sound in it")?;
    let (id, params) = (track.id, track.codec_params.as_ref().and_then(|p| p.audio()).ok_or("an unknown kind of sound")?);
    let mut decoder = symphonia::default::get_codecs().make_audio_decoder(params, &AudioDecoderOptions::default()).map_err(text)?;
    let (mut all, mut some, mut kind) = (Frames::new(), Vec::<f32>::new(), None);
    while let Some(packet) = format.next_packet().map_err(text)? {
        if packet.track_id != id {
            continue;
        }
        let sound = decoder.decode(&packet).map_err(text)?;
        let is = (sound.spec().rate() as usize, sound.num_planes());
        if *kind.get_or_insert(is) != is {
            return Err("its sample rate or channels change".into());
        }
        sound.copy_to_vec_interleaved(&mut some);
        match is.1 {
            // Half the power on each side: as loud as the one channel was.
            1 => all.extend(some.iter().map(|s| [s * FRAC_1_SQRT_2; 2])),
            2 => all.extend_from_slice(some.as_chunks::<2>().0),
            n => return Err(format!("{n} channels; only mono and stereo are read")),
        }
        if all.len() as f64 > most * is.0 as f64 {
            break;
        }
    }
    Ok(Decoded { sound: all, rate: kind.map_or(RATE, |(rate, _)| rate) })
}

fn resample(sound: &Frames, rate: usize) -> Result<Frames, String> {
    let input = InterleavedSlice::new(sound.as_flattened(), 2, sound.len()).map_err(|e| e.to_string())?;
    let mut resampler = Fft::<f32>::new(rate, RATE, 1024, 2, FixedSync::Both).map_err(|e| e.to_string())?;
    let out = resampler.process_all(&input, sound.len(), None).map_err(|e| e.to_string())?;
    Ok(out.take_data().as_chunks::<2>().0.to_vec())
}

pub fn encode(film: &Frames) -> Result<Track, String> {
    let mut encoder = SoundEncoder::new(BITRATE)?;
    let lead = encoder.lead();
    let count = (lead + film.len()).div_ceil(PACKET);
    let mut packets = Vec::with_capacity(count);
    for i in 0..count {
        let mut part = [[0.; 2]; PACKET];
        let rest = film.get(i * PACKET..).unwrap_or(&[]);
        let n = rest.len().min(PACKET);
        part[..n].copy_from_slice(&rest[..n]);
        packets.push(encoder.packet(&part)?);
    }
    Ok(Track { packets, lead, tail: count * PACKET - lead - film.len() })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn dir(name: &str) -> Dir {
        let d = std::env::temp_dir().join(format!("filmcut-{}-sound-{name}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        Dir(d)
    }
    /// A 16-bit WAV of a tone, the same on every channel.
    pub fn tone(path: &Path, rate: u32, channels: u16, seconds: f64, hz: f64, level: f64) {
        let mut data = vec![];
        for i in 0..(seconds * rate as f64).round() as usize {
            let s = (level * (std::f64::consts::TAU * hz * i as f64 / rate as f64).sin() * 32767.) as i16;
            (0..channels).for_each(|_| data.extend(s.to_le_bytes()));
        }
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + data.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0");
        wav.extend(channels.to_le_bytes());
        wav.extend(rate.to_le_bytes());
        wav.extend((rate * channels as u32 * 2).to_le_bytes());
        wav.extend((channels * 2).to_le_bytes());
        wav.extend(b"\x10\0data");
        wav.extend((data.len() as u32).to_le_bytes());
        wav.extend(data);
        std::fs::write(path, wav).unwrap();
    }
    fn line(file: &str, at: f64) -> Line {
        Line { file: file.into(), at }
    }
    fn sound(lines: Vec<Line>) -> Sound {
        Sound { voice: Voice { lines, lufs: -16., true_peak_db: -1.5 }, bed: None, effects: Effects { gain_db: 0., events: vec![] }, limiter: None }
    }
    fn bed(file: &str, ratio: f64) -> Bed {
        Bed { file: file.into(), gain_db: 0., fade_in: 0.6, fade_out: 1.8, duck: Duck { threshold: 0.005, ratio, attack_ms: 25., release_ms: 600., knee: 3. } }
    }
    fn peak(film: &[[f32; 2]]) -> f32 {
        film.as_flattened().iter().fold(0., |m, s| m.max(s.abs()))
    }
    /// The peak between two times.
    fn between(film: &Frames, a: f64, b: f64) -> f32 {
        peak(&film[samples(a)..samples(b)])
    }
    fn db(of: f32, to: f32) -> f64 {
        20. * (of as f64 / to as f64).log10()
    }
    fn lufs(film: &Frames) -> f64 {
        let mut m = EbuR128::new(2, RATE as u32, Mode::I).unwrap();
        m.add_frames_f32(film.as_flattened()).unwrap();
        m.loudness_global().unwrap()
    }

    #[test]
    fn a_file_is_as_long_as_its_sound() {
        let d = dir("length");
        tone(&d.0.join("line.wav"), 32_000, 1, 1.25, 440., 0.3);
        assert_eq!(length(&d.0.join("line.wav")), Ok(1.25));
        std::fs::write(d.0.join("text.mp3"), "not a sound").unwrap();
        assert!(length(&d.0.join("text.mp3")).unwrap_err().contains("text.mp3"));
        // An hour and a second, at a rate that keeps the file small.
        tone(&d.0.join("hour.wav"), 100, 1, 3601., 10., 0.3);
        let why = length(&d.0.join("hour.wav")).unwrap_err();
        assert!(why.contains("hour.wav") && why.contains("longer than 3600"), "{why}");
    }

    #[test]
    fn a_sound_is_read_no_further_than_the_film_can_use() {
        let d = dir("bounded");
        tone(&d.0.join("line.wav"), 48_000, 1, 0.5, 440., 0.3);
        tone(&d.0.join("long.wav"), 8_000, 1, 60., 440., 0.3);
        // What is read stops within a packet of the limit, far before the file's end.
        let read = decode(&d.0.join("long.wav"), 3.).unwrap().seconds();
        assert!((3. ..4.).contains(&read), "{read}");
        let why = sound(vec![line("line.wav", 0.), line("long.wav", 0.)]).mix(&d.0, 2.).unwrap_err();
        assert!(why.contains("voice line") && why.contains("long.wav") && why.contains("longer than 12"), "{why}");
        let mut s = sound(vec![line("line.wav", 0.)]);
        s.effects.events = vec![Effect { name: "boom".into(), file: "long.wav".into(), at: 0. }];
        let why = s.mix(&d.0, 2.).unwrap_err();
        assert!(why.contains("effect boom") && why.contains("long.wav") && why.contains("longer than 12"), "{why}");
        // An effect that only rings on after the film is cut off there, as before.
        tone(&d.0.join("rings.wav"), 8_000, 1, 11., 440., 0.3);
        s.effects.events[0].file = "rings.wav".into();
        s.mix(&d.0, 2.).unwrap();
    }

    #[test]
    fn music_longer_than_the_film_sounds_as_if_it_were_read_whole() {
        let d = dir("long-bed");
        tone(&d.0.join("line.wav"), 48_000, 1, 0.5, 440., 0.3);
        for rate in [48_000, 44_100] {
            tone(&d.0.join("music.wav"), rate, 2, 30., 300., 0.2);
            let whole = read(&d.0.join("music.wav"), 60.).unwrap();
            let voice = sound(vec![line("line.wav", 1.)]);
            let mut want = voice.mix(&d.0, 3.).unwrap();
            bed("music.wav", 1.5).lay_under(&mut want, &whole).unwrap();
            let got = Sound { bed: Some(bed("music.wav", 1.5)), ..voice }.mix(&d.0, 3.).unwrap();
            assert!(got == want, "not the same samples at {rate}");
        }
    }

    #[test]
    fn times_of_the_duck_and_the_limiter_are_checked() {
        let with = |duck: [f64; 2], limiter: [f64; 2]| {
            let mut bed = bed("music.wav", 1.5);
            [bed.duck.attack_ms, bed.duck.release_ms] = duck;
            let limiter = Limiter { limit: 0.84, attack_ms: limiter[0], release_ms: limiter[1] };
            Sound { bed: Some(bed), limiter: Some(limiter), ..sound(vec![line("line.wav", 0.)]) }.check()
        };
        assert_eq!(with([0., 0.], [0., 0.]), Ok(()));
        for bad in [-1., f64::NAN, f64::INFINITY] {
            for times in [[bad, 60.], [5., bad]] {
                assert!(with(times, [5., 60.]).unwrap_err().contains("duck's attackMs"), "{times:?}");
                assert!(with([5., 60.], times).unwrap_err().contains("limiter's attackMs"), "{times:?}");
            }
        }
    }

    #[test]
    fn lines_and_effects_sound_at_their_times_and_end_with_the_film() {
        let d = dir("times");
        tone(&d.0.join("line.wav"), 32_000, 1, 0.5, 440., 0.3);
        tone(&d.0.join("click.wav"), 48_000, 2, 0.1, 2000., 0.1);
        let mut s = sound(vec![line("line.wav", 0.25), line("line.wav", 1.)]);
        s.effects.events = [2., 2.4, 2.95].map(|at| Effect { name: "click".into(), file: "click.wav".into(), at }).into();
        let film = s.mix(&d.0, 3.).unwrap();
        assert_eq!(film.len(), 3 * RATE);
        for (on, off) in [(0.25, 0.75), (1., 1.5), (2., 2.1), (2.4, 2.5)] {
            assert!(between(&film, on, on + 0.005) > 0.05, "nothing at {on}");
            assert!(between(&film, on - 0.1, on - 0.002) < 0.003 && between(&film, off + 0.002, off + 0.1) < 0.003, "not only from {on} to {off}");
        }
        assert!(between(&film, 2.99, 3.) > 0.05);
    }

    #[test]
    fn a_voice_line_past_the_end_is_refused_and_its_silence_is_not() {
        let d = dir("past");
        tone(&d.0.join("line.wav"), 48_000, 1, 0.5, 440., 0.3);
        let err = sound(vec![line("line.wav", 0.), line("line.wav", 2.8)]).mix(&d.0, 3.).unwrap_err();
        assert!(err.contains("line.wav") && err.contains("0.300 s after"), "{err}");
        assert!(sound(vec![line("line.wav", 9.)]).mix(&d.0, 1.).unwrap_err().contains("line.wav"));
        assert!(sound(vec![line("line.wav", 1e300)]).mix(&d.0, 1.).unwrap_err().contains("line.wav"));
        sound(vec![line("line.wav", 2.5)]).mix(&d.0, 3.).unwrap();
        // Half a second of speech, then half a second 60 dB quieter.
        let mut wav = std::fs::read(d.0.join("line.wav")).unwrap();
        tone(&d.0.join("tail.wav"), 48_000, 1, 1., 440., 0.0003);
        let mut tail = std::fs::read(d.0.join("tail.wav")).unwrap();
        let speech = wav.split_off(44);
        tail[44..44 + speech.len()].copy_from_slice(&speech);
        std::fs::write(d.0.join("tail.wav"), tail).unwrap();
        sound(vec![line("tail.wav", 2.4)]).mix(&d.0, 3.).unwrap();
        assert!(sound(vec![line("tail.wav", 2.6)]).mix(&d.0, 3.).unwrap_err().contains("tail.wav"));
    }

    #[test]
    fn a_fade_of_no_length_is_no_fade() {
        let d = dir("fade");
        tone(&d.0.join("line.wav"), 48_000, 2, 0.5, 440., 0.3);
        let with = |fade_in: f64, fade_out: f64| Sound { bed: Some(Bed { fade_in, fade_out, ..bed("music.wav", 1.) }), ..sound(vec![line("line.wav", 1.)]) };
        let mut film = vec![[0.; 2]; RATE];
        with(0., 0.).bed.unwrap().lay_under(&mut film, &vec![[0.25; 2]; 100]).unwrap();
        assert!(film.iter().all(|s| *s == [0.25; 2]));
        assert!(with(0., 0.).check().is_ok());
        for (a, b) in [(-1., 0.), (0., -0.1), (f64::NAN, 1.), (1., f64::INFINITY)] {
            assert!(with(a, b).check().unwrap_err().contains("music.wav"), "{a} {b}");
        }
    }

    #[test]
    fn the_voice_comes_to_its_loudness_with_its_peaks_held() {
        let d = dir("loud");
        tone(&d.0.join("quiet.wav"), 24_000, 1, 2., 300., 0.02);
        tone(&d.0.join("loud.wav"), 48_000, 2, 2., 300., 0.05);
        let film = sound(vec![line("quiet.wav", 0.), line("loud.wav", 2.)]).mix(&d.0, 4.5).unwrap();
        assert!((lufs(&film) + 16.).abs() < 0.1, "{}", lufs(&film));
        // Lines keep their levels to each other; one channel is as loud as two that hold half its power each.
        assert!((db(between(&film, 2.5, 3.5), between(&film, 0.5, 1.5)) - 20. * (0.05 * 2f64.sqrt() / 0.02).log10()).abs() < 0.1);
        // A short burst far over the rest would go past full scale.
        tone(&d.0.join("burst.wav"), 48_000, 2, 0.02, 300., 0.9);
        let film = sound(vec![line("quiet.wav", 0.), line("burst.wav", 3.)]).mix(&d.0, 4.5).unwrap();
        assert!(peak(&film) <= amplitude(-1.5) * FRAC_1_SQRT_2 + 1e-6);
        // At a quarter of the sample rate, and an eighth of a wave off, the samples miss the peaks by 3 dB.
        let between = |i: usize| (std::f32::consts::FRAC_PI_2 * i as f32 + std::f32::consts::FRAC_PI_4).sin();
        let mut film: Frames = (0..RATE * 2).map(|i| [between(i) * if i > RATE { 0.9 } else { 0.01 }; 2]).collect();
        level(&mut film, &Voice { lines: vec![], lufs: 0., true_peak_db: -1.5 }).unwrap();
        let mut m = EbuR128::new(2, RATE as u32, Mode::TRUE_PEAK).unwrap();
        m.add_frames_f32(film.as_flattened()).unwrap();
        let high = 20. * m.true_peak(0).unwrap().log10();
        assert!((-4.8..-4.4).contains(&high), "{high}");
        tone(&d.0.join("silence.wav"), 48_000, 2, 0.5, 300., 0.);
        assert!(sound(vec![line("silence.wav", 0.)]).mix(&d.0, 1.).unwrap_err().contains("silent"));
    }

    #[test]
    fn music_loops_fades_and_goes_down_under_the_voice() {
        let d = dir("bed");
        tone(&d.0.join("voice.wav"), 48_000, 2, 3., 300., 0.3);
        // 100 whole waves: the loop has no seam.
        tone(&d.0.join("music.wav"), 48_000, 2, 1., 100., 0.2);
        let music = read(&d.0.join("music.wav"), 60.).unwrap();
        // The voice's own level, without the voice in the mix: its tone is laid on again upside down.
        let under = |ratio: f64| {
            let voice = sound(vec![line("voice.wav", 4.)]).mix(&d.0, 12.).unwrap();
            let mut film = voice.clone();
            bed("music.wav", ratio).lay_under(&mut film, &music).unwrap();
            film.iter_mut().zip(&voice).for_each(|(f, v)| (f[0], f[1]) = (f[0] - v[0], f[1] - v[1]));
            film
        };
        let plain = under(1.);
        for t in [0.7, 3.4, 5.97, 9.] {
            assert!((between(&plain, t, t + 0.05) - 0.2).abs() < 0.002, "at {t}");
        }
        assert!((between(&plain, 0.29, 0.31) - 0.1).abs() < 0.01 && (between(&plain, 11.09, 11.11) - 0.1).abs() < 0.01);
        assert!(between(&plain, 11.98, 12.) < 0.003);
        let ducked = under(1.5);
        // A tone at -16 LUFS is about 28 dB over the threshold of -46; a ratio of 1.5 takes a third off.
        let down = db(between(&ducked, 5., 6.), 0.2);
        assert!((-10.5..-8.).contains(&down), "{down}");
        assert!((between(&ducked, 3.5, 3.9) - 0.2).abs() < 0.002, "down before the voice");
        assert!(db(between(&ducked, 4.05, 4.1), 0.2) < -6., "slow to go down");
        let back = db(between(&ducked, 7.3, 7.35), 0.2);
        assert!((-9. ..-2.).contains(&back) && db(between(&ducked, 9.5, 9.6), 0.2) > -0.5, "{back}");
    }

    #[test]
    fn the_limiter_is_down_before_the_peak_and_lets_the_rest_through() {
        let mut film = vec![[0.5, 0.5]; RATE];
        film[RATE / 2] = [0.1, -1.68];
        Limiter { limit: 0.84, attack_ms: 5., release_ms: 60. }.hold(&mut film);
        assert!((film[RATE / 2][1] + 0.84).abs() < 1e-6 && peak(&film) <= 0.84 + 1e-6);
        assert!(film[RATE / 2 - 1][0] < 0.27 && film[RATE / 2 + 1][0] < 0.27);
        assert_eq!(film[RATE / 2 - samples(0.005)][0], 0.5);
        assert!(film[RATE / 2 + samples(0.06)][0] > 0.499);
    }

    #[test]
    fn an_mp3_starts_where_its_sound_does() {
        let d = Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata");
        let all = read(&d.join("tone-at-0.1s.mp3"), 60.).unwrap();
        let on = all.iter().position(|s| s[0].abs() > 0.1).unwrap() as f64 / RATE as f64;
        assert!((on - 0.1).abs() < 0.001, "{on}");
        assert!((all.len() as f64 / RATE as f64 - 0.5).abs() < 0.03, "{}", all.len());
        assert!((between(&all, 0.2, 0.4) - 0.5 * FRAC_1_SQRT_2).abs() < 0.04, "{}", between(&all, 0.2, 0.4));
    }

    extern "C" {
        fn opus_decoder_create(rate: i32, channels: i32, error: *mut i32) -> *mut u8;
        fn opus_decode_float(d: *mut u8, data: *const u8, len: i32, out: *mut f32, room: i32, fec: i32) -> i32;
        fn opus_decoder_destroy(d: *mut u8);
    }
    /// What a player makes of a track.
    pub fn play(track: &Track) -> Frames {
        let mut all = Frames::new();
        unsafe {
            let d = opus_decoder_create(RATE as i32, 2, &mut 0);
            for p in &track.packets {
                let mut out = [[0f32; 2]; PACKET];
                assert_eq!(opus_decode_float(d, p.as_ptr(), p.len() as i32, out.as_mut_ptr().cast(), PACKET as i32, 0), PACKET as i32);
                all.extend(out);
            }
            opus_decoder_destroy(d);
        }
        all[track.lead..all.len() - track.tail].to_vec()
    }

    #[test]
    fn the_opus_track_is_as_long_as_the_film_and_in_step_with_it() {
        let d = dir("opus");
        tone(&d.0.join("line.wav"), 48_000, 2, 0.5, 440., 0.3);
        for seconds in [2., 2.0333, 1.9935] {
            let s = sound(vec![line("line.wav", 1.)]);
            let played = play(&encode(&s.mix(&d.0, seconds).unwrap()).unwrap());
            assert_eq!(played.len(), samples(seconds));
            let on = played.iter().position(|s| s[0].abs() > 0.1).unwrap() as f64 / RATE as f64;
            assert!((on - 1.).abs() < 0.002, "{on}");
            assert!((lufs(&played) + 16.).abs() < 0.2);
        }
    }

    #[test]
    fn errors_name_the_sound() {
        let d = dir("errors");
        std::fs::write(d.0.join("notes.wav"), "no sound").unwrap();
        for file in ["notes.wav", "gone.mp3"] {
            assert!(sound(vec![line(file, 0.)]).mix(&d.0, 1.).unwrap_err().contains(file));
        }
        assert!(sound(vec![]).check().unwrap_err().contains("no voice"));
        assert!(sound(vec![line("a.mp3", -1.)]).check().unwrap_err().contains("a.mp3"));
        assert!(sound(vec![line("a.mp3", 0.)]).check().is_ok());
    }
}
