//! One picture in memory: 4:2:0 planes in video range, and the few things done to them.

/// Planes Y, U, V without padding; the colour planes have half the size, rounded up.
#[derive(Clone, Default, PartialEq)]
pub struct Picture {
    pub w: usize,
    pub h: usize,
    pub planes: [Vec<u8>; 3],
}

/// A place in a picture, in its pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// RGB as the video's Y, U, V (BT.601, video range), as ffmpeg makes them for these films.
pub fn yuv(r: f64, g: f64, b: f64) -> [f64; 3] {
    [16. + (65.481 * r + 128.553 * g + 24.966 * b) / 255., 128. + (-37.797 * r - 74.203 * g + 112. * b) / 255., 128. + (112. * r - 93.786 * g - 18.214 * b) / 255.]
}

impl Picture {
    pub fn filled(w: usize, h: usize, [r, g, b]: [u8; 3]) -> Self {
        let mut p = Picture::default();
        p.resize(w, h);
        for (plane, v) in p.planes.iter_mut().zip(yuv(r.into(), g.into(), b.into())) {
            plane.fill(v.round() as u8);
        }
        p
    }

    pub fn size(&self, plane: usize) -> (usize, usize) {
        if plane == 0 {
            (self.w, self.h)
        } else {
            (self.w.div_ceil(2), self.h.div_ceil(2))
        }
    }

    pub fn resize(&mut self, w: usize, h: usize) {
        (self.w, self.h) = (w, h);
        for k in 0..3 {
            let (w, h) = self.size(k);
            self.planes[k].resize(w * h, 0);
        }
    }

    /// The same picture with its right and lower edge at w x h: cut off, or its last pixels repeated.
    pub fn reframe(&mut self, w: usize, h: usize) {
        if (w, h) == (self.w, self.h) {
            return;
        }
        let old = std::mem::take(self);
        self.resize(w, h);
        for k in 0..3 {
            let ((ow, oh), (w, _)) = (old.size(k), self.size(k));
            for (y, row) in self.planes[k].chunks_mut(w).enumerate() {
                let from = &old.planes[k][y.min(oh - 1) * ow..][..ow];
                let both = w.min(ow);
                row[..both].copy_from_slice(&from[..both]);
                row[both..].fill(from[ow - 1]);
            }
        }
    }

    fn levels(&mut self, luma: impl Fn(f64) -> f64, colour: impl Fn(f64) -> f64) {
        for (k, plane) in self.planes.iter_mut().enumerate() {
            let table: [u8; 256] = std::array::from_fn(|i| if k == 0 { luma(i as f64) } else { colour(i as f64) }.round() as u8);
            plane.iter_mut().for_each(|v| *v = table[*v as usize]);
        }
    }
    /// A JPEG uses all levels 0..255, video 16..235 (colour 16..240).
    pub fn limit_range(&mut self) {
        self.levels(|v| 16. + v * 219. / 255., |v| 128. + (v - 128.) * 224. / 255.);
    }
    pub fn full_range(&mut self) {
        self.levels(|v| (v - 16.) * 255. / 219., |v| 128. + (v - 128.) * 255. / 224.);
    }

    /// Put the part `from` of `src` at (x, y), w x h large. x and y are even.
    pub fn place(&mut self, src: &Picture, from: Rect, (x, y, w, h): (usize, usize, usize, usize)) {
        let same = from == Rect { x: 0., y: 0., w: w as f64, h: h as f64 };
        for k in 0..3 {
            let (sw, sh) = src.size(k);
            let (dw, _) = self.size(k);
            let half = if k == 0 { 1 } else { 2 };
            let (x, y, w, h) = (x / half, y / half, w.div_ceil(half), h.div_ceil(half));
            let out = self.planes[k][y * dw..].chunks_mut(dw).take(h).map(|row| &mut row[x..x + w]);
            if same {
                out.zip(src.planes[k].chunks(sw)).for_each(|(o, i)| o.copy_from_slice(&i[..w]));
                continue;
            }
            let f = half as f64;
            let across = Weights::new(from.x / f, from.w / f, sw, w);
            let down = Weights::new(from.y / f, from.h / f, sh, h);
            scale(&src.planes[k], sw, &across, &down, out);
        }
    }

