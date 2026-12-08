/**
 * Stylesheet for the MCP Apps cards. Host theme variables win when the host provides them; the fallbacks
 * below are a validated chart palette with separate light and dark steps.
 */
export const WIDGET_CSS = `
:root {
  color-scheme: light;
  --fb-bg: #ffffff;
  --fb-bg-2: #f6f6f6;
  --fb-ink: #191919;
  --fb-ink-2: #666666;
  --fb-ink-3: #8a8a8a;
  --fb-line: #e7e7e7;
  --fb-axis: #c2c2c2;
  --s1: #257de0;
  --s2: #f47230;
  --s3: #00b894;
  --s7: #6a4ce2;
  --deep: #1757ac;
  --light: #84b9f3;
  --rem: #6a4ce2;
  --awake: #f47230;
  --wash: rgba(37, 125, 224, 0.1);
  --good: #0aac23;
  --good-ink: #006c10;
  --warn: #fbb315;
  --warn-ink: #8a5a00;
  --serious: #f18a59;
  --critical: #dc3c3d;
  --bad-ink: #b42324;
  --skeleton: #efefef;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --fb-bg: #191919;
  --fb-bg-2: #222222;
  --fb-ink: #efefef;
  --fb-ink-2: #9c9c9c;
  --fb-ink-3: #7a7a7a;
  --fb-line: #303030;
  --fb-axis: #474747;
  --s1: #338ced;
  --s2: #e76624;
  --s3: #00a888;
  --s7: #9887ef;
  --deep: #1757ac;
  --light: #84b9f3;
  --rem: #9887ef;
  --awake: #e76624;
  --wash: rgba(51, 140, 237, 0.14);
  --good: #0aac23;
  --good-ink: #53c556;
  --warn: #fbb315;
  --warn-ink: #fbb315;
  --serious: #f18a59;
  --critical: #dc3c3d;
  --bad-ink: #f07a7b;
  --skeleton: #2a2a2a;
}
:root {
  --bg: var(--color-background-primary, var(--fb-bg));
  --bg-2: var(--color-background-secondary, var(--fb-bg-2));
  --ink: var(--color-text-primary, var(--fb-ink));
  --ink-2: var(--color-text-secondary, var(--fb-ink-2));
  --ink-3: var(--color-text-tertiary, var(--fb-ink-3));
  --line: var(--color-border-secondary, var(--fb-line));
  --axis: var(--fb-axis);
  --sans: var(--font-sans, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif);
  --radius: var(--border-radius-lg, 12px);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); }
body { font: 14px/1.45 var(--sans); -webkit-font-smoothing: antialiased; }
#app { padding: 16px 18px 14px; }

.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.eyebrow { font-size: 12px; font-weight: 600; letter-spacing: .02em; color: var(--ink-2); display: flex; align-items: center; gap: 6px; }
.eyebrow svg { flex: none; }
.sub { font-size: 12px; color: var(--ink-3); margin-top: 2px; }
.badge { flex: none; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink-2); white-space: nowrap; }
.badge.synthetic { border-color: var(--warn); color: var(--warn-ink); }

.hero { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.hero-value { font-size: 52px; line-height: 1; font-weight: 650; letter-spacing: -.02em; }
.hero-unit { font-size: 18px; font-weight: 500; color: var(--ink-2); }
.hero-caption { margin-top: 6px; color: var(--ink-2); font-size: 13px; }

.chip { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 600; padding: 3px 9px 3px 7px; border-radius: 999px; background: var(--bg-2); color: var(--ink-2); }
.chip svg { flex: none; }
.chip.good { color: var(--good-ink); }
.chip.warn { color: var(--warn-ink); }
.chip.bad { color: var(--bad-ink); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }

.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 8px; margin-top: 16px; }
.tile { background: var(--bg-2); border-radius: 10px; padding: 10px 12px; min-width: 0; }
.tile-label { font-size: 12px; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tile-value { font-size: 20px; font-weight: 620; margin-top: 2px; white-space: nowrap; }
.tile-value small { font-size: 12px; font-weight: 500; color: var(--ink-2); margin-left: 3px; }
.tile-delta { font-size: 12px; margin-top: 2px; display: flex; align-items: center; gap: 3px; color: var(--ink-3); white-space: nowrap; }
.tile-delta.good { color: var(--good-ink); }
.tile-delta.bad { color: var(--bad-ink); }

.section { margin-top: 20px; }
.section-title { font-size: 13px; font-weight: 620; margin: 0 0 8px; display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.section-title span { font-weight: 400; color: var(--ink-3); font-size: 12px; }

.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--ink-2); margin: 0 0 6px; }
.legend-item { display: inline-flex; align-items: center; gap: 6px; }
.legend-item b { font-weight: 600; color: var(--ink); }

.chart { position: relative; width: 100%; }
.chart svg { display: block; overflow: visible; }
.chart text { font: 11px var(--sans); fill: var(--ink-3); font-variant-numeric: tabular-nums; }
.chart .ref-label { fill: var(--ink-2); font-weight: 600; }
.chart .grid { stroke: var(--line); stroke-width: 1; }
.chart .axis { stroke: var(--axis); stroke-width: 1; }
.chart .ref { stroke: var(--ink-2); stroke-width: 1.5; stroke-dasharray: 4 3; }
.chart .hover-band { fill: var(--ink); opacity: 0; }
.chart .hover-band.on { opacity: .06; }
.chart .cross { stroke: var(--ink-3); stroke-width: 1; }
.chart .hit { fill: transparent; cursor: default; outline: none; }
.chart .missing { stroke: var(--ink-3); stroke-width: 2; stroke-linecap: round; opacity: .5; }

.segbar { display: flex; gap: 2px; height: 28px; margin: 4px 0 8px; }
.seg { border-radius: 4px; min-width: 0; display: flex; align-items: center; padding-left: 6px; font-size: 12px; font-weight: 600; overflow: hidden; white-space: nowrap; outline: none; }
.seg:hover, .seg:focus-visible { filter: brightness(1.08); }

.scale { position: relative; height: 86px; margin: 8px 6px 0; }
.scale-track { position: absolute; left: 0; right: 0; top: 30px; height: 8px; border-radius: 999px; background: linear-gradient(90deg, var(--s3), var(--s1) 50%, var(--fb-axis)); opacity: .28; }
.scale-mark { position: absolute; top: 25px; width: 18px; height: 18px; margin-left: -9px; border-radius: 50%; border: 3px solid var(--bg); }
.scale-label { position: absolute; font-size: 11.5px; color: var(--ink-2); white-space: nowrap; transform: translateX(-50%); text-align: center; line-height: 1.25; }
.scale-label b { display: block; color: var(--ink); font-size: 13px; font-weight: 650; }
.scale-label.top { top: -6px; }
.scale-label.bottom { top: 48px; }

table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; font-weight: 600; font-size: 12px; color: var(--ink-2); padding: 6px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
td { padding: 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td .muted { color: var(--ink-3); font-size: 12px; }
.status { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.status.good { color: var(--good-ink); }
.status.warn { color: var(--warn-ink); }
.status.bad { color: var(--bad-ink); }
.status.neutral { color: var(--ink-3); }

details.data { margin-top: 6px; }
details.data summary { font-size: 12px; color: var(--ink-3); cursor: pointer; list-style: none; display: inline-flex; align-items: center; gap: 4px; user-select: none; }
details.data summary::-webkit-details-marker { display: none; }
details.data summary::before { content: '›'; display: inline-block; transition: transform .15s; font-size: 14px; }
details.data[open] summary::before { transform: rotate(90deg); }
details.data .table-wrap { max-height: 260px; overflow: auto; margin-top: 6px; }

.acts { display: flex; flex-direction: column; }
.act { display: grid; grid-template-columns: 34px 1fr auto; gap: 10px; align-items: center; padding: 9px 0; border-bottom: 1px solid var(--line); }
.act:last-child { border-bottom: 0; }
.act-icon { width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center; background: var(--bg-2); color: var(--ink-2); }
.act-name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.act-meta { font-size: 12px; color: var(--ink-3); }
.act-stats { text-align: right; font-size: 12.5px; color: var(--ink-2); white-space: nowrap; font-variant-numeric: tabular-nums; }
.act-stats b { color: var(--ink); font-weight: 600; font-size: 13.5px; }

.foot { margin-top: 16px; padding-top: 10px; border-top: 1px solid var(--line); font-size: 11.5px; color: var(--ink-3); display: flex; flex-wrap: wrap; gap: 4px 12px; }
.notes { margin: 12px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.notes li { display: flex; gap: 6px; font-size: 12px; color: var(--ink-2); align-items: flex-start; }
.notes svg { flex: none; margin-top: 2px; color: var(--warn-ink); }

.empty { padding: 18px 0 6px; color: var(--ink-2); }
.empty-title { font-size: 16px; font-weight: 620; color: var(--ink); margin-bottom: 4px; }
.error { display: flex; gap: 12px; align-items: flex-start; }
.error-icon { color: var(--critical); flex: none; margin-top: 2px; }
.error code { font-size: 11.5px; color: var(--ink-3); }

.sk { background: var(--skeleton); border-radius: 8px; animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .55; } }
@media (prefers-reduced-motion: reduce) { .sk { animation: none; } }

.tip { position: fixed; z-index: 10; pointer-events: none; background: var(--bg); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,.14); padding: 7px 10px; font-size: 12px; min-width: 110px; opacity: 0; transition: opacity .08s; }
.tip.on { opacity: 1; }
.tip-title { color: var(--ink-2); margin-bottom: 4px; white-space: nowrap; }
.tip-row { display: flex; align-items: center; gap: 7px; white-space: nowrap; line-height: 1.6; }
.tip-row b { font-weight: 650; font-size: 13px; font-variant-numeric: tabular-nums; }
.tip-row span { color: var(--ink-2); }
.tip-key { width: 12px; height: 3px; border-radius: 2px; flex: none; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
`;
