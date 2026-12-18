// jsdom implements CSSKeyframesRule but has no animation clock.
export function clockFor(win, el) {
  const animations = new Map();
  el.getAnimations = () => {
    const name = win.getComputedStyle(el).animationName;
    if (!animations.has(name)) animations.set(name, {
      animationName: name, currentTime: 380, playbackRate: 0.5, playState: 'running',
      pause() { this.playState = 'paused'; },
      play() { this.playState = 'running'; },
      effect: { getComputedTiming: () => ({ duration: 2000 }), updateTiming() {}, getKeyframes: () => [] },
    });
    return [animations.get(name)];
  };
  return el.getAnimations()[0];
}