    /// About `width` pixels wide, by averaging: enough to tell whether a picture moved.
    pub fn small(&self, width: usize) -> Vec<u8> {
        let n = (self.w / width).max(1);
        let mut out = vec![];
        for k in 0..3 {
            let (w, h) = self.size(k);
            for rows in self.planes[k][..w * h].chunks_exact(w * n) {
                for x in 0..w / n {
                    let sum: u32 = rows.chunks_exact(w).flat_map(|r| &r[x * n..(x + 1) * n]).map(|v| *v as u32).sum();
                    out.push((sum / (n * n) as u32) as u8);
                }
            }
        }
        out
    }
}

/// For each output pixel the first input pixel it reads and its weights (Lanczos, 3 lobes; they
/// widen when the picture gets smaller).
struct Weights {
    taps: usize,
    first: Vec<usize>,
    weight: Vec<i16>,
}
const ONE: i32 = 1 << 14;

impl Weights {
    fn new(start: f64, length: f64, input: usize, output: usize) -> Self {
        let step = length / output as f64;
        let wide = step.max(1.);
        let taps = ((6. * wide).ceil() as usize + 1).min(input);
        let (mut first, mut weight) = (vec![], vec![]);
        for i in 0..output {
            let centre = start + (i as f64 + 0.5) * step - 0.5;
            let lo = ((centre - 3. * wide).ceil().max(0.) as usize).min(input - taps);
            let w: Vec<f64> = (lo..lo + taps).map(|p| lanczos((p as f64 - centre) / wide)).collect();
            let sum: f64 = w.iter().sum();
            let mut fixed: Vec<i32> = w.iter().map(|v| (v / sum * ONE as f64).round() as i32).collect();
            // The weights add up exactly, so a plain area keeps its colour.
            let rest = ONE - fixed.iter().sum::<i32>();
            let most = (0..taps).max_by_key(|j| fixed[*j]).unwrap_or(0);
            fixed[most] += rest;
            first.push(lo);
            weight.extend(fixed.iter().map(|v| *v as i16));
        }
        Weights { taps, first, weight }
    }
    fn of(&self, i: usize) -> (usize, &[i16]) {
        (self.first[i], &self.weight[i * self.taps..(i + 1) * self.taps])
    }
}

fn lanczos(x: f64) -> f64 {
    let sinc = |x: f64| if x.abs() < 1e-9 { 1. } else { (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x) };
    if x.abs() < 3. {
        sinc(x) * sinc(x / 3.)
    } else {
        0.
    }
}

/// Down first, a whole row at a time, then across; only one row is kept between the two.
fn scale<'a>(src: &[u8], sw: usize, across: &Weights, down: &Weights, out: impl Iterator<Item = &'a mut [u8]>) {
    let mut sums = vec![0i32; sw];
    let mut row = vec![0i16; sw];
    for (y, out) in out.enumerate() {
        let (first, weights) = down.of(y);
        sums.fill(1 << 7);
        for (j, w) in weights.iter().enumerate() {
            let line = &src[(first + j) * sw..(first + j + 1) * sw];
            for (s, v) in sums.iter_mut().zip(line) {
                *s += *v as i32 * *w as i32;
            }
        }
        // 6 bits below the point stay for the second step.
        for (r, s) in row.iter_mut().zip(&sums) {
            *r = (*s >> 8) as i16;
        }
        for (x, o) in out.iter_mut().enumerate() {
            let (first, weights) = across.of(x);
            let sum: i32 = row[first..first + across.taps].iter().zip(weights).map(|(v, w)| *v as i32 * *w as i32).sum();
            *o = ((sum + (1 << 19)) >> 20).clamp(0, 255) as u8;
        }
    }
}

