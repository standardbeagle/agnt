// The three C libraries behind a few calls: a JPEG becomes planes and back, VP8 and VP9 packets
// become planes, planes become VP9 packets, sound becomes Opus packets. Planes are 4:2:0 without padding between the rows.
#include <opus/opus.h>
#include <stdlib.h>
#include <string.h>
#include <turbojpeg.h>
#include <vpx/vp8cx.h>
#include <vpx/vp8dx.h>
#include <vpx/vpx_decoder.h>
#include <vpx/vpx_encoder.h>

static void say(char *err, const char *why) { strncpy(err, why ? why : "unknown error", 255); err[255] = 0; }

// --- JPEG ---
int jpeg_size(const unsigned char *p, unsigned long n, int *w, int *h) {
  int sub, space;
  tjhandle t = tjInitDecompress();
  if (!t) return 1;
  int r = tjDecompressHeader3(t, p, n, w, h, &sub, &space);
  tjDestroy(t);
  return r ? 1 : sub == TJSAMP_420 ? 0 : 2;
}

// The library fills (and reads) planes of whole colour samples: a row or column more than an odd
// picture has. Nonzero when the planes, `room` bytes each, are too small for that.
static int jpeg_lacks_room(int w, int h, const int stride[3], const size_t room[3], char *err) {
  for (int k = 0; k < 3; k++) {
    unsigned long need = tjPlaneSizeYUV(k, w, stride[k], h, TJSAMP_420);
    if (need == (unsigned long)-1 || need > room[k]) { say(err, "a picture's memory is too small for it"); return 1; }
  }
  return 0;
}

// Decode to w x h: the picture's own size, or one the decoder can scale to (n/8 of it).
// A warning is a failure too: the library fills what is missing of a half-written picture with grey.
int jpeg_read(const unsigned char *p, unsigned long n, int w, int h, unsigned char *planes[3], const size_t room[3], char *err) {
  int half = (w + 1) / 2, stride[3] = {2 * half, half, half};
  if (jpeg_lacks_room(w, h, stride, room, err)) return 1;
  tjhandle t = tjInitDecompress();
  if (!t) { say(err, "out of memory"); return 1; }
  int r = tjDecompressToYUVPlanes(t, p, n, planes, w, stride, h, 0);
  if (r) say(err, tjGetErrorStr2(t));
  tjDestroy(t);
  return r;
}

// The caller frees *out with jpeg_free.
int jpeg_write(const unsigned char *planes[3], const size_t room[3], int w, int h, int quality, unsigned char **out, unsigned long *n, char *err) {
  int half = (w + 1) / 2, stride[3] = {2 * half, half, half};
  if (jpeg_lacks_room(w, h, stride, room, err)) return 1;
  tjhandle t = tjInitCompress();
  if (!t) { say(err, "out of memory"); return 1; }
  *out = 0; *n = 0;
  int r = tjCompressFromYUVPlanes(t, planes, w, stride, h, TJSAMP_420, out, n, quality, 0);
  if (r) say(err, tjGetErrorStr2(t));
  tjDestroy(t);
  return r;
}
void jpeg_free(unsigned char *p) { tjFree(p); }

// --- VP8 / VP9 in ---
typedef struct { vpx_codec_ctx_t c; vpx_image_t *img; } Decoder;

Decoder *decoder_open(int vp9) {
  Decoder *d = calloc(1, sizeof *d);
  vpx_codec_dec_cfg_t cfg = {1, 0, 0};
  if (d && vpx_codec_dec_init(&d->c, vp9 ? vpx_codec_vp9_dx() : vpx_codec_vp8_dx(), &cfg, 0)) { free(d); return 0; }
  return d;
}

// 0: a picture is ready (its size in w, h), 1: failed, 2: nothing to show yet.
int decoder_packet(Decoder *d, const unsigned char *p, unsigned int n, int *w, int *h, int *full, char *err) {
  if (vpx_codec_decode(&d->c, p, n, 0, 0)) { say(err, vpx_codec_error(&d->c)); return 1; }
  vpx_codec_iter_t it = 0;
  vpx_image_t *i, *last = 0;
  while ((i = vpx_codec_get_frame(&d->c, &it))) last = i;
  if (!last) return 2;
  if (last->fmt != VPX_IMG_FMT_I420) { say(err, "only 8-bit 4:2:0 video is supported"); return 1; }
  // VP8 and most recorders say nothing and mean BT.601, like the JPEG pictures.
  if (last->cs != VPX_CS_UNKNOWN && last->cs != VPX_CS_BT_601 && last->cs != VPX_CS_SMPTE_170) {
    say(err, "only video with BT.601 colours is supported");
    return 1;
  }
  d->img = last;
  *w = last->d_w; *h = last->d_h; *full = last->range == VPX_CR_FULL_RANGE;
  return 0;
}

void decoder_copy(Decoder *d, unsigned char *planes[3]) {
  for (int k = 0; k < 3; k++) {
    int w = k ? (d->img->d_w + 1) / 2 : d->img->d_w, h = k ? (d->img->d_h + 1) / 2 : d->img->d_h;
    for (int y = 0; y < h; y++) memcpy(planes[k] + (size_t)y * w, d->img->planes[k] + (ptrdiff_t)y * d->img->stride[k], w);
  }
}
void decoder_close(Decoder *d) { vpx_codec_destroy(&d->c); free(d); }

