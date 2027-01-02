//! The film as an MP4 (H.264, AAC), for players that do not show the WebM. One ffmpeg process encodes it from the
//! same drawn pictures and the same mixed sound as the WebM, while the film is cut. README.md says why it is ffmpeg.
use crate::film::Film;
use crate::sound::RATE;
use crate::{timed, Drawn};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::Receiver;
use std::thread;

/// Encode `pictures` into `out`, with the sound in `sound` (samples as `sound::write` leaves them)
/// → the seconds spent on handing them over and on waiting for ffmpeg.
pub fn encode(film: &Film, pictures: Receiver<Drawn>, sound: Option<&Path>, out: &Path) -> Result<f64, String> {
    let size = format!("{}x{}", film.width, film.height);
    let (fps, threads, rate) = (film.fps.to_string(), film.effort.threads.to_string(), RATE.to_string());
    let mut ffmpeg = Command::new("ffmpeg");
    ffmpeg.args(["-nostdin", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-video_size", &size, "-framerate", &fps, "-i", "pipe:0"]);
    if let Some(sound) = sound {
        ffmpeg.args(["-f", "f32le", "-ar", &rate, "-ac", "2", "-i"]).arg(sound).args(["-c:a", "aac", "-b:a", "160k"]);
    }
    // setparams only names the colours; the options for them could have ffmpeg convert the pictures. The preset was
    // measured (README.md, "The MP4"). Without a limit x264 starts a thread and a half per core of the machine, each
    // with pictures of its own in memory.
    ffmpeg.args(["-vf", "setparams=range=tv:colorspace=bt470bg:color_primaries=bt709:color_trc=iec61966-2-1"]);
    ffmpeg.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", &threads, "-movflags", "+faststart", "-f", "mp4"]).arg(out);
    let mut ffmpeg =
        ffmpeg.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("the MP4 is made with ffmpeg, which does not start: {e}"))?;
    let (mut stdin, mut stderr) = (ffmpeg.stdin.take().expect("piped"), ffmpeg.stderr.take().expect("piped"));
    let said = thread::spawn(move || {
        let mut said = vec![];
        let _ = stderr.read_to_end(&mut said);
        String::from_utf8_lossy(&said).trim().to_string()
    });
    let mut spent = 0.;
    // An MP4 has a picture per tick: every reader then finds the right one at any time.
    let mut hand_over = |d: Drawn| (0..d.hold).flat_map(|_| &d.picture.planes).try_for_each(|plane| stdin.write_all(plane));
    let fed = pictures.into_iter().try_for_each(|d| timed(&mut spent, || hand_over(d)));
    drop(stdin);
    let ended = timed(&mut spent, || ffmpeg.wait()).map_err(|e| format!("ffmpeg, for the MP4: {e}"))?;
    let said = said.join().unwrap_or_default();
    match fed {
        Ok(()) if ended.success() => Ok(spent),
        Err(e) if ended.success() => Err(format!("ffmpeg, for the MP4, stopped reading: {e}")),
        _ => Err(format!("ffmpeg, for the MP4, failed ({ended}): {said}")),
    }
}