/// How far two small pictures are apart: the mean difference of a level, 0..1.
pub fn difference(a: &[u8], b: &[u8]) -> f64 {
    let sum: u64 = a.iter().zip(b).map(|(a, b)| a.abs_diff(*b) as u64).sum();
    sum as f64 / a.len().max(1) as f64 / 256.
}

/// A transparent picture ready to be laid on a film at a fixed place.
pub struct Overlay {
    x: usize,
    y: usize,
    picture: Picture,
    /// How much of the overlay shows, for the picture and for its halved colour planes.
    alpha: [Vec<u8>; 2],
}

impl Overlay {
    /// `rgba` is w x h pixels, straight alpha.
    pub fn new(rgba: &[u8], w: usize, h: usize, (x, y): (i64, i64), opacity: f64) -> Self {
        // What lies left of or above the film is cut off here, the other sides in `lay_on`.
        let (off_x, off_y) = (((-x).max(0) as usize).min(w), ((-y).max(0) as usize).min(h));
        let (x, y, all_w, w, h) = (x.max(0) as usize, y.max(0) as usize, w, w - off_x, h - off_y);
        // Start on an even pixel: the colour planes have one value for two.
        let (left, top) = (x % 2, y % 2);
        let mut picture = Picture::default();
        picture.resize((w + left).next_multiple_of(2), (h + top).next_multiple_of(2));
        let (pw, cw) = (picture.w, picture.w / 2);
        let mut alpha = [vec![0u8; pw * picture.h], vec![0u8; cw * picture.h / 2]];
        let mut colour = vec![[0f64; 3]; cw * picture.h / 2]; // U and V weighted by alpha, alpha
        for (i, px) in rgba.as_chunks::<4>().0.iter().enumerate() {
            if i % all_w < off_x || i / all_w < off_y {
                continue;
            }
            let (px_x, px_y) = (i % all_w - off_x + left, i / all_w - off_y + top);
            let a = px[3] as f64 * opacity;
            let [y, u, v] = yuv(px[0].into(), px[1].into(), px[2].into());
            picture.planes[0][px_y * pw + px_x] = y.round() as u8;
            alpha[0][px_y * pw + px_x] = a.round() as u8;
            let c = &mut colour[px_y / 2 * cw + px_x / 2];
            *c = [c[0] + u * a, c[1] + v * a, c[2] + a];
        }
        for (i, [u, v, a]) in colour.into_iter().enumerate() {
            if a > 0. {
                picture.planes[1][i] = (u / a).round() as u8;
                picture.planes[2][i] = (v / a).round() as u8;
                alpha[1][i] = (a / 4.).round() as u8;
            }
        }
        Overlay { x: x - left, y: y - top, picture, alpha }
    }

