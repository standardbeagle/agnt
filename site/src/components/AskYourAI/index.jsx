import React, {useEffect, useId, useRef, useState} from 'react';
import {REVIEW, INSTALL, TOOLS, commandFor} from './prompt.mjs';
import styles from './styles.module.css';

// A block of text with a copy button that is always in view: copying it is the
// one thing the reader is here to do.
function CopyBox({text, button}) {
  const pre = useRef(null);
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [text]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setNote('Copied');
    } catch {
      window.getSelection().selectAllChildren(pre.current);
      setNote('Selected: press Ctrl+C or ⌘C to copy');
    }
  };
  return (
    <div className={styles.box}>
      <pre ref={pre}>{text}</pre>
      <div className={styles.bar}>
        <button type="button" className="button button--primary" onClick={copy}>{button}</button>
        <span role="status">{note}</span>
      </div>
    </div>
  );
}

// The two ways to have your AI look at your project before you install anything:
// paste the prompt where you already work, or run it once from a terminal.
export function PastePrompt() {
  return <CopyBox text={REVIEW} button="Copy the prompt" />;
}

export function InstallPrompt() {
  return <CopyBox text={INSTALL} button="Copy the setup prompt" />;
}

export function RunPrompt() {
  const id = useId();
  const [tool, setTool] = useState(TOOLS[0]);
  return (
    <div>
      <div className={styles.pick}>
        <label htmlFor={id}>Your AI coding tool</label>
        <select
          id={id}
          value={tool.id}
          onChange={(e) => setTool(TOOLS.find((t) => t.id === e.target.value))}>
          {TOOLS.map((t) => (
            <option key={t.id} value={t.id}>{`${t.name} (${t.command})`}</option>
          ))}
        </select>
      </div>
      <CopyBox text={commandFor(tool)} button="Copy the command" />
    </div>
  );
}
