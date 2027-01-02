//! What the film is: the manifest the engine writes, and which picture shows at which tick.
//! A tick is one picture of the finished film, 1/fps of a second.
use crate::codec::Effort;
use crate::sound::Sound;
use crate::take::Take;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Film {
    pub width: usize,
    pub height: usize,
    pub fps: u64,
    /// Height of the caption band under the picture.
    #[serde(default)]
    pub band: usize,
    /// Colour of the band and of the room beside a picture, "#rrggbb".
    pub ground: String,
    pub segments: Vec<Segment>,
    #[serde(default)]
    pub overlays: Vec<Laid>,
    /// Without it the film is silent.
    #[serde(default)]
    pub sound: Option<Sound>,
    #[serde(default)]
    pub effort: Effort,
    /// Report spans of at least this many seconds in which the takes' picture stands still.
    #[serde(default)]
    pub still_seconds: Option<f64>,
    /// Keep the film's picture at one time as a JPEG, too.
    #[serde(default)]
    pub poster: Option<Poster>,
    /// Write the film as an MP4, too: its file.
    #[serde(default)]
    pub mp4: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Poster {
    pub file: String,
    pub at: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Segment {
    pub id: String,
    /// A .webm, or the .ffconcat list of captured pictures.
    pub take: String,
    /// The parts of the take to show, [from, to] in its seconds. Without it: all of it.
    #[serde(default)]
    pub cuts: Option<Vec<[f64; 2]>>,
    /// Push in on the middle of the picture, to this size at the end of the segment.
    #[serde(default)]
    pub push: Option<f64>,
    /// The take is a picture of the whole frame, band included (a card), not of the room above it.
    #[serde(default)]
    pub full: bool,
}

/// A PNG laid on the film, one of its pixels on one of the film's.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Laid {
    pub picture: String,
    pub x: i64,
    pub y: i64,
    #[serde(default = "one")]
    pub opacity: f64,
    /// When it shows, [from, to] in the film's seconds.
    pub during: Vec<[f64; 2]>,
}
fn one() -> f64 {
    1.
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Placed {
    pub id: String,
    pub start: f64,
    pub seconds: f64,
}

/// A stretch of film on which nothing changes.
#[derive(Clone, Debug, PartialEq)]
pub struct Shot {
    pub segment: usize,
    /// Which picture of the segment's take.
    pub picture: usize,
    /// How far the push in has come, in ticks of the segment. 0 when it has none.
    pub pushed: u64,
    /// The overlays on it, lowest first.
    pub overlays: Vec<usize>,
    pub at: u64,
    pub hold: u64,
}

/// A segment cut to size: its first tick, its length, and the cuts in microseconds.
#[derive(Clone, Debug, PartialEq)]
pub struct Piece {
    pub at: u64,
    pub ticks: u64,
    pub cuts: Vec<[u64; 2]>,
}

impl Film {
    pub fn read(path: &Path) -> Result<Self, String> {
        let at = |e: String| format!("{}: {e}", path.display());
        let text = std::fs::read_to_string(path).map_err(|e| at(e.to_string()))?;
        let film: Film = serde_json::from_str(&text).map_err(|e| at(e.to_string()))?;
        film.check().map_err(at)?;
        Ok(film)
    }

    fn check(&self) -> Result<(), String> {
        // The band may be odd: 100 px at 1080 are 133 px at 1440.
        if !self.width.is_multiple_of(2) || !self.height.is_multiple_of(2) || self.width < 16 || self.height < self.band + 16 || self.width.max(self.height) > 8192 {
            return Err(format!("a film of {}x{} with a band of {} is not possible (even sides, up to 8192)", self.width, self.height, self.band));
        }
        if !(1..=120).contains(&self.fps) {
            return Err(format!("fps is 1 to 120, got {}", self.fps));
        }
        if self.segments.is_empty() {
            return Err("the film has no segments".into());
        }
        if let Some(s) = self.segments.iter().find(|s| s.push.is_some_and(|p| !(1. ..=4.).contains(&p))) {
            return Err(format!("segment {}: push is 1 to 4", s.id));
        }
        let backwards = |r: &[f64; 2]| !(r[0] >= 0. && r[1] >= r[0]);
        if let Some(o) = self.overlays.iter().find(|o| !(0. ..=1.).contains(&o.opacity) || o.during.iter().any(backwards)) {
            return Err(format!("overlay {}: opacity is 0 to 1, times run forward", o.picture));
        }
        if let Some(p) = self.poster.as_ref().filter(|p| p.at < 0.) {
            return Err(format!("poster {}: {} s is before the film", p.file, p.at));
        }
        if let Some(sound) = &self.sound {
            sound.check()?;
        }
        self.colour().map(|_| ())
    }

    pub fn colour(&self) -> Result<[u8; 3], String> {
        let hex = self.ground.strip_prefix('#').filter(|h| h.len() == 6 && h.is_ascii());
        let part = |i: usize| hex.and_then(|h| u8::from_str_radix(&h[i..i + 2], 16).ok());
        match (part(0), part(2), part(4)) {
            (Some(r), Some(g), Some(b)) => Ok([r, g, b]),
            _ => Err(format!("ground is a colour as #rrggbb, got {}", self.ground)),
        }
    }

    pub fn tick(&self, seconds: f64) -> u64 {
        (seconds * self.fps as f64).round() as u64
    }
    pub fn seconds(&self, tick: u64) -> f64 {
        tick as f64 / self.fps as f64
    }

    /// Put the segments one after the other, each a whole number of ticks long.
    pub fn pieces(&self, takes: &[Take]) -> Result<Vec<Piece>, String> {
        let mut at = 0;
        self.segments
            .iter()
            .zip(takes)
            .map(|(s, take)| {
                let end = &take.end;
                let whole = [[0., *end as f64 / 1e6]];
                // `measure` gives a length in whole ticks, so up to half a tick more than there is.
                let most = (*end + 500_000 / self.fps + 1) as f64 / 1e6;
                if let Some(c) = s.cuts.iter().flatten().find(|c| take.cut_short.is_some() && c[1] > most) {
                    return Err(format!(
                        "segment {}: the cut from {} to {} s needs a part of {} that is lost: the file is cut short and ends at {:.3} s",
                        s.id, c[0], c[1], take.name, whole[0][1]
                    ));
                }
                let cuts: Vec<[u64; 2]> = s.cuts.as_deref().unwrap_or(&whole).iter().map(|c| c.map(|t| ((t * 1e6).round() as u64).min(*end))).filter(|[a, b]| b > a).collect();
                let us: u64 = cuts.iter().map(|[a, b]| b - a).sum();
                let ticks = self.tick(us as f64 / 1e6);
                if ticks == 0 {
                    return Err(format!("segment {}: nothing of its take is left ({:.3} s long)", s.id, *end as f64 / 1e6));
                }
                at += ticks;
                Ok(Piece { at: at - ticks, ticks, cuts })
            })
            .collect()
    }

    pub fn placed(&self, pieces: &[Piece]) -> Vec<Placed> {
        let place = |(s, p): (&Segment, &Piece)| Placed { id: s.id.clone(), start: self.seconds(p.at), seconds: self.seconds(p.ticks) };
        self.segments.iter().zip(pieces).map(place).collect()
    }

    /// The whole film as shots. One ends where the picture, the push or an overlay changes, after a
    /// second (a player that jumps into a still part then soon finds a picture), and before the last
    /// tick, which is always its own: a player reads the film's end off its last picture.
    pub fn shots(&self, pieces: &[Piece], takes: &[Take]) -> Vec<Shot> {
        let end = pieces.last().map_or(0, |p| p.at + p.ticks);
        let laid: Vec<Vec<[u64; 2]>> = self.overlays.iter().map(|o| o.during.iter().map(|r| r.map(|t| self.tick(t))).collect()).collect();
        let mut shots: Vec<Shot> = vec![];
        for (segment, piece) in pieces.iter().enumerate() {
            for t in 0..piece.ticks {
                let at = piece.at + t;
                let picture = takes[segment].index_at(piece.take_us(t, self.fps));
                let pushed = if self.segments[segment].push.is_some() { t } else { 0 };
                let overlays: Vec<usize> = (0..laid.len()).filter(|i| laid[*i].iter().any(|[a, b]| (*a..*b).contains(&at))).collect();
                match shots.last_mut() {
                    Some(s) if (s.segment, s.picture, s.pushed) == (segment, picture, pushed) && s.overlays == overlays && s.hold < self.fps && at + 1 < end => s.hold += 1,
                    _ => shots.push(Shot { segment, picture, pushed, overlays, at, hold: 1 }),
                }
            }
        }
        shots
    }
}

impl Piece {
    /// The time in the take that tick `t` of the piece shows. A picture belongs to its nearest tick,
    /// so this looks half a tick ahead, but never past the cut the tick is in.
    pub fn take_us(&self, t: u64, fps: u64) -> u64 {
        let mut left = t * 1_000_000 / fps;
        for [a, b] in &self.cuts {
            if left < b - a {
                return (a + left + 500_000 / fps - 1).min(b - 1);
            }
            left -= b - a;
        }
        self.cuts.last().map_or(0, |[_, b]| b - 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::webm::CutShort;
    use std::path::PathBuf;

    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    /// A film at 10 fps of one take whose pictures appear at `starts` (seconds) and end at `end`.
    fn film(name: &str, starts: &[f64], end: f64, more: &str) -> (Film, Vec<Take>, Dir) {
        let dir = std::env::temp_dir().join(format!("filmcut-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut list = String::new();
        for (i, s) in starts.iter().enumerate() {
            list += &format!("file 'p{i}.jpg'\nduration {}\n", starts.get(i + 1).unwrap_or(&end) - s);
        }
        std::fs::write(dir.join("a.ffconcat"), list).unwrap();
        let film: Film = serde_json::from_str(&format!(r##"{{"width":64,"height":48,"fps":10,"ground":"#06251c",{more}}}"##)).unwrap();
        film.check().unwrap();
        let takes = film.segments.iter().map(|s| Take::open(&dir.join(&s.take)).unwrap()).collect();
        (film, takes, Dir(dir))
    }
    fn plan(f: &Film, takes: &[Take]) -> (Vec<Piece>, Vec<Shot>) {
        let pieces = f.pieces(takes).unwrap();
        let shots = f.shots(&pieces, takes);
        (pieces, shots)
    }
    const ONE_TAKE: &str = r#""segments":[{"id":"a","take":"a.ffconcat"}]"#;

    #[test]
    fn a_still_picture_is_shown_again_each_second_and_at_the_very_end() {
        let (f, t, _d) = film("still", &[0., 0.5], 2.3, ONE_TAKE);
        let shots: Vec<_> = plan(&f, &t).1.iter().map(|s| (s.picture, s.at, s.hold)).collect();
        assert_eq!(shots, [(0, 0, 5), (1, 5, 10), (1, 15, 7), (1, 22, 1)]);
    }

    #[test]
    fn a_picture_shows_at_its_nearest_tick_and_a_shorter_one_is_left_out() {
        let (f, t, _d) = film("nearest", &[0., 0.14, 0.26, 0.27], 0.6, ONE_TAKE);
        let shots: Vec<_> = plan(&f, &t).1.iter().map(|s| (s.picture, s.at)).collect();
        assert_eq!(shots, [(0, 0), (1, 1), (3, 3), (3, 5)]);
    }

    #[test]
    fn cuts_join_and_never_show_what_was_cut_away() {
        let more = r#""segments":[{"id":"a","take":"a.ffconcat","cuts":[[0,0.5],[1.5,1.8],[5,9]]}]"#;
        let (f, t, _d) = film("cuts", &[0., 0.5, 1.5, 1.8], 3., more);
        let (pieces, shots) = plan(&f, &t);
        assert_eq!(pieces, [Piece { at: 0, ticks: 8, cuts: vec![[0, 500_000], [1_500_000, 1_800_000]] }]);
        assert_eq!(shots.iter().map(|s| (s.picture, s.at)).collect::<Vec<_>>(), [(0, 0), (2, 5), (2, 7)]);
    }

    #[test]
    fn a_take_cut_short_can_be_cut_at_the_length_it_measures_but_not_past_it() {
        let cut_at = |to: f64| {
            let more = format!(r#""segments":[{{"id":"a","take":"a.ffconcat","cuts":[[0,{to}]]}}]"#);
            let (f, mut t, _d) = film("lost", &[0.], 0.96, &more);
            let whole = f.pieces(&t);
            t[0].cut_short = Some(CutShort { lost_us: None });
            (whole.unwrap()[0].ticks, f.pieces(&t).map(|p| p[0].ticks))
        };
        // 0.96 s are ten ticks, so `measure` says 1 s.
        assert_eq!(cut_at(1.), (10, Ok(10)));
        let (whole, short) = cut_at(1.1);
        assert!(whole == 10 && short.unwrap_err().contains("lost"));
    }

    #[test]
    fn segments_follow_each_other_on_whole_ticks() {
        let more = r#""segments":[{"id":"a","take":"a.ffconcat","cuts":[[0,1.04]]},{"id":"b","take":"a.ffconcat"}]"#;
        let (f, t, _d) = film("follow", &[0.], 2., more);
        let (pieces, _) = plan(&f, &t);
        let placed = f.placed(&pieces);
        assert_eq!(placed[0], Placed { id: "a".into(), start: 0., seconds: 1. });
        assert_eq!(placed[1], Placed { id: "b".into(), start: 1., seconds: 2. });
    }

    #[test]
    fn overlays_and_a_push_end_a_shot() {
        let more = r#""segments":[{"id":"a","take":"a.ffconcat","cuts":[[0,0.6]]},{"id":"b","take":"a.ffconcat","cuts":[[0,0.2]],"push":1.07}],
            "overlays":[{"picture":"x.png","x":0,"y":0,"during":[[0.2,0.4]]},{"picture":"y.png","x":0,"y":0,"during":[[0.3,0.4],[0.5,0.6]]}]"#;
        let (f, t, _d) = film("overlays", &[0.], 2., more);
        let shots: Vec<_> = plan(&f, &t).1.into_iter().map(|s| (s.at, s.pushed, s.overlays)).collect();
        assert_eq!(shots, [(0, 0, vec![]), (2, 0, vec![0]), (3, 0, vec![0, 1]), (4, 0, vec![]), (5, 0, vec![1]), (6, 0, vec![]), (7, 1, vec![])]);
    }

    #[test]
    fn a_wrong_manifest_is_refused_by_name() {
        let read = |s: &str| serde_json::from_str::<Film>(s).map_err(|e| e.to_string()).and_then(|f| f.check());
        assert!(read(r##"{"width":64,"height":48,"fps":10,"ground":"#06251c","segments":[],"colour":1}"##).unwrap_err().contains("colour"));
        assert!(read(r##"{"width":63,"height":48,"fps":10,"ground":"#06251c","segments":[{"id":"a","take":"a"}]}"##).unwrap_err().contains("63x48"));
        assert!(read(r##"{"width":64,"height":48,"fps":10,"ground":"pine","segments":[{"id":"a","take":"a"}]}"##).unwrap_err().contains("pine"));
        assert!(read(r##"{"width":64,"height":48,"fps":10,"band":7,"ground":"#06251c","segments":[{"id":"a","take":"a"}]}"##).is_ok());
        let (f, t, _d) = film("empty", &[0.], 2., r#""segments":[{"id":"gone","take":"a.ffconcat","cuts":[[3,4]]}]"#);
        assert!(f.pieces(&t).unwrap_err().contains("gone"));
    }
}
