import React from 'react';
import Link from '@docusaurus/Link';
import styles from './styles.module.css';

const SOURCE = 'https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/';

/**
 * The aside at the end of a demo page: the film above was itself made with
 * agnt. The first paragraph is the same on every page, so a reader who lands
 * on any one of them learns that recording films is something agnt does.
 * Children say what this film shows for real and what was staged.
 *
 * `demo` is the directory name under site/screenshots/demos.
 */
export default function MadeWithAgnt({demo, children}) {
  return (
    <aside className={styles.aside} aria-labelledby="made-with-agnt">
      <svg className={styles.icon} viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="4">
        <path d="M4 14V4h10M34 4h10v10M44 34v10H34M14 44H4V34" />
        <path d="M19 16v16l14-8z" fill="currentColor" stroke="none" />
      </svg>
      <div className={styles.body}>
        <p className={styles.title} id="made-with-agnt">agnt made this film too</p>
        <p>
          agnt&apos;s open source repository includes a demo engine that records
          narrated films of your running app. Your AI writes a short script;
          the engine plays it in a real browser through agnt&apos;s proxy, adds
          voice, captions and cards, and stops if pacing is off. It made this
          film and every film on this site.
        </p>
        {children && <div className={styles.film}>{children}</div>}
        <p className={styles.links}>
          <Link to="/demos/video-builder">Make one for your own app</Link>
          <Link to={SOURCE + demo}>See this film&apos;s script</Link>
        </p>
      </div>
    </aside>
  );
}
