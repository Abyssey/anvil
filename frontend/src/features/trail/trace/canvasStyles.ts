/** Imperative SVG stage stylesheet (light-dark CSS vars without fill transitions on .at-card-box). */

const TRAIL_STAGE_STYLE_ID = "agent-trail-stage-styles";

const TRAIL_STAGE_CSS = `
.at-stage {
  position: relative; width: 100%; height: 100%; min-height: 320px; overflow: hidden; border-radius: 12px;
  background: light-dark(#f8fafc, #0b0e14); border: 1px solid light-dark(#d8dee4, #222730);
  user-select: none; touch-action: none; font-family: var(--font-family-body, system-ui, -apple-system, sans-serif);
}
.at-grid-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.at-grid-dot { fill: light-dark(rgba(15, 23, 42, 0.12), rgba(255, 255, 255, 0.1)); }
.at-viewport { position: relative; width: 100%; height: 100%; cursor: grab; outline: none; }
.at-viewport.at-dragging { cursor: grabbing; }
.at-world-svg { display: block; width: 100%; height: 100%; }
.at-region-box {
  fill: light-dark(rgba(255, 255, 255, 0.78), rgba(16, 19, 26, 0.62));
  stroke: light-dark(rgba(15, 23, 42, 0.1), rgba(255, 255, 255, 0.08)); stroke-width: 1.25;
}
.at-region-box.at-live { stroke: rgba(233, 162, 59, 0.45); }
.at-region-label {
  fill: light-dark(#64748b, #8b949e);
  font: 600 12px/16px var(--font-family-body, system-ui, sans-serif);
}
.at-card { cursor: pointer; }
.at-card:focus-visible .at-card-box { stroke: light-dark(#0969da, #58a6ff); stroke-width: 2; }
.at-card-box {
  fill: light-dark(#ffffff, #141821); stroke: light-dark(#d0d7de, #2c3340);
  stroke-width: 1.5;
}
.at-card:hover .at-card-box { fill: light-dark(#f6f8fa, #191f2b); stroke: light-dark(#afb8c1, #465063); }
.at-card.at-selected .at-card-box { stroke: light-dark(#0969da, #58a6ff); stroke-width: 2; }
.at-card.at-done .at-card-box { stroke: light-dark(rgba(26, 127, 55, 0.42), rgba(86, 211, 100, 0.36)); }
.at-card.at-active .at-card-box { fill: light-dark(#fffdf6, #1c1811); stroke: light-dark(#bf8700, #e9a23b); stroke-width: 1.85; }
.at-card.at-blocked .at-card-box { fill: light-dark(#fff8f8, #1f1316); stroke: light-dark(#cf222e, #f85149); stroke-width: 1.75; }
.at-port, .at-bar-fill, .at-mm-node { fill: light-dark(#94a3b8, #484f58); }
.at-bar-bg { fill: light-dark(#eaeef2, #252b36); }
.at-card.at-active .at-port, .at-card.at-active .at-bar-fill, .at-mm-node.at-active { fill: light-dark(#bf8700, #e9a23b); }
.at-card.at-done .at-port, .at-card.at-done .at-bar-fill, .at-mm-node.at-done { fill: light-dark(#1a7f37, #56d364); }
.at-card.at-blocked .at-port, .at-card.at-blocked .at-bar-fill, .at-mm-node.at-blocked { fill: light-dark(#cf222e, #f85149); }
.at-title { fill: light-dark(#1f2328, #f0f6fc); font: 600 13.5px/18px var(--font-family-body, system-ui, sans-serif); }
.at-meta { fill: light-dark(#57606a, #9ea7b3); font: 400 11.5px/16px var(--font-family-body, system-ui, sans-serif); }
.at-action {
  fill: light-dark(#475569, #8b949e);
  font: 500 11px/14px var(--font-family-body, system-ui, sans-serif);
}
.at-toggle-hit { cursor: pointer; }
.at-toggle-hit:hover .at-action { fill: light-dark(#0969da, #58a6ff); }
.at-active-word { fill: light-dark(#9a6700, #e9a23b); font: 600 11px/14px var(--font-family-body, system-ui, sans-serif); font-variant-numeric: tabular-nums; }
.at-hot-files { fill: light-dark(#9a6700, #e9a23b); font: 500 10.5px/14px var(--font-family-code, ui-monospace, monospace); }
.at-footer-hint { fill: light-dark(#6e7781, #7d8590); font: 400 10.5px/14px var(--font-family-code, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
.at-status-done-bg { fill: light-dark(rgba(26, 127, 55, 0.14), rgba(86, 211, 100, 0.18)); }
.at-status-done-stroke {
  stroke: light-dark(#1a7f37, #56d364); fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
}
.at-status-blocked-bg, .at-task-pill.at-blocked { fill: light-dark(rgba(207, 34, 46, 0.14), rgba(248, 81, 73, 0.2)); }
.at-status-blocked-text { fill: light-dark(#cf222e, #f85149); font: 700 12px/14px var(--font-family-code, monospace); }
.at-obs-track { fill: none; stroke: light-dark(#d8dee4, #2d333d); stroke-width: 2; }
.at-obs-ring {
  fill: none; stroke: light-dark(#bf8700, #e9a23b); stroke-width: 2.25; stroke-linecap: round;
  stroke-dasharray: 22 48; transform-box: fill-box; transform-origin: center; animation: at-spin 1.15s linear infinite;
}
.at-edge { fill: none; stroke-width: 1.65; stroke-linecap: round; }
.at-edge-need { stroke: light-dark(rgba(15, 23, 42, 0.24), rgba(255, 255, 255, 0.22)); }
.at-edge-done { stroke: light-dark(rgba(26, 127, 55, 0.55), rgba(86, 211, 100, 0.5)); }
.at-edge-active { stroke: light-dark(#bf8700, #e9a23b); stroke-width: 2; stroke-dasharray: 7 6; animation: at-dash 1.2s linear infinite; }
.at-edge-blocked { stroke: light-dark(#cf222e, #f85149); stroke-dasharray: 5 4; }
.at-edge-link { stroke: light-dark(rgba(15, 23, 42, 0.18), rgba(255, 255, 255, 0.16)); stroke-dasharray: 4 4; }
.at-detail-tether { fill: none; stroke: light-dark(#afb8c1, #3b4351); stroke-width: 1.5; stroke-dasharray: 3 3; }
.at-detail-card { fill: light-dark(#f6f8fa, #11141b); stroke: light-dark(#d0d7de, #282e39); stroke-width: 1.25; }
.at-task-row-bg { fill: light-dark(#ffffff, #171b24); stroke: light-dark(#e2e8f0, #232934); stroke-width: 1; }
.at-task-row.at-clickable { cursor: pointer; }
.at-task-row.at-clickable:hover .at-task-row-bg,
.at-task-row.at-clickable:focus-visible .at-task-row-bg { fill: light-dark(#eef2ff, #1e2432); stroke: light-dark(#0969da, #58a6ff); }
.at-task-row.at-selected .at-task-row-bg { fill: light-dark(#e0f2fe, #1d2b3f); stroke: light-dark(#0969da, #58a6ff); stroke-width: 1.5; }
.at-task-title { fill: light-dark(#1f2328, #e6edf3); font: 500 11.5px/16px var(--font-family-code, ui-monospace, monospace); }
.at-task-pill { fill: light-dark(#eaeef2, #222834); }
.at-task-pill.at-diff { fill: light-dark(rgba(9, 105, 218, 0.12), rgba(88, 166, 255, 0.18)); }
.at-task-pill-text { fill: light-dark(#475569, #a5b4fc); font: 600 10px/12px var(--font-family-code, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
.at-hud-dock { position: absolute; left: 12px; bottom: 12px; z-index: 3; }
.at-minimap {
  position: absolute; right: 12px; bottom: 12px; z-index: 2; border-radius: 10px;
  border: 1px solid light-dark(#d0d7de, #2d333d);
  background: light-dark(rgba(255, 255, 255, 0.94), rgba(20, 23, 31, 0.94));
  box-shadow: 0 8px 20px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.4)); cursor: pointer;
}
.at-minimap svg { display: block; }
.at-mm-view { fill: none; stroke: light-dark(#0f172a, #e6edf3); stroke-width: 1.25; opacity: 0.75; }
@keyframes at-spin { to { transform: rotate(360deg); } }
@keyframes at-dash { to { stroke-dashoffset: -26; } }
@media (prefers-reduced-motion: reduce) { .at-obs-ring, .at-edge-active { animation: none; } }
`;

export function ensureTrailStageStyles(): void {
  if (typeof document === "undefined" || document.getElementById(TRAIL_STAGE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = TRAIL_STAGE_STYLE_ID;
  style.textContent = TRAIL_STAGE_CSS;
  document.head.appendChild(style);
}
