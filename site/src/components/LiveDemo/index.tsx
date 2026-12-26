import React from 'react';
import styles from './styles.module.css';
import useBaseUrl from '@docusaurus/useBaseUrl';

type Props = {demo: string; title: string; children: React.ReactNode};

/** A way into one of the live demos under static/live. */
export default function LiveDemo({demo, title, children}: Props): React.JSX.Element {
  return (
    <aside className={styles.live}>
      <div>
        <strong>{title}</strong>
        <div>{children}</div>
      </div>
      <a className="button button--primary" href={useBaseUrl('/live/' + demo)}>Try it live</a>
    </aside>
  );
}
