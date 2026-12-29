import React, {useEffect, useRef, useState} from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import styles from './styles.module.css';

// HomeVideo plays a short, silent loop of a film by itself, and swaps to the
// full narrated film when the reader asks for it. Browsers only allow sound
// after a click, a tap or a key press, so hovering shows the offer and the
// click starts the film.
//
// The loop is its own small file without an audio track; the narrated film is
// not requested until it is wanted. The loop stays still for readers who ask
// for less motion or less data, stops while it is off screen, and can always
// be paused.
export default function HomeVideo({loop, loopPoster, src, length, label}) {
  const loopUrl = useBaseUrl(loop);
  const posterUrl = useBaseUrl(loopPoster);
  const filmUrl = useBaseUrl(src);
  const preview = useRef(null);
  const film = useRef(null);
  const [watching, setWatching] = useState(false);
  const [paused, setPaused] = useState(true);
  const wanted = useRef(false);

  useEffect(() => {
    const v = preview.current;
    if (watching || !v) return undefined;
    // React does not write `muted` into server-rendered HTML, and an unmuted
    // video may not start by itself.
    v.muted = true;
    wanted.current =
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !navigator.connection?.saveData;
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) v.pause();
      else if (wanted.current) v.play().catch(() => {});
    }, {threshold: 0.25});
    seen.observe(v);
    return () => seen.disconnect();
  }, [watching]);

  useEffect(() => {
    if (!watching) return;
    film.current.focus();
    film.current.play().catch(() => {});
  }, [watching]);

  if (watching) {
    return (
      <video
        ref={film}
        className={styles.video}
        controls
        playsInline
        poster={posterUrl}
        src={filmUrl}
        aria-label={label}
      />
    );
  }

  const toggle = () => {
    const v = preview.current;
    wanted.current = v.paused;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  return (
    <div className={styles.root}>
      <div className={styles.stage}>
        <video
          ref={preview}
          className={styles.video}
          loop
          muted
          playsInline
          preload="none"
          poster={posterUrl}
          src={loopUrl}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          aria-label={label}
        />
        {/* The whole picture is a click target; the labelled button below is
            the one for keyboards and screen readers. */}
        <div className={styles.offer} onClick={() => setWatching(true)} aria-hidden="true">
          <span className={styles.offerLabel}>▶ Watch with sound</span>
        </div>
      </div>
      <div className={styles.bar}>
        <button type="button" className="button button--primary" onClick={() => setWatching(true)}>
          Watch with sound ({length})
        </button>
        <button type="button" className="button button--secondary" onClick={toggle}>
          {paused ? 'Play silent preview' : 'Pause preview'}
        </button>
      </div>
    </div>
  );
}
