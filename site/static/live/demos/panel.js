// The steps' way into agnt's own panel, which floats over the sample app.
export function agnt(ctx) {
  const w = ctx.shell();
  if (!w || !w.__devtool_indicator) throw new Error('the page is still loading. Try again in a second.');
  return { ui: w.__devtool_indicator, internal: w.__devtool_indicator_internal };
}

export function openTab(ctx, tab) {
  const { ui } = agnt(ctx);
  ui.togglePanel(true);
  ui.switchTab(tab);
}