    /// Lay it on `film`; what reaches past the edge is cut off.
    pub fn lay_on(&self, film: &mut Picture) {
        if self.picture.w == 0 || self.picture.h == 0 {
            return;
        }
        for k in 0..3 {
            let half = if k == 0 { 1 } else { 2 };
            let (fw, fh) = film.size(k);
            let (w, _) = self.picture.size(k);
            let (x, y) = (self.x / half, self.y / half);
            if x >= fw || y >= fh {
                continue;
            }
            let shown = w.min(fw - x);
            let rows = film.planes[k][y * fw..].chunks_mut(fw);
            let own = self.picture.planes[k].chunks(w).zip(self.alpha[(k > 0) as usize].chunks(w));
            for (film, (own, alpha)) in rows.zip(own) {
                for ((f, o), a) in film[x..x + shown].iter_mut().zip(own).zip(alpha) {
                    let a = *a as u32;
                    *f = ((*f as u32 * (255 - a) + *o as u32 * a + 127) / 255) as u8;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const GREEN: [u8; 3] = [6, 37, 28];

    #[test]
    fn a_plain_picture_keeps_its_colour_at_any_size() {
        let src = Picture::filled(40, 30, GREEN);
        let mut film = Picture::filled(64, 64, [255, 255, 255]);
        film.place(&src, Rect { x: 1.3, y: 0.7, w: 35., h: 28. }, (0, 0, 64, 64));
        assert!(film == Picture::filled(64, 64, GREEN));
    }

    #[test]
    fn a_smaller_copy_keeps_an_edge_where_it_was() {
        let mut src = Picture::filled(80, 8, [0, 0, 0]);
        src.planes[0].chunks_mut(80).for_each(|r| r[40..].fill(235));
        let mut film = Picture::filled(40, 4, [0, 0, 0]);
        film.place(&src, Rect { x: 0., y: 0., w: 80., h: 8. }, (0, 0, 40, 4));
        let row = &film.planes[0][..40];
        assert!(row[..17].iter().all(|v| v.abs_diff(16) < 9), "{row:?}");
        assert!(row[23..].iter().all(|v| v.abs_diff(235) < 9), "{row:?}");
        assert!(row[19] < 126 && row[20] > 126, "{row:?}");
    }

    #[test]
    fn range_goes_there_and_back() {
        let mut p = Picture::filled(2, 2, [0, 0, 0]);
        p.planes = [vec![0, 255, 128, 64], vec![255], vec![0]];
        let before = p.clone();
        p.limit_range();
        assert_eq!((p.planes[0][0], p.planes[0][1], p.planes[1][0], p.planes[2][0]), (16, 235, 240, 16));
        p.full_range();
        assert!(p.planes.iter().flatten().zip(before.planes.iter().flatten()).all(|(a, b)| a.abs_diff(*b) <= 1));
    }

    #[test]
    fn an_overlay_covers_only_its_place_and_mixes_by_its_alpha() {
        let mut film = Picture::filled(8, 8, [0, 0, 0]);
        // One white pixel fully there, one half, at an odd place.
        Overlay::new(&[255, 255, 255, 255, 255, 255, 255, 128], 2, 1, (3, 3), 1.).lay_on(&mut film);
        let at = |x: usize, y: usize| film.planes[0][y * 8 + x];
        assert_eq!((at(3, 3), at(4, 3), at(2, 3), at(5, 3), at(3, 2)), (235, 126, 16, 16, 16));
        assert_eq!(film.planes[1], vec![128; 16]);
    }

    #[test]
    fn an_overlay_past_the_edge_is_cut_off() {
        let mut film = Picture::filled(8, 8, [0, 0, 0]);
        Overlay::new(&[255; 4 * 16], 4, 4, (6, 6), 1.).lay_on(&mut film);
        assert_eq!(film.planes[0].iter().filter(|v| **v == 235).count(), 4);
        Overlay::new(&[255; 4 * 16], 4, 4, (60, 60), 1.).lay_on(&mut film);
    }

    #[test]
    fn small_pictures_tell_movement_from_none() {
        let a = Picture::filled(96, 54, GREEN);
        let mut b = a.clone();
        assert_eq!(difference(&a.small(48), &b.small(48)), 0.);
        b.planes[0][..96 * 20].fill(200);
        assert!(difference(&a.small(48), &b.small(48)) > 0.003);
    }

    #[test]
    fn an_overlay_that_starts_outside_shows_the_rest() {
        let mut film = Picture::filled(16, 16, GREEN);
        let plain = film.clone();
        // Black, black, white, white: two columns are left of the film.
        let row = [[0, 0, 0, 255], [0, 0, 0, 255], [255; 4], [255; 4]].concat();
        Overlay::new(&row.repeat(4), 4, 4, (-2, -3), 1.).lay_on(&mut film);
        assert!(film.planes[0][..2].iter().all(|v| *v > 200));
        assert_eq!(film.planes[0][2..], plain.planes[0][2..]);
        Overlay::new(&row.repeat(4), 4, 4, (-4, 0), 1.).lay_on(&mut film);
        assert_eq!(film.planes[0][2..], plain.planes[0][2..]);
    }
}