// --- VP9 out ---
typedef struct { vpx_codec_ctx_t c; vpx_codec_iter_t it; vpx_image_t img; int realtime; } Encoder;

Encoder *encoder_open(int w, int h, int fps, int crf, int cpu, int realtime, int threads, char *err) {
  Encoder *e = calloc(1, sizeof *e);
  vpx_codec_enc_cfg_t c;
  if (!e || vpx_codec_enc_config_default(vpx_codec_vp9_cx(), &c, 0)) { say(err, "out of memory"); free(e); return 0; }
  c.g_w = w; c.g_h = h; c.g_timebase.num = 1; c.g_timebase.den = fps; c.g_threads = threads;
  c.g_lag_in_frames = 0;  // looking ahead costs a whole picture of memory for each
  c.rc_end_usage = VPX_Q; c.rc_target_bitrate = 0; c.kf_max_dist = 100000;
  if (vpx_codec_enc_init(&e->c, vpx_codec_vp9_cx(), &c, 0)) { say(err, vpx_codec_error(&e->c)); free(e); return 0; }
  int tiles = 0;
  while ((2 << tiles) <= threads && (w >> (tiles + 1)) >= 256) tiles++;
  e->realtime = realtime;
  // The colours are those of picture.rs; webm.rs says the same in the container.
  if (vpx_codec_control(&e->c, VP8E_SET_CPUUSED, cpu) || vpx_codec_control(&e->c, VP8E_SET_CQ_LEVEL, crf) ||
      vpx_codec_control(&e->c, VP9E_SET_ROW_MT, 1) || vpx_codec_control(&e->c, VP9E_SET_TILE_COLUMNS, tiles) ||
      vpx_codec_control(&e->c, VP9E_SET_COLOR_SPACE, VPX_CS_BT_601) ||
      vpx_codec_control(&e->c, VP9E_SET_COLOR_RANGE, VPX_CR_STUDIO_RANGE)) {
    const char *more = vpx_codec_error_detail(&e->c);
    say(err, more ? more : vpx_codec_error(&e->c));
    vpx_codec_destroy(&e->c);
    free(e);
    return 0;
  }
  return e;
}

// Without planes: the film has ended; call until encoder_packet gives nothing.
int encoder_picture(Encoder *e, unsigned char *planes[3], int w, int h, long long at, int key, char *err) {
  if (planes) {
    vpx_img_wrap(&e->img, VPX_IMG_FMT_I420, w, h, 1, planes[0]);
    for (int k = 0; k < 3; k++) { e->img.planes[k] = planes[k]; e->img.stride[k] = k ? (w + 1) / 2 : w; }
  }
  e->it = 0;
  // Every picture is called one tick long, however long it stays: after a long one the encoder
  // takes the next for a new scene and makes it a whole picture. Players go by the start times.
  if (vpx_codec_encode(&e->c, planes ? &e->img : 0, at, 1, key ? VPX_EFLAG_FORCE_KF : 0,
                       e->realtime ? VPX_DL_REALTIME : VPX_DL_GOOD_QUALITY)) {
    say(err, vpx_codec_error(&e->c));
    return 1;
  }
  return 0;
}

int encoder_packet(Encoder *e, const unsigned char **p, size_t *n, long long *at, int *key) {
  const vpx_codec_cx_pkt_t *k;
  while ((k = vpx_codec_get_cx_data(&e->c, &e->it)))
    if (k->kind == VPX_CODEC_CX_FRAME_PKT) {
      *p = k->data.frame.buf; *n = k->data.frame.sz; *at = k->data.frame.pts;
      *key = (k->data.frame.flags & VPX_FRAME_IS_KEY) != 0;
      return 1;
    }
  return 0;
}
void encoder_close(Encoder *e) { vpx_codec_destroy(&e->c); free(e); }

// --- Opus out: stereo at 48 kHz ---
// `lead`: samples the encoder puts before the first one it is given.
OpusEncoder *sound_encoder_open(int bitrate, int *lead, char *err) {
  int r;
  OpusEncoder *e = opus_encoder_create(48000, 2, OPUS_APPLICATION_AUDIO, &r);
  if (!e) { say(err, opus_strerror(r)); return 0; }
  if ((r = opus_encoder_ctl(e, OPUS_SET_BITRATE(bitrate))) || (r = opus_encoder_ctl(e, OPUS_SET_COMPLEXITY(10))) ||
      (r = opus_encoder_ctl(e, OPUS_GET_LOOKAHEAD(lead)))) {
    say(err, opus_strerror(r));
    opus_encoder_destroy(e);
    return 0;
  }
  return e;
}

// The size of the packet, or -1.
int sound_encoder_packet(OpusEncoder *e, const float *samples, int n, unsigned char *out, int room, char *err) {
  int r = opus_encode_float(e, samples, n, out, room);
  if (r < 0) { say(err, opus_strerror(r)); return -1; }
  return r;
}
void sound_encoder_close(OpusEncoder *e) { opus_encoder_destroy(e); }
