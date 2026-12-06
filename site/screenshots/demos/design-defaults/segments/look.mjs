// Editorial inserts for the design films (screen-space, never product UI).
//   ghost(d, src, crop, place, label)  shows a region of a snapshot (e.g. a
//     render of the AI's refused proposal) as a dashed, labelled tile.
//   refuseGhost(d, text)  desaturates it and stamps it; unghost(d) removes it.
export async function ghost(d, src, crop, place, label) {
  await d.stage();
  await d.page.evaluate(([src, crop, place, label]) => {
    const z = (window.__agntStage && window.__agntStage.z) || 1;
    document.getElementById('__ws_ghost')?.remove();
    const s = place.w / crop.width;
    const wrap = document.createElement('div');
    wrap.id = '__ws_ghost';
    wrap.style.cssText = `position:fixed;left:${place.x / z}px;top:${place.y / z}px;width:${place.w / z}px;z-index:2147483645;` +
      'pointer-events:none;opacity:0;transform:translateY(18px) scale(.96);transition:opacity .35s,transform .5s cubic-bezier(.2,1.2,.4,1),filter .6s;' +
      'font-family:"Noto Sans","Segoe UI",system-ui,sans-serif;';
    const tag = document.createElement('div');
    tag.textContent = label;
    tag.style.cssText = `color:#fde68a;font:800 ${26 / z}px/1.2 inherit;font-family:inherit;margin-bottom:${10 / z}px;letter-spacing:.01em;`;
    const frame = document.createElement('div');
    frame.style.cssText = `position:relative;width:${place.w / z}px;height:${(crop.height * s) / z}px;overflow:hidden;` +
      `border:${3 / z}px dashed #f472b6;border-radius:${18 / z}px;box-shadow:0 30px 80px rgba(0,0,0,.6);background:#111;`;
    const im = document.createElement('img');
    im.src = src;
    im.style.cssText = `position:absolute;left:${(-crop.x * s) / z}px;top:${(-crop.y * s) / z}px;width:${(1920 * s) / z}px;max-width:none;`;
    const stamp = document.createElement('div');
    stamp.id = '__ws_ghost_stamp';
    stamp.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .3s;';
    frame.appendChild(im); frame.appendChild(stamp);
    wrap.appendChild(tag); wrap.appendChild(frame);
    document.documentElement.appendChild(wrap);
    requestAnimationFrame(() => { wrap.style.opacity = '1'; wrap.style.transform = 'none'; });
  }, [src, crop, place, label]);
}

export async function refuseGhost(d, text) {
  await d.page.evaluate((text) => {
    const z = (window.__agntStage && window.__agntStage.z) || 1;
    const w = document.getElementById('__ws_ghost');
    if (!w) return;
    w.querySelector('img').style.cssText += ';filter:grayscale(1) brightness(.45);transition:filter .5s;';
    w.firstChild.style.color = '#f87171';
    const st = document.getElementById('__ws_ghost_stamp');
    st.innerHTML = '';
    const b = document.createElement('div');
    b.textContent = text;
    b.style.cssText = `border:${3 / z}px solid #f87171;color:#f87171;background:#0f1117e6;border-radius:${12 / z}px;` +
      `padding:${10 / z}px ${22 / z}px;font:800 ${30 / z}px/1.1 "Noto Sans","Segoe UI",system-ui,sans-serif;transform:rotate(-4deg);`;
    st.appendChild(b);
    st.style.opacity = '1';
    b.animate([{transform: 'rotate(-4deg) scale(1.5)', opacity: 0}, {transform: 'rotate(-4deg) scale(1)', opacity: 1}], {duration: 260, easing: 'ease-out'});
  }, text);
}

export async function unghost(d) {
  await d.page.evaluate(() => {
    const w = document.getElementById('__ws_ghost');
    if (!w) return;
    w.style.opacity = '0'; w.style.transform = 'translateY(12px) scale(.96)';
    setTimeout(() => w.remove(), 400);
  });
}
