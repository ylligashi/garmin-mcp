/// <reference lib="dom" />

/**
 * Browser code for the MCP Apps cards. `garminWidget` is embedded into the HTML resource with
 * `Function.prototype.toString`, so it must stay self-contained: no imports and no references to anything
 * outside its own body. All data is treated as untrusted and only ever written with `textContent`.
 */
export function garminWidget(view: string): void {
  type Rec = Record<string, unknown>;
  type Num = number | null;
  type Tone = 'good' | 'warn' | 'bad' | 'neutral';

  const PROTOCOL_VERSION = '2026-01-26';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const doc = document;
  const app = doc.getElementById('app') ?? doc.body;

  // ---------- value helpers ----------
  const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
  const rec = (v: unknown): Rec => (isRec(v) ? v : {});
  const num = (v: unknown): Num => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
  const present = (values: Num[]): number[] => values.filter((v): v is number => v !== null);
  const mean = (values: Num[]): Num => {
    const p = present(values);
    return p.length === 0 ? null : p.reduce((a, b) => a + b, 0) / p.length;
  };

  // ---------- formatting ----------
  let locale: string | undefined;
  let timeZone = 'UTC';
  const nf = (digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const fmt = (v: Num, digits = 0): string => (v === null ? '–' : nf(digits).format(v));
  const fmtSigned = (v: number, digits = 0): string => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt(Math.abs(v), digits)}`;
  const compact = (v: number): string =>
    Math.abs(v) >= 10_000
      ? new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(v)
      : fmt(v);
  const fmtDuration = (seconds: Num): string => {
    if (seconds === null) return '–';
    const total = Math.round(seconds / 60);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h > 0 ? `${String(h)}h ${String(m).padStart(2, '0')}m` : `${String(m)}m`;
  };
  const fmtKm = (meters: Num): string => (meters === null ? '–' : `${fmt(meters / 1000, meters < 10_000 ? 2 : 1)} km`);
  const dateOf = (iso: string): Date => new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  const fmtDate = (iso: string | null, opts: Intl.DateTimeFormatOptions): string =>
    iso === null ? '–' : new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(dateOf(iso));
  const dayLong = (iso: string | null) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  const dayShort = (iso: string) => fmtDate(iso, { weekday: 'short' });
  const dayNum = (iso: string) => fmtDate(iso, { day: 'numeric', month: 'short' });
  const fmtClock = (timestamp: string | null): string => {
    if (timestamp === null) return '–';
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return '–';
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone }).format(d);
  };
  const fmtDateTime = (timestamp: string | null): string => {
    if (timestamp === null) return '–';
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return '–';
    return new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    }).format(d);
  };
  const minutesToClock = (minutes: Num): string => {
    if (minutes === null) return '–';
    const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    const d = new Date(Date.UTC(2000, 0, 1, Math.floor(m / 60), m % 60));
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(d);
  };
  const NAMES: Record<string, string> = { bmi: 'BMI', hrv: 'HRV', vo2Max: 'VO2 max', rhr: 'Resting heart rate' };
  const humanize = (key: string): string => {
    const known = NAMES[key];
    if (known !== undefined) return known;
    const spaced = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  };
  const periodLabel = (env: Rec): string => {
    const p = rec(env.period);
    const start = str(p.startDate);
    const end = str(p.endDate);
    if (start === null || end === null) return '';
    if (start === end) return dayLong(start);
    return `${dayNum(start)} – ${dayNum(end)}`;
  };

  // ---------- DOM helpers ----------
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (cls !== undefined && cls !== '') node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const add = <T extends Node>(parent: Node, ...children: T[]): T | undefined => {
    for (const c of children) parent.appendChild(c);
    return children[0];
  };
  const svg = (tag: string, attrs: Record<string, string | number> = {}): SVGElement => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  };
  const ICONS: Record<string, string> = {
    up: 'M8 3.5 12.5 9h-9z',
    down: 'M8 12.5 3.5 7h9z',
    flat: 'M3 7.25h10v1.5H3z',
    check: 'M6.4 11.6 2.8 8l1.1-1.1 2.5 2.5 5.7-5.7 1.1 1.1z',
    alert: 'M8 1.5 15 14H1zm-.75 4.5v4h1.5V6zm0 5v1.5h1.5V11z',
    info: 'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zm-.75 5.5v4.5h1.5V7zm0-2.5V6h1.5V4.5z',
    heart: 'M8 14s-5.5-3.4-5.5-7.4A3 3 0 0 1 8 4.4a3 3 0 0 1 5.5 2.2C13.5 10.6 8 14 8 14z',
    moon: 'M10.5 1.8A6.3 6.3 0 1 0 14.2 11 5.2 5.2 0 0 1 10.5 1.8z',
    bolt: 'M9 1 3 9h4l-1 6 6-8H8z',
    run: 'M9.5 1.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM6.3 5.4l2.9.4 1.4 2.3 2.2.6-.3 1.2-2.7-.7-.9-1.4-.7 2.6 1.9 1.8-.6 3.3H8.2l.5-2.7-2-1.7-1.2 2.5-3 .3-.1-1.3 2.2-.2 1.6-4.3-1.2.4-.8 1.8-1.2-.5 1-2.4z',
    bike: 'M3.5 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 1.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM12.5 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 1.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM9.6 2.5a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zM6.4 5.6l2.4-.4 1.6 2h2v1.2H9.8L8.9 7.3 7.6 8.6l1.6 1.4v3.5H8V10.6L5.8 8.7z',
    walk: 'M8.6 1.5a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8zM7 5.2l2 .2 1.3 2.4 1.9.8-.5 1.1-2.3-1-.5-.9-.6 2.5 1.7 2.1V15H8.8v-2.2L7.2 11l-.9 4H5l1.3-6-1 .6v2H4.1V8.9z',
    lift: 'M1 6.5h1.5v-2H4v7H2.5v-2H1zm14 0h-1.5v-2H12v7h1.5v-2H15zM5 7.25h6v1.5H5zM4.6 3.5h1.5v9H4.6zm5.3 0h1.5v9H9.9z',
    swim: 'M10.5 3a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM2 12.3c1.2 0 1.8-.8 3-.8s1.8.8 3 .8 1.8-.8 3-.8 1.8.8 3 .8v1.3c-1.2 0-1.8-.8-3-.8s-1.8.8-3 .8-1.8-.8-3-.8-1.8.8-3 .8zm2.2-2.6 3.3-3.4-1.2-1.1L3.6 6 3 4.8l3.6-1.2 3.2 3-2.6 2.7z',
    pulse: 'M1 8.6h3l1.5-3.5 2.6 7 2-5 1.1 1.5H15v1.3h-4.4l-.4-.6-2.2 5.3L5.5 8.4l-.6 1.5H1z',
    scale:
      'M3 2h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm5 2a4 4 0 0 0-3.7 2.5l1.2.5L8 6.5l1.6.6-.9 2.1a.9.9 0 1 1-1.2-.5l.8-1.9-1.4-.4L5.5 7.4A2.6 2.6 0 0 1 10.6 7l1.2-.5A4 4 0 0 0 8 4z',
    steps:
      'M4.6 1.5c1.4 0 2 1.6 1.8 3.7-.2 1.4-.6 2.6-.6 3.6H3.3c-.2-1-.8-2.2-.8-3.8 0-2 .8-3.5 2.1-3.5zM3.4 9.8h2.4v1.3a1.2 1.2 0 0 1-2.4 0zM11.4 4.5c1.3 0 2.1 1.5 2.1 3.5 0 1.6-.6 2.8-.8 3.8h-2.5c0-1-.4-2.2-.6-3.6-.2-2.1.4-3.7 1.8-3.7zm-1.2 8.3h2.4v1.3a1.2 1.2 0 0 1-2.4 0z',
    gauge:
      'M8 2.5a6.5 6.5 0 0 1 6.5 6.5c0 1.3-.4 2.6-1.1 3.6l-1.1-.8A5 5 0 1 0 3.7 11.8l-1.1.8A6.5 6.5 0 0 1 8 2.5zm2.9 2.9 1 1-3 3.3a1.3 1.3 0 1 1-1-1z',
    clock:
      'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zm0 1.4a5.1 5.1 0 1 0 0 10.2A5.1 5.1 0 0 0 8 2.9zM7.3 4.5h1.4v3.2l2.2 1.3-.7 1.2-2.9-1.7z',
  };
  const icon = (name: string, size = 14): SVGElement => {
    const s = svg('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    add(s, svg('path', { d: ICONS[name] ?? ICONS.info ?? '', fill: 'currentColor' }));
    return s;
  };

  // ---------- tooltip ----------
  const tip = el('div', 'tip');
  tip.setAttribute('role', 'status');
  add(doc.body, tip);
  interface TipRow {
    color?: string;
    value: string;
    label?: string;
  }
  const showTip = (x: number, y: number, title: string, rows: TipRow[]): void => {
    tip.replaceChildren();
    add(tip, el('div', 'tip-title', title));
    for (const r of rows) {
      const row = el('div', 'tip-row');
      if (r.color !== undefined) {
        const key = el('i', 'tip-key');
        key.style.background = r.color;
        add(row, key);
      }
      add(row, el('b', '', r.value));
      if (r.label !== undefined) add(row, el('span', '', r.label));
      add(tip, row);
    }
    tip.classList.add('on');
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const vw = doc.documentElement.clientWidth;
    let left = x + 14;
    if (left + w > vw - 4) left = Math.max(4, x - w - 14);
    let top = y - h - 10;
    if (top < 4) top = y + 16;
    tip.style.left = `${String(left)}px`;
    tip.style.top = `${String(top)}px`;
  };
  const hideTip = (): void => {
    tip.classList.remove('on');
  };

  // ---------- building blocks ----------
  const header = (env: Rec, title: string, iconName: string, sub: string): HTMLElement => {
    const head = el('div', 'head');
    const left = el('div');
    const eyebrow = el('div', 'eyebrow');
    add(eyebrow, icon(iconName));
    add(eyebrow, doc.createTextNode(title));
    add(left, eyebrow);
    if (sub !== '') add(left, el('div', 'sub', sub));
    add(head, left);
    if (env.synthetic === true) add(head, el('span', 'badge synthetic', 'Synthetic test data'));
    else if (env.partial === true) add(head, el('span', 'badge', 'Partial'));
    return head;
  };
  const hero = (value: string, unit: string, caption?: string): HTMLElement => {
    const wrap = el('div');
    const row = el('div', 'hero');
    add(row, el('span', 'hero-value', value));
    if (unit !== '') add(row, el('span', 'hero-unit', unit));
    add(wrap, row);
    if (caption !== undefined && caption !== '') add(wrap, el('div', 'hero-caption', caption));
    return wrap;
  };
  const chip = (text: string, tone: Tone, iconName?: string): HTMLElement => {
    const c = el('span', `chip ${tone === 'neutral' ? '' : tone}`);
    if (iconName !== undefined) add(c, icon(iconName, 12));
    add(c, doc.createTextNode(text));
    return c;
  };
  interface Delta {
    text: string;
    tone: Tone;
    dir: 'up' | 'down' | 'flat';
  }
  interface TileSpec {
    label: string;
    value: string;
    unit?: string;
    delta?: Delta | null;
    title?: string;
  }
  const tiles = (specs: TileSpec[]): HTMLElement => {
    const grid = el('div', 'tiles');
    for (const t of specs) {
      const tile = el('div', 'tile');
      if (t.title !== undefined) tile.title = t.title;
      add(tile, el('div', 'tile-label', t.label));
      const v = el('div', 'tile-value', t.value);
      if (t.unit !== undefined && t.value !== '–') add(v, el('small', '', t.unit));
      add(tile, v);
      if (t.delta) {
        const d = el('div', `tile-delta ${t.delta.tone === 'neutral' ? '' : t.delta.tone}`);
        add(d, icon(t.delta.dir, 10));
        add(d, doc.createTextNode(t.delta.text));
        add(tile, d);
      }
      add(grid, tile);
    }
    return grid;
  };
  const section = (title: string, aside?: string): HTMLElement => {
    const s = el('div', 'section');
    const h = el('div', 'section-title', title);
    if (aside !== undefined && aside !== '') add(h, el('span', '', aside));
    add(s, h);
    return s;
  };
  const legend = (items: { label: string; color: string; kind: 'bar' | 'line'; value?: string }[]): HTMLElement => {
    const lg = el('div', 'legend');
    for (const it of items) {
      const item = el('span', 'legend-item');
      const key = svg('svg', { width: it.kind === 'line' ? 16 : 10, height: 10, 'aria-hidden': 'true' });
      add(
        key,
        it.kind === 'line'
          ? svg('line', { x1: 1, x2: 15, y1: 5, y2: 5, stroke: it.color, 'stroke-width': 2, 'stroke-linecap': 'round' })
          : svg('rect', { x: 0, y: 0, width: 10, height: 10, rx: 2, fill: it.color }),
      );
      add(item, key);
      add(item, doc.createTextNode(it.label));
      if (it.value !== undefined) add(item, el('b', '', it.value));
      add(lg, item);
    }
    return lg;
  };
  const dataTable = (headers: string[], rows: string[][], numericFrom = 1, summary = 'Show data'): HTMLElement => {
    const details = el('details', 'data');
    add(details, el('summary', '', summary));
    const wrap = el('div', 'table-wrap');
    const table = el('table');
    const thead = el('thead');
    const hr = el('tr');
    headers.forEach((h, i) => add(hr, el('th', i >= numericFrom ? 'num' : '', h)));
    add(thead, hr);
    const tbody = el('tbody');
    for (const r of rows) {
      const tr = el('tr');
      r.forEach((c, i) => add(tr, el('td', i >= numericFrom ? 'num' : '', c)));
      add(tbody, tr);
    }
    add(table, thead, tbody);
    add(wrap, table);
    add(details, wrap);
    return details;
  };
  const deltaTone = (diff: number, higherIsBetter: boolean | null, flatWithin: number): Tone => {
    if (Math.abs(diff) <= flatWithin || higherIsBetter === null) return 'neutral';
    return diff > 0 === higherIsBetter ? 'good' : 'bad';
  };
  const dirOf = (diff: number, flatWithin: number): 'up' | 'down' | 'flat' =>
    Math.abs(diff) <= flatWithin ? 'flat' : diff > 0 ? 'up' : 'down';

  // ---------- charts ----------
  interface Series {
    label: string;
    color: string;
    values: Num[];
  }
  interface ChartSpec {
    labels: string[];
    ticks: string[];
    series: Series[];
    mode: 'bar' | 'line';
    stacked?: boolean;
    fmt: (v: number) => string;
    axisFmt?: (v: number) => string;
    ref?: { value: number; label: string } | null;
    band?: { low: Num[]; high: Num[]; label: string } | null;
    domain?: [number, number];
    connectGaps?: boolean;
    area?: boolean;
    height?: number;
    total?: { label: string; fmt: (v: number) => string };
  }
  const niceStep = (range: number, count: number): number => {
    const raw = range / Math.max(1, count);
    const pow = 10 ** Math.floor(Math.log10(raw));
    const n = raw / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
  };
  const chartWidth = (): number => Math.max(260, Math.round(app.clientWidth - 36));

  const chart = (spec: ChartSpec): HTMLElement => {
    const box = el('div', 'chart');
    const n = spec.labels.length;
    if (n === 0) return box;
    const W = chartWidth();
    const H = spec.height ?? 168;
    const stacked = spec.stacked === true && spec.mode === 'bar';

    // y domain
    const totals = spec.labels.map((_, i) => {
      if (!stacked) return null;
      const parts = present(spec.series.map((s) => s.values[i] ?? null));
      return parts.length === 0 ? null : parts.reduce((a, b) => a + b, 0);
    });
    const all = stacked ? present(totals) : present(spec.series.flatMap((s) => s.values));
    if (spec.band) all.push(...present(spec.band.low), ...present(spec.band.high));
    if (spec.ref) all.push(spec.ref.value);
    let lo: number;
    let hi: number;
    if (spec.domain) [lo, hi] = spec.domain;
    else if (spec.mode === 'bar') {
      lo = 0;
      hi = all.length === 0 ? 1 : Math.max(...all);
    } else {
      lo = all.length === 0 ? 0 : Math.min(...all);
      hi = all.length === 0 ? 1 : Math.max(...all);
      const pad = Math.max((hi - lo) * 0.15, Math.abs(hi) * 0.02, 1);
      lo -= pad;
      hi += pad;
    }
    if (hi <= lo) hi = lo + 1;
    const step = niceStep(hi - lo, 3);
    if (!spec.domain) {
      lo = spec.mode === 'bar' ? 0 : Math.floor(lo / step) * step;
      hi = Math.ceil(hi / step) * step;
    }
    const ticksY: number[] = [];
    for (let v = lo; v <= hi + step / 1000; v += step) ticksY.push(Number(v.toFixed(6)));
    const axisFmt = spec.axisFmt ?? spec.fmt;
    const yLabelW = Math.max(...ticksY.map((t) => axisFmt(t).length)) * 6.4 + 8;

    const M = { top: 10, right: spec.ref ? 8 : 4, bottom: 22, left: yLabelW };
    const pw = W - M.left - M.right;
    const ph = H - M.top - M.bottom;
    const band = pw / n;
    const xc = (i: number): number =>
      spec.mode === 'bar' ? M.left + band * (i + 0.5) : M.left + (n === 1 ? pw / 2 : (pw * i) / (n - 1));
    const y = (v: number): number => M.top + ph - ((v - lo) / (hi - lo)) * ph;

    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${String(W)} ${String(H)}`, role: 'img' });
    root.setAttribute('aria-label', `${spec.series.map((s) => s.label).join(', ')} chart`);

    // grid + y labels
    for (const t of ticksY) {
      add(root, svg('line', { class: t === lo ? 'axis' : 'grid', x1: M.left, x2: W - M.right, y1: y(t), y2: y(t) }));
      const label = svg('text', { x: M.left - 8, y: y(t) + 3.5, 'text-anchor': 'end' });
      label.textContent = axisFmt(t);
      add(root, label);
    }
    // x labels
    const maxLabels = Math.max(2, Math.floor(pw / 46));
    const candidates = spec.ticks.flatMap((t, i) => (t === '' ? [] : [i]));
    const every = Math.ceil(candidates.length / maxLabels);
    const chosen = candidates.filter((_, j) => j % every === 0);
    const lastTick = candidates[candidates.length - 1];
    const prevTick = chosen[chosen.length - 1];
    if (lastTick !== undefined && prevTick !== undefined && lastTick !== prevTick && spec.mode === 'bar') {
      if (xc(lastTick) - xc(prevTick) < 46) chosen.pop();
      chosen.push(lastTick);
    }
    for (const i of chosen) {
      const t = spec.ticks[i] ?? '';
      const anchor = spec.mode === 'line' && i === 0 ? 'start' : spec.mode === 'line' && i === n - 1 ? 'end' : 'middle';
      const label = svg('text', { x: xc(i), y: H - 6, 'text-anchor': anchor });
      label.textContent = t;
      add(root, label);
    }

    // hover band layer (under marks)
    const hoverBands: SVGElement[] = [];
    if (spec.mode === 'bar') {
      for (let i = 0; i < n; i++) {
        const hb = svg('rect', {
          class: 'hover-band',
          x: M.left + band * i + 1,
          y: M.top,
          width: band - 2,
          height: ph,
          rx: 4,
        });
        hoverBands.push(hb);
        add(root, hb);
      }
    }

    // baseline band (for HRV)
    if (spec.band) {
      const { low, high } = spec.band;
      const segs: string[] = [];
      let cur: [number, number, number][] = [];
      const flush = () => {
        if (cur.length > 0) {
          const top = cur.map(([x, , h]) => `${String(x)},${String(y(h))}`);
          const bottom = cur
            .slice()
            .reverse()
            .map(([x, l]) => `${String(x)},${String(y(l))}`);
          if (cur.length === 1) {
            const [x, l, h] = cur[0] ?? [0, 0, 0];
            segs.push(`M${String(x - 4)},${String(y(h))}H${String(x + 4)}V${String(y(l))}H${String(x - 4)}Z`);
          } else segs.push(`M${[...top, ...bottom].join('L')}Z`);
        }
        cur = [];
      };
      for (let i = 0; i < n; i++) {
        const l = low[i] ?? null;
        const h = high[i] ?? null;
        if (l === null || h === null) flush();
        else cur.push([xc(i), l, h]);
      }
      flush();
      if (segs.length > 0) add(root, svg('path', { d: segs.join(''), fill: 'var(--wash)' }));
    }

    // marks
    if (spec.mode === 'bar') {
      const bw = Math.max(3, Math.min(24, band * 0.62));
      const r = Math.min(4, bw / 2);
      for (let i = 0; i < n; i++) {
        let base = lo;
        const vals = spec.series.map((s) => s.values[i] ?? null);
        const topIndex = vals.reduce<number>((acc, v, k) => (v !== null && v > 0 ? k : acc), -1);
        if (topIndex === -1) {
          add(root, svg('line', { class: 'missing', x1: xc(i) - 3, x2: xc(i) + 3, y1: y(lo) - 3, y2: y(lo) - 3 }));
          continue;
        }
        vals.forEach((v, k) => {
          if (v === null || v <= 0) return;
          const series = spec.series[k];
          if (!series) return;
          const y0 = y(base);
          const y1 = y(base + v);
          const gap = stacked && base > lo ? 2 : 0;
          const top = y1;
          const bottom = y0 - gap;
          const h = Math.max(0, bottom - top);
          const x0 = xc(i) - bw / 2;
          const rr = k === topIndex ? Math.min(r, h) : 0;
          const d =
            `M${String(x0)},${String(bottom)}V${String(top + rr)}` +
            (rr > 0 ? `Q${String(x0)},${String(top)} ${String(x0 + rr)},${String(top)}` : '') +
            `H${String(x0 + bw - rr)}` +
            (rr > 0 ? `Q${String(x0 + bw)},${String(top)} ${String(x0 + bw)},${String(top + rr)}` : '') +
            `V${String(bottom)}Z`;
          add(root, svg('path', { d, fill: series.color }));
          base += stacked ? v : 0;
          if (!stacked) base = lo;
        });
      }
    } else {
      for (const s of spec.series) {
        const parts: string[] = [];
        let started = false;
        const pts: [number, number][] = [];
        s.values.forEach((v, i) => {
          if (v === null) {
            if (spec.connectGaps !== true) started = false;
            return;
          }
          parts.push(`${started ? 'L' : 'M'}${String(xc(i))},${String(y(v))}`);
          pts.push([xc(i), y(v)]);
          started = true;
        });
        if (spec.area === true && pts.length > 1) {
          const first = pts[0] ?? [0, 0];
          const last = pts[pts.length - 1] ?? [0, 0];
          add(
            root,
            svg('path', {
              d: `${parts.join('').replace(/M/g, 'L').replace(/^L/, 'M')}L${String(last[0])},${String(y(lo))}L${String(first[0])},${String(y(lo))}Z`,
              fill: s.color,
              opacity: 0.1,
            }),
          );
        }
        add(
          root,
          svg('path', {
            d: parts.join(''),
            fill: 'none',
            stroke: s.color,
            'stroke-width': 2,
            'stroke-linejoin': 'round',
            'stroke-linecap': 'round',
          }),
        );
        const showAll = pts.length <= 31 && pw / Math.max(1, n) >= 9;
        pts.forEach(([px, py], k) => {
          if (!showAll && k !== pts.length - 1) return;
          add(root, svg('circle', { cx: px, cy: py, r: 4, fill: s.color, stroke: 'var(--bg)', 'stroke-width': 2 }));
        });
      }
    }

    // reference line
    if (spec.ref) {
      const ry = y(spec.ref.value);
      add(root, svg('line', { class: 'ref', x1: M.left, x2: W - M.right, y1: ry, y2: ry }));
      const t = svg('text', { class: 'ref-label', x: W - M.right, y: ry - 5, 'text-anchor': 'end' });
      t.textContent = spec.ref.label;
      const bg = svg('rect', { fill: 'var(--bg)', opacity: 0.85, rx: 3 });
      add(root, bg, t);
      requestAnimationFrame(() => {
        const bb = (t as unknown as SVGGraphicsElement).getBBox();
        bg.setAttribute('x', String(bb.x - 3));
        bg.setAttribute('y', String(bb.y - 1));
        bg.setAttribute('width', String(bb.width + 6));
        bg.setAttribute('height', String(bb.height + 2));
      });
    }

    // interaction layer
    const cross = svg('line', { class: 'cross', y1: M.top, y2: M.top + ph, opacity: 0 });
    const dots: SVGElement[] =
      spec.mode === 'line'
        ? spec.series.map((s) =>
            svg('circle', { r: 4.5, fill: s.color, stroke: 'var(--bg)', 'stroke-width': 2, opacity: 0 }),
          )
        : [];
    if (spec.mode === 'line') add(root, cross, ...dots);
    const rowsAt = (i: number): TipRow[] => {
      const rows: TipRow[] = spec.series.map((s) => {
        const v = s.values[i] ?? null;
        return { color: s.color, value: v === null ? 'No data' : spec.fmt(v), label: s.label };
      });
      if (spec.total && stacked) {
        const t = totals[i] ?? null;
        rows.unshift({ value: t === null ? 'No data' : spec.total.fmt(t), label: spec.total.label });
      }
      if (spec.band) {
        const l = spec.band.low[i] ?? null;
        const h = spec.band.high[i] ?? null;
        if (l !== null && h !== null) rows.push({ value: `${spec.fmt(l)}–${spec.fmt(h)}`, label: spec.band.label });
      }
      return rows;
    };
    const focusIndex = (i: number, cx: number, cy: number): void => {
      hoverBands.forEach((b, k) => b.classList.toggle('on', k === i));
      if (spec.mode === 'line') {
        cross.setAttribute('x1', String(xc(i)));
        cross.setAttribute('x2', String(xc(i)));
        cross.setAttribute('opacity', '1');
        spec.series.forEach((s, k) => {
          const v = s.values[i] ?? null;
          const dot = dots[k];
          if (!dot) return;
          if (v === null) dot.setAttribute('opacity', '0');
          else {
            dot.setAttribute('cx', String(xc(i)));
            dot.setAttribute('cy', String(y(v)));
            dot.setAttribute('opacity', '1');
          }
        });
      }
      showTip(cx, cy, spec.labels[i] ?? '', rowsAt(i));
    };
    const blur = (): void => {
      hoverBands.forEach((b) => b.classList.remove('on'));
      cross.setAttribute('opacity', '0');
      dots.forEach((d) => d.setAttribute('opacity', '0'));
      hideTip();
    };
    const hit = svg('rect', { class: 'hit', x: M.left, y: 0, width: pw, height: H - M.bottom + 4, tabindex: 0 });
    hit.setAttribute('aria-label', 'Chart values. Use the arrow keys to move between points.');
    let kbIndex = n - 1;
    const indexAt = (clientX: number): number => {
      const rect = root.getBoundingClientRect();
      const x = clientX - rect.left;
      if (spec.mode === 'bar') return Math.min(n - 1, Math.max(0, Math.floor((x - M.left) / band)));
      return n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round(((x - M.left) / pw) * (n - 1))));
    };
    hit.addEventListener('pointermove', (e) => {
      const ev = e;
      kbIndex = indexAt(ev.clientX);
      focusIndex(kbIndex, ev.clientX, ev.clientY);
    });
    hit.addEventListener('pointerleave', blur);
    hit.addEventListener('blur', blur);
    const keyFocus = (): void => {
      const rect = root.getBoundingClientRect();
      focusIndex(kbIndex, rect.left + xc(kbIndex), rect.top + M.top + 10);
    };
    hit.addEventListener('focus', keyFocus);
    hit.addEventListener('keydown', (e) => {
      const ev = e;
      if (ev.key === 'ArrowRight') kbIndex = Math.min(n - 1, kbIndex + 1);
      else if (ev.key === 'ArrowLeft') kbIndex = Math.max(0, kbIndex - 1);
      else return;
      ev.preventDefault();
      keyFocus();
    });
    add(root, hit);
    add(box, root);
    return box;
  };

  const segmentedBar = (
    parts: { label: string; value: number; color: string; ink: string; text: string }[],
  ): HTMLElement => {
    const bar = el('div', 'segbar');
    const total = parts.reduce((a, p) => a + p.value, 0);
    bar.setAttribute('role', 'img');
    bar.setAttribute(
      'aria-label',
      parts.map((p) => `${p.label} ${p.text} (${String(Math.round((p.value / total) * 100))}%)`).join(', '),
    );
    for (const p of parts) {
      if (p.value <= 0) continue;
      const share = p.value / total;
      const seg = el('div', 'seg');
      seg.style.flex = `${String(share)} 1 0`;
      seg.style.background = p.color;
      seg.style.color = p.ink;
      seg.tabIndex = 0;
      if (share >= 0.09) seg.textContent = `${String(Math.round(share * 100))}%`;
      const show = (x: number, yy: number) => {
        showTip(x, yy, p.label, [{ color: p.color, value: p.text, label: `${String(Math.round(share * 100))}%` }]);
      };
      seg.addEventListener('pointermove', (e) => {
        show(e.clientX, e.clientY);
      });
      seg.addEventListener('pointerleave', hideTip);
      seg.addEventListener('focus', () => {
        const r = seg.getBoundingClientRect();
        show(r.left + r.width / 2, r.top);
      });
      seg.addEventListener('blur', hideTip);
      add(bar, seg);
    }
    return bar;
  };

  const footer = (env: Rec): HTMLElement[] => {
    const out: HTMLElement[] = [];
    const notes: string[] = [];
    for (const w of Array.isArray(env.warnings) ? env.warnings : []) {
      if (typeof w !== 'string') continue;
      if (env.synthetic === true && /synthetic/i.test(w)) continue;
      notes.push(w);
    }
    const missing = Array.isArray(env.missingMetrics)
      ? env.missingMetrics.filter((m): m is string => typeof m === 'string')
      : [];
    if (missing.length > 0) notes.push(`Not available: ${missing.map(humanize).join(', ')}.`);
    if (notes.length > 0) {
      const ul = el('ul', 'notes');
      for (const note of notes.slice(0, 4)) {
        const li = el('li');
        add(li, icon('info', 12));
        add(li, el('span', '', note));
        add(ul, li);
      }
      out.push(ul);
    }
    const foot = el('div', 'foot');
    const source =
      env.synthetic === true
        ? 'Synthetic data'
        : env.source === 'garmin'
          ? 'Garmin Connect'
          : (str(env.source) ?? 'Garmin');
    add(foot, el('span', '', source));
    const tz = str(env.timezone);
    if (tz !== null) add(foot, el('span', '', tz));
    const cov = rec(env.coverage);
    const req = num(cov.requestedDays);
    const got = num(cov.daysWithData);
    if (req !== null && got !== null && req > 1)
      add(foot, el('span', '', `${String(got)} of ${String(req)} days with data`));
    const fetched = str(env.fetchedAt);
    if (fetched !== null) add(foot, el('span', '', `Fetched ${fmtClock(fetched)}`));
    out.push(foot);
    return out;
  };
  const empty = (title: string, body: string): HTMLElement => {
    const e = el('div', 'empty');
    add(e, el('div', 'empty-title', title));
    add(e, el('div', '', body));
    return e;
  };

  // ---------- views ----------
  type View = (env: Rec, data: unknown) => HTMLElement[];

  const stageColors = () => ({ deep: 'var(--deep)', light: 'var(--light)', rem: 'var(--rem)', awake: 'var(--awake)' });
  const sleepScoreTone = (score: Num): { label: string; tone: Tone } => {
    if (score === null) return { label: 'No score', tone: 'neutral' };
    if (score >= 90) return { label: 'Excellent', tone: 'good' };
    if (score >= 80) return { label: 'Good', tone: 'good' };
    if (score >= 60) return { label: 'Fair', tone: 'warn' };
    return { label: 'Poor', tone: 'bad' };
  };

  const fitnessAgeView: View = (env, data) => {
    const d = rec(data);
    const out: HTMLElement[] = [
      header(env, 'Fitness age', 'run', isRec(data) ? `As of ${dayLong(str(d.date))}` : periodLabel(env)),
    ];
    const fa = num(d.fitnessAge);
    if (!isRec(data) || fa === null) {
      out.push(
        empty(
          'No fitness age for this date',
          'Garmin did not return a fitness age. It needs your age in the profile and recent heart rate data.',
        ),
      );
      return out;
    }
    const actual = num(d.chronologicalAge);
    const achievable = num(d.achievableFitnessAge);
    const previous = num(d.previousFitnessAge);
    const derived = rec(d.derived);
    const vsActual = num(derived.yearsVersusActualAge) ?? (actual !== null ? fa - actual : null);
    const change = num(derived.changeSincePrevious) ?? (previous !== null ? fa - previous : null);
    out.push(hero(fmt(fa, 1), 'years'));
    const chips = el('div', 'chips');
    if (vsActual !== null) {
      const younger = vsActual < 0;
      add(
        chips,
        chip(
          Math.abs(vsActual) < 0.05
            ? 'Same as your actual age'
            : `${fmt(Math.abs(vsActual), 1)} years ${younger ? 'younger' : 'older'} than your age`,
          Math.abs(vsActual) < 0.05 ? 'neutral' : younger ? 'good' : 'bad',
          younger ? 'down' : 'up',
        ),
      );
    }
    if (change !== null) {
      add(
        chips,
        chip(
          Math.abs(change) < 0.05 ? 'No change since last update' : `${fmtSigned(change, 1)} since last update`,
          Math.abs(change) < 0.05 ? 'neutral' : change < 0 ? 'good' : 'bad',
          dirOf(change, 0.05),
        ),
      );
    }
    out.push(chips);

    // age scale
    const points = [
      { key: 'achievable', label: 'Achievable', value: achievable, color: 'var(--s3)' },
      { key: 'fitness', label: 'Fitness age', value: fa, color: 'var(--s1)' },
      { key: 'actual', label: 'Actual age', value: actual, color: 'var(--ink-2)' },
    ].filter((p): p is { key: string; label: string; value: number; color: string } => p.value !== null);
    if (points.length >= 2) {
      const values = points.map((p) => p.value);
      const min = Math.floor(Math.min(...values) - 2);
      const max = Math.ceil(Math.max(...values) + 2);
      const pct = (v: number) => ((v - min) / (max - min)) * 100;
      const sec = section('Where you stand');
      const scale = el('div', 'scale');
      scale.setAttribute('role', 'img');
      scale.setAttribute('aria-label', points.map((p) => `${p.label} ${fmt(p.value, 1)}`).join(', '));
      add(scale, el('div', 'scale-track'));
      const bottoms = points.filter((p) => p.key !== 'fitness');
      const tooClose = bottoms.length === 2 && Math.abs(pct(bottoms[0]?.value ?? 0) - pct(bottoms[1]?.value ?? 0)) < 22;
      for (const p of points) {
        const m = el('div', 'scale-mark');
        m.style.left = `${String(pct(p.value))}%`;
        m.style.background = p.color;
        if (p.key === 'fitness') m.style.zIndex = '2';
        add(scale, m);
        const onTop = p.key === 'fitness' || (tooClose && p.key === 'actual' && Math.abs(pct(p.value) - pct(fa)) >= 22);
        const lab = el('div', `scale-label ${onTop ? 'top' : 'bottom'}`);
        const left = Math.min(92, Math.max(8, pct(p.value)));
        lab.style.left = `${String(left)}%`;
        if (onTop) {
          add(lab, el('b', '', fmt(p.value, 1)));
          add(lab, doc.createTextNode(p.label));
        } else {
          add(lab, el('b', '', fmt(p.value, 1)));
          add(lab, doc.createTextNode(p.label));
        }
        add(scale, lab);
      }
      if (points.some((p) => p.key === 'fitness')) scale.style.marginTop = '30px';
      add(sec, scale);
      out.push(sec);
    }

    out.push(
      tiles([
        { label: 'Actual age', value: fmt(actual), unit: 'yrs' },
        { label: 'Achievable', value: fmt(achievable, 1), unit: 'yrs' },
        { label: 'Previous', value: fmt(previous, 1), unit: 'yrs' },
      ]),
    );

    const comps = list(d.components);
    if (comps.length > 0) {
      const COMPONENTS: Record<string, { label: string; unit: string; digits: number; higher: boolean }> = {
        rhr: { label: 'Resting heart rate', unit: 'bpm', digits: 0, higher: false },
        vigorousDaysAvg: { label: 'Vigorous days', unit: 'per week', digits: 1, higher: true },
        vigorousMinutesAvg: { label: 'Vigorous minutes', unit: 'per week', digits: 0, higher: true },
        bmi: { label: 'BMI', unit: '', digits: 1, higher: false },
        bodyFat: { label: 'Body fat', unit: '%', digits: 1, higher: false },
      };
      const sec = section('What drives it', 'Sorted by Garmin priority');
      const table = el('table');
      const thead = el('thead');
      const hr = el('tr');
      add(hr, el('th', '', 'Factor'), el('th', 'num', 'Now'), el('th', 'num', 'Target'), el('th', '', 'Status'));
      add(thead, hr);
      const tbody = el('tbody');
      for (const c of comps) {
        const key = str(c.key) ?? 'unknown';
        const meta = COMPONENTS[key] ?? { label: humanize(key), unit: '', digits: 1, higher: true };
        const value = num(c.value);
        const target = num(c.targetValue);
        const potential = num(c.potentialAge);
        const tr = el('tr');
        const name = el('td');
        add(name, el('div', '', meta.label));
        if (potential !== null) add(name, el('div', 'muted', `Fitness age ${fmt(potential, 1)} at target`));
        else if (c.stale === true) {
          const last = str(c.lastMeasurementDate);
          add(name, el('div', 'muted', last !== null ? `Last measured ${dayNum(last)}` : 'No recent measurement'));
        }
        const unit = meta.unit === '' ? '' : ` ${meta.unit === 'per week' ? '/wk' : meta.unit}`;
        add(tr, name, el('td', 'num', value === null ? '–' : `${fmt(value, meta.digits)}${unit}`));
        add(tr, el('td', 'num', target === null ? '–' : `${fmt(target, meta.digits)}${unit}`));
        const status = el('td');
        let s: { text: string; tone: Tone; icon: string };
        if (c.stale === true) s = { text: 'Out of date', tone: 'neutral', icon: 'clock' };
        else if (target === null || value === null) s = { text: 'On track', tone: 'good', icon: 'check' };
        else if (meta.higher ? value >= target : value <= target)
          s = { text: 'On target', tone: 'good', icon: 'check' };
        else s = { text: 'Room to improve', tone: 'warn', icon: 'alert' };
        const badge = el('span', `status ${s.tone}`);
        add(badge, icon(s.icon, 12));
        add(badge, doc.createTextNode(s.text));
        add(status, badge);
        add(tr, status);
        add(tbody, tr);
      }
      add(table, thead, tbody);
      add(sec, table);
      out.push(sec);
    }
    return out;
  };

  const sleepView: View = (env, data) => {
    const d = rec(data);
    const date = str(d.date) ?? str(rec(env.period).endDate);
    const out: HTMLElement[] = [header(env, 'Sleep', 'moon', date !== null ? `Night ending ${dayLong(date)}` : '')];
    const duration = num(d.durationSeconds);
    if (!isRec(data) || duration === null) {
      out.push(
        empty(
          'No sleep recorded',
          'Garmin has no sleep for this night. Wear the watch to bed and sync it in the morning.',
        ),
      );
      return out;
    }
    const score = num(d.sleepScore);
    const st = sleepScoreTone(score);
    out.push(
      hero(
        fmtDuration(duration).replace('h ', 'h '),
        '',
        `${fmtClock(str(d.startTime))} – ${fmtClock(str(d.endTime))}`,
      ),
    );
    const chips = el('div', 'chips');
    if (score !== null)
      add(chips, chip(`Sleep score ${fmt(score)} · ${st.label}`, st.tone, st.tone === 'good' ? 'check' : 'alert'));
    out.push(chips);
    const c = stageColors();
    const stages = [
      { label: 'Deep', value: num(d.deepSeconds), color: c.deep, ink: '#ffffff' },
      { label: 'Light', value: num(d.lightSeconds), color: c.light, ink: '#0e2a4f' },
      { label: 'REM', value: num(d.remSeconds), color: c.rem, ink: '#ffffff' },
      { label: 'Awake', value: num(d.awakeSeconds), color: c.awake, ink: '#2a1206' },
    ];
    const known = stages.filter((s): s is typeof s & { value: number } => s.value !== null);
    if (known.length > 0 && known.some((s) => s.value > 0)) {
      const sec = section('Sleep stages');
      add(sec, segmentedBar(known.map((s) => ({ ...s, text: fmtDuration(s.value) }))));
      add(
        sec,
        legend(
          known.map((s) => ({ label: s.label, color: s.color, kind: 'bar' as const, value: fmtDuration(s.value) })),
        ),
      );
      out.push(sec);
    }
    // Bedtime, wake-up and score are already in the hero and chip; tiles add derived figures instead.
    const startMs = Date.parse(str(d.startTime) ?? '');
    const endMs = Date.parse(str(d.endTime) ?? '');
    const inBed =
      Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs ? (endMs - startMs) / 1000 : null;
    const deep = num(d.deepSeconds);
    const rem = num(d.remSeconds);
    const specs: TileSpec[] = [];
    if (inBed !== null) {
      specs.push({ label: 'Time in bed', value: fmtDuration(inBed) });
      specs.push({
        label: 'Efficiency',
        value: fmt(Math.min(100, (duration / inBed) * 100)),
        unit: '%',
        title: 'Time asleep as a share of time in bed',
      });
    }
    if (deep !== null && rem !== null && duration > 0)
      specs.push({
        label: 'Deep + REM',
        value: fmt(((deep + rem) / duration) * 100),
        unit: '%',
        title: 'Share of sleep in restorative stages',
      });
    if (specs.length > 0) out.push(tiles(specs));
    return out;
  };

  const sleepPatternsView: View = (env, data) => {
    const d = rec(data);
    const days = list(d.days);
    const stats = rec(rec(d.statistics).values);
    const statMean = (k: string): Num => num(rec(stats[k]).mean);
    const out: HTMLElement[] = [header(env, 'Sleep patterns', 'moon', periodLabel(env))];
    const withSleep = days.filter((x) => num(x.durationSeconds) !== null);
    if (withSleep.length === 0) {
      out.push(empty('No sleep recorded', 'Garmin has no sleep for these nights.'));
      return out;
    }
    const avg = statMean('durationSeconds') ?? mean(days.map((x) => num(x.durationSeconds)));
    out.push(
      hero(
        fmtDuration(avg),
        'average',
        [
          `${String(withSleep.length)} of ${String(days.length)} nights recorded`,
          statMean('sleepScore') === null ? '' : `average score ${fmt(statMean('sleepScore'))}`,
        ]
          .filter((s) => s !== '')
          .join(' · '),
      ),
    );
    const durStat = rec(stats.durationSeconds);
    out.push(
      tiles([
        { label: 'Avg bedtime', value: minutesToClock(statMean('bedtimeMinutesFromMidnight')) },
        { label: 'Avg wake-up', value: minutesToClock(statMean('wakeTimeMinutesFromMidnight')) },
        {
          label: 'Shortest night',
          value: fmtDuration(num(durStat.min)),
        },
        {
          label: 'Longest night',
          value: fmtDuration(num(durStat.max)),
        },
      ]),
    );
    const c = stageColors();
    const hours = (k: string) =>
      days.map((x) => {
        const v = num(x[k]);
        return v === null ? null : v / 3600;
      });
    const sec = section('Stages per night', 'hours');
    const series: Series[] = [
      { label: 'Deep', color: c.deep, values: hours('deepSeconds') },
      { label: 'Light', color: c.light, values: hours('lightSeconds') },
      { label: 'REM', color: c.rem, values: hours('remSeconds') },
      { label: 'Awake', color: c.awake, values: hours('awakeSeconds') },
    ];
    add(sec, legend(series.map((s) => ({ label: s.label, color: s.color, kind: 'bar' as const }))));
    add(
      sec,
      chart({
        labels: days.map((x) => dayLong(str(x.date))),
        ticks: days.map((x) => (days.length <= 10 ? dayShort(str(x.date) ?? '') : dayNum(str(x.date) ?? ''))),
        series,
        mode: 'bar',
        stacked: true,
        fmt: (v) => fmtDuration(v * 3600),
        axisFmt: (v) => `${fmt(v)}h`,
        ref: avg !== null ? { value: avg / 3600, label: `Avg ${fmtDuration(avg)}` } : null,
        total: { label: 'Total', fmt: (v) => fmtDuration(v * 3600) },
      }),
    );
    add(
      sec,
      dataTable(
        ['Night', 'Sleep', 'Score', 'Bed', 'Wake'],
        days.map((x) => [
          dayLong(str(x.date)),
          fmtDuration(num(x.durationSeconds)),
          fmt(num(x.sleepScore)),
          str(x.bedtimeLocal) ?? '–',
          str(x.wakeTimeLocal) ?? '–',
        ]),
      ),
    );
    out.push(sec);
    const scores = days.map((x) => num(x.sleepScore));
    if (present(scores).length >= 2) {
      const s2 = section('Sleep score');
      add(
        s2,
        chart({
          labels: days.map((x) => dayLong(str(x.date))),
          ticks: days.map((x) => (days.length <= 10 ? dayShort(str(x.date) ?? '') : dayNum(str(x.date) ?? ''))),
          series: [{ label: 'Sleep score', color: 'var(--s1)', values: scores }],
          mode: 'line',
          fmt: (v) => fmt(v),
          height: 120,
        }),
      );
      out.push(s2);
    }
    return out;
  };

  const WEEKLY: { key: string; label: string; higher: boolean | null; show: (v: number) => string; unit: string }[] = [
    { key: 'steps', label: 'Steps', higher: true, show: (v) => compact(v), unit: '/day' },
    { key: 'sleepDurationSeconds', label: 'Sleep', higher: true, show: (v) => fmtDuration(v), unit: '' },
    { key: 'restingHeartRateBpm', label: 'Resting HR', higher: false, show: (v) => fmt(v), unit: 'bpm' },
    { key: 'averageStressLevel', label: 'Stress', higher: false, show: (v) => fmt(v), unit: '/ 100' },
    { key: 'intensityMinutes', label: 'Intensity', higher: true, show: (v) => fmt(v), unit: 'min/day' },
    { key: 'bodyBatteryHighest', label: 'Body Battery high', higher: true, show: (v) => fmt(v), unit: '' },
    { key: 'sleepScore', label: 'Sleep score', higher: true, show: (v) => fmt(v), unit: '' },
    { key: 'activeCalories', label: 'Active kcal', higher: true, show: (v) => compact(v), unit: '/day' },
  ];

  const weeklyView: View = (env, data) => {
    const d = rec(data);
    const days = list(d.days);
    const comparison = rec(d.comparison);
    const totals = rec(d.totals);
    const out: HTMLElement[] = [header(env, 'Your week', 'pulse', periodLabel(env))];
    const totalSteps = num(totals.steps);
    out.push(
      hero(
        totalSteps === null ? '–' : fmt(totalSteps),
        'steps',
        [
          num(totals.distanceMeters) !== null ? fmtKm(num(totals.distanceMeters)) : '',
          num(totals.intensityMinutes) !== null ? `${fmt(num(totals.intensityMinutes))} intensity min` : '',
          num(totals.activeCalories) !== null ? `${fmt(num(totals.activeCalories))} active kcal` : '',
        ]
          .filter((s) => s !== '')
          .join(' · '),
      ),
    );
    const specs: TileSpec[] = [];
    for (const m of WEEKLY) {
      const c = rec(comparison[m.key]);
      const week = num(c.weekMean);
      if (week === null) continue;
      const pct = num(c.percentChange);
      const diff = num(c.difference);
      let delta: Delta | null = null;
      if (pct !== null && diff !== null) {
        delta = {
          text: `${fmtSigned(pct)}% vs 4 wk`,
          tone: deltaTone(pct, m.higher, 3),
          dir: dirOf(pct, 3),
        };
      }
      specs.push({
        label: m.label,
        value: m.show(week),
        unit: m.unit,
        delta,
        title: `Week average ${m.show(week)}, 4-week average ${num(c.baselineMean) === null ? '–' : m.show(num(c.baselineMean) ?? 0)}`,
      });
    }
    if (specs.length > 0) out.push(tiles(specs));
    const labels = days.map((x) => dayLong(str(x.date)));
    const ticks = days.map((x) => dayShort(str(x.date) ?? ''));
    const stepsBase = num(rec(comparison.steps).baselineMean);
    const s1 = section('Steps per day');
    add(
      s1,
      chart({
        labels,
        ticks,
        series: [{ label: 'Steps', color: 'var(--s1)', values: days.map((x) => num(x.steps)) }],
        mode: 'bar',
        fmt: (v) => fmt(v),
        axisFmt: (v) => compact(v),
        ref: stepsBase !== null ? { value: stepsBase, label: `4-wk avg ${compact(stepsBase)}` } : null,
        height: 150,
      }),
    );
    out.push(s1);
    const sleepBase = num(rec(comparison.sleepDurationSeconds).baselineMean);
    const sleepValues = days.map((x) => {
      const v = num(x.sleepDurationSeconds);
      return v === null ? null : v / 3600;
    });
    if (present(sleepValues).length > 0) {
      const s2 = section('Sleep per night');
      add(
        s2,
        chart({
          labels,
          ticks,
          series: [{ label: 'Sleep', color: 'var(--s7)', values: sleepValues }],
          mode: 'bar',
          fmt: (v) => fmtDuration(v * 3600),
          axisFmt: (v) => `${fmt(v)}h`,
          ref: sleepBase !== null ? { value: sleepBase / 3600, label: `4-wk avg ${fmtDuration(sleepBase)}` } : null,
          height: 150,
        }),
      );
      out.push(s2);
    }
    out.push(
      dataTable(
        ['Day', 'Steps', 'Sleep', 'Resting HR', 'Stress', 'Body Battery'],
        days.map((x) => [
          dayLong(str(x.date)),
          fmt(num(x.steps)),
          fmtDuration(num(x.sleepDurationSeconds)),
          fmt(num(x.restingHeartRateBpm)),
          fmt(num(x.averageStressLevel)),
          num(x.bodyBatteryHighest) === null
            ? '–'
            : `${fmt(num(x.bodyBatteryLowest))}–${fmt(num(x.bodyBatteryHighest))}`,
        ]),
        1,
        'Show daily values',
      ),
    );
    return out;
  };

  const dailyView: View = (env, data) => {
    const d = rec(data);
    const out: HTMLElement[] = [
      header(env, 'Daily summary', 'pulse', dayLong(str(d.date) ?? str(rec(env.period).endDate))),
    ];
    if (!isRec(data)) {
      out.push(empty('No data for this day', 'Garmin has no daily summary for this date yet.'));
      return out;
    }
    out.push(hero(fmt(num(d.steps)), 'steps', num(d.distanceMeters) !== null ? fmtKm(num(d.distanceMeters)) : ''));
    out.push(
      tiles([
        { label: 'Resting HR', value: fmt(num(d.restingHeartRateBpm)), unit: 'bpm' },
        {
          label: 'Heart rate range',
          value:
            num(d.minHeartRateBpm) === null ? '–' : `${fmt(num(d.minHeartRateBpm))}–${fmt(num(d.maxHeartRateBpm))}`,
          unit: 'bpm',
        },
        { label: 'Avg stress', value: fmt(num(d.averageStressLevel)), unit: '/ 100' },
        {
          label: 'Body Battery',
          value:
            num(d.bodyBatteryHighest) === null
              ? '–'
              : `${fmt(num(d.bodyBatteryLowest))}–${fmt(num(d.bodyBatteryHighest))}`,
        },
        { label: 'Sleep', value: fmtDuration(num(d.sleepDurationSeconds)) },
        { label: 'Intensity', value: fmt(num(d.intensityMinutes)), unit: 'min' },
        { label: 'Active calories', value: fmt(num(d.activeCalories)), unit: 'kcal' },
        { label: 'Total calories', value: fmt(num(d.totalCalories)), unit: 'kcal' },
      ]),
    );
    return out;
  };

  const sampleSeries = (samples: Rec[]) => ({
    labels: samples.map((s) => fmtClock(str(s.timestamp))),
    ticks: samples.map((s) => {
      const t = str(s.timestamp);
      if (t === null) return '';
      const parts = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone,
      }).formatToParts(new Date(t));
      const minute = parts.find((p) => p.type === 'minute')?.value;
      const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '1');
      return minute === '00' && hour % 6 === 0 ? fmtClock(t) : '';
    }),
    values: samples.map((s) => num(s.value)),
  });

  const bodyBatteryView: View = (env, data) => {
    const d = rec(data);
    const out: HTMLElement[] = [
      header(env, 'Body Battery', 'bolt', dayLong(str(d.date) ?? str(rec(env.period).endDate))),
    ];
    if (!isRec(data)) {
      out.push(empty('No Body Battery data', 'Garmin has no Body Battery for this date.'));
      return out;
    }
    const charged = num(d.charged);
    const drained = num(d.drained);
    out.push(hero(fmt(num(d.highest)), 'peak', `Lowest ${fmt(num(d.lowest))}`));
    out.push(
      tiles([
        { label: 'Charged', value: charged === null ? '–' : `+${fmt(charged)}` },
        { label: 'Drained', value: drained === null ? '–' : `−${fmt(drained)}` },
        { label: 'Highest', value: fmt(num(d.highest)) },
        { label: 'Lowest', value: fmt(num(d.lowest)) },
      ]),
    );
    const samples = list(d.samples);
    if (samples.length > 1) {
      const s = sampleSeries(samples);
      const sec = section('Through the day');
      add(
        sec,
        chart({
          labels: s.labels,
          ticks: s.ticks,
          series: [{ label: 'Body Battery', color: 'var(--s1)', values: s.values }],
          mode: 'line',
          area: true,
          domain: [0, 100],
          fmt: (v) => fmt(v),
          height: 150,
        }),
      );
      out.push(sec);
    }
    return out;
  };

  const rangeTicks = (days: Rec[]) =>
    days.map((x) => (days.length <= 8 ? dayShort(str(x.date) ?? '') : dayNum(str(x.date) ?? '')));

  const heartRateView: View = (env, data) => {
    const days = list(rec(data).days);
    const stats = rec(rec(rec(data).statistics).values);
    const out: HTMLElement[] = [header(env, 'Heart rate', 'heart', periodLabel(env))];
    if (days.length === 0 || days.every((x) => num(x.restingBpm) === null && num(x.averageBpm) === null)) {
      out.push(empty('No heart rate data', 'Garmin has no heart rate for this period.'));
      return out;
    }
    const first = days[0] ?? {};
    const samples = list(first.samples);
    if (days.length === 1) {
      out.push(hero(fmt(num(first.restingBpm)), 'bpm resting'));
      out.push(
        tiles([
          { label: 'Average', value: fmt(num(first.averageBpm)), unit: 'bpm' },
          { label: 'Lowest', value: fmt(num(first.minBpm)), unit: 'bpm' },
          { label: 'Highest', value: fmt(num(first.maxBpm)), unit: 'bpm' },
        ]),
      );
      if (samples.length > 1) {
        const s = sampleSeries(samples);
        const sec = section('Through the day', 'bpm');
        add(
          sec,
          chart({
            labels: s.labels,
            ticks: s.ticks,
            series: [{ label: 'Heart rate', color: 'var(--s2)', values: s.values }],
            mode: 'line',
            fmt: (v) => `${fmt(v)} bpm`,
            axisFmt: (v) => fmt(v),
            ref:
              num(first.restingBpm) !== null
                ? { value: num(first.restingBpm) ?? 0, label: `Resting ${fmt(num(first.restingBpm))}` }
                : null,
            height: 160,
          }),
        );
        out.push(sec);
      }
      return out;
    }
    const resting = rec(stats.restingBpm);
    out.push(hero(fmt(num(resting.mean)), 'bpm', 'Average resting heart rate'));
    out.push(
      tiles([
        { label: 'Lowest resting', value: fmt(num(resting.min)), unit: 'bpm' },
        { label: 'Highest resting', value: fmt(num(resting.max)), unit: 'bpm' },
        { label: 'Avg heart rate', value: fmt(num(rec(stats.averageBpm).mean)), unit: 'bpm' },
      ]),
    );
    const sec = section('Per day', 'bpm');
    const series: Series[] = [
      { label: 'Resting', color: 'var(--s1)', values: days.map((x) => num(x.restingBpm)) },
      { label: 'Average', color: 'var(--s2)', values: days.map((x) => num(x.averageBpm)) },
    ];
    add(sec, legend(series.map((s) => ({ label: s.label, color: s.color, kind: 'line' as const }))));
    add(
      sec,
      chart({
        labels: days.map((x) => dayLong(str(x.date))),
        ticks: rangeTicks(days),
        series,
        mode: 'line',
        fmt: (v) => `${fmt(v)} bpm`,
        axisFmt: (v) => fmt(v),
      }),
    );
    add(
      sec,
      dataTable(
        ['Day', 'Resting', 'Average', 'Min', 'Max'],
        days.map((x) => [
          dayLong(str(x.date)),
          fmt(num(x.restingBpm)),
          fmt(num(x.averageBpm)),
          fmt(num(x.minBpm)),
          fmt(num(x.maxBpm)),
        ]),
      ),
    );
    out.push(sec);
    return out;
  };

  const hrvTone = (status: string | null): { label: string; tone: Tone } => {
    const s = (status ?? '').toLowerCase();
    if (s === 'balanced') return { label: 'Balanced', tone: 'good' };
    if (s === 'unbalanced') return { label: 'Unbalanced', tone: 'warn' };
    if (s === 'low') return { label: 'Low', tone: 'bad' };
    if (s === 'poor') return { label: 'Poor', tone: 'bad' };
    return { label: status === null ? 'No status' : humanize(status), tone: 'neutral' };
  };

  const hrvView: View = (env, data) => {
    const days = list(rec(data).days);
    const out: HTMLElement[] = [header(env, 'Heart rate variability', 'pulse', periodLabel(env))];
    const withData = days.filter((x) => num(x.lastNightAverageMs) !== null);
    const latest = withData[withData.length - 1];
    if (!latest) {
      out.push(
        empty(
          'No HRV data',
          'Garmin has no overnight HRV for this period. HRV needs a compatible watch worn during sleep.',
        ),
      );
      return out;
    }
    const t = hrvTone(str(latest.status));
    out.push(hero(fmt(num(latest.lastNightAverageMs)), 'ms', `Last night · ${dayLong(str(latest.date))}`));
    const chips = el('div', 'chips');
    add(
      chips,
      chip(`Status: ${t.label}`, t.tone, t.tone === 'good' ? 'check' : t.tone === 'neutral' ? 'info' : 'alert'),
    );
    out.push(chips);
    const low = num(latest.baselineLowMs);
    const high = num(latest.baselineHighMs);
    out.push(
      tiles([
        { label: '7-day average', value: fmt(num(latest.weeklyAverageMs)), unit: 'ms' },
        { label: 'Baseline', value: low === null || high === null ? '–' : `${fmt(low)}–${fmt(high)}`, unit: 'ms' },
      ]),
    );
    if (days.length > 1) {
      const sec = section('Overnight HRV', 'ms');
      const series: Series[] = [
        { label: 'Last night', color: 'var(--s1)', values: days.map((x) => num(x.lastNightAverageMs)) },
        { label: '7-day average', color: 'var(--s2)', values: days.map((x) => num(x.weeklyAverageMs)) },
      ];
      const lg = legend(series.map((s) => ({ label: s.label, color: s.color, kind: 'line' as const })));
      const bandItem = el('span', 'legend-item');
      const key = svg('svg', { width: 10, height: 10, 'aria-hidden': 'true' });
      add(
        key,
        svg('rect', { width: 10, height: 10, rx: 2, fill: 'var(--wash)', stroke: 'var(--s1)', 'stroke-opacity': 0.3 }),
      );
      add(bandItem, key);
      add(bandItem, doc.createTextNode('Baseline'));
      add(lg, bandItem);
      add(sec, lg);
      add(
        sec,
        chart({
          labels: days.map((x) => dayLong(str(x.date))),
          ticks: rangeTicks(days),
          series,
          mode: 'line',
          fmt: (v) => `${fmt(v)} ms`,
          axisFmt: (v) => fmt(v),
          band: {
            low: days.map((x) => num(x.baselineLowMs)),
            high: days.map((x) => num(x.baselineHighMs)),
            label: 'Baseline',
          },
        }),
      );
      add(
        sec,
        dataTable(
          ['Night', 'Last night', '7-day avg', 'Baseline', 'Status'],
          days.map((x) => [
            dayLong(str(x.date)),
            fmt(num(x.lastNightAverageMs)),
            fmt(num(x.weeklyAverageMs)),
            num(x.baselineLowMs) === null ? '–' : `${fmt(num(x.baselineLowMs))}–${fmt(num(x.baselineHighMs))}`,
            hrvTone(str(x.status)).label,
          ]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const stressLabel = (v: Num): string => {
    if (v === null) return '';
    if (v <= 25) return 'Resting';
    if (v <= 50) return 'Low';
    if (v <= 75) return 'Medium';
    return 'High';
  };

  const stressView: View = (env, data) => {
    const days = list(rec(data).days);
    const out: HTMLElement[] = [header(env, 'Stress', 'gauge', periodLabel(env))];
    const avgs = days.map((x) => num(x.averageLevel));
    if (present(avgs).length === 0) {
      out.push(empty('No stress data', 'Garmin has no stress readings for this period.'));
      return out;
    }
    const m = num(rec(rec(rec(rec(data).statistics).values).averageLevel).mean) ?? mean(avgs);
    out.push(
      hero(fmt(m), '/ 100', `${days.length > 1 ? 'Average stress' : 'Average stress level'} · ${stressLabel(m)}`),
    );
    const maxes = present(days.map((x) => num(x.maxLevel)));
    out.push(
      tiles([
        { label: 'Calmest day', value: fmt(Math.min(...present(avgs))) },
        { label: 'Most stressful day', value: fmt(Math.max(...present(avgs))) },
        { label: 'Highest peak', value: maxes.length > 0 ? fmt(Math.max(...maxes)) : '–' },
      ]),
    );
    if (days.length > 1) {
      const sec = section('Average stress per day', '0–100');
      add(
        sec,
        chart({
          labels: days.map((x) => dayLong(str(x.date))),
          ticks: rangeTicks(days),
          series: [{ label: 'Avg stress', color: 'var(--s2)', values: avgs }],
          mode: 'bar',
          fmt: (v) => `${fmt(v)} · ${stressLabel(v)}`,
          axisFmt: (v) => fmt(v),
          domain: [0, 100],
          height: 150,
        }),
      );
      add(
        sec,
        dataTable(
          ['Day', 'Average', 'Max'],
          days.map((x) => [dayLong(str(x.date)), fmt(num(x.averageLevel)), fmt(num(x.maxLevel))]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const stepsView: View = (env, data) => {
    const d = rec(data);
    const days = list(d.days);
    const out: HTMLElement[] = [header(env, 'Steps', 'steps', periodLabel(env))];
    const steps = days.map((x) => num(x.steps));
    if (present(steps).length === 0) {
      out.push(empty('No steps recorded', 'Garmin has no steps for this period.'));
      return out;
    }
    const total = num(d.totalSteps) ?? present(steps).reduce((a, b) => a + b, 0);
    const goals = present(days.map((x) => num(x.goal)));
    const goal = goals.length > 0 ? (goals[goals.length - 1] ?? null) : null;
    const hits = days.filter((x) => {
      const s = num(x.steps);
      const g = num(x.goal);
      return s !== null && g !== null && s >= g;
    }).length;
    if (days.length === 1) out.push(hero(fmt(total), 'steps', goal !== null ? `Goal ${fmt(goal)}` : ''));
    else out.push(hero(fmt(total), 'steps', `${fmt(mean(steps))} per day on average`));
    const distances = present(days.map((x) => num(x.distanceMeters)));
    out.push(
      tiles([
        { label: 'Distance', value: distances.length > 0 ? fmtKm(distances.reduce((a, b) => a + b, 0)) : '–' },
        {
          label: 'Goal reached',
          value: goals.length > 0 ? `${String(hits)} of ${String(days.length)}` : '–',
          unit: days.length > 1 ? 'days' : '',
        },
        { label: 'Best day', value: fmt(Math.max(...present(steps))) },
      ]),
    );
    if (days.length > 1) {
      const sec = section('Steps per day');
      add(
        sec,
        chart({
          labels: days.map((x) => dayLong(str(x.date))),
          ticks: rangeTicks(days),
          series: [{ label: 'Steps', color: 'var(--s1)', values: steps }],
          mode: 'bar',
          fmt: (v) => fmt(v),
          axisFmt: (v) => compact(v),
          ref: goal !== null ? { value: goal, label: `Goal ${compact(goal)}` } : null,
        }),
      );
      add(
        sec,
        dataTable(
          ['Day', 'Steps', 'Distance', 'Goal'],
          days.map((x) => [dayLong(str(x.date)), fmt(num(x.steps)), fmtKm(num(x.distanceMeters)), fmt(num(x.goal))]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const weightView: View = (env, data) => {
    const ms = list(rec(data).measurements);
    const out: HTMLElement[] = [header(env, 'Weight', 'scale', periodLabel(env))];
    const withWeight = ms.filter((m) => num(m.weightKg) !== null);
    const last = withWeight[withWeight.length - 1];
    const first = withWeight[0];
    if (!last || !first) {
      out.push(empty('No weigh-ins', 'Garmin has no weight measurements for this period.'));
      return out;
    }
    const latest = num(last.weightKg) ?? 0;
    out.push(hero(fmt(latest, 1), 'kg', `Latest · ${dayLong(str(last.date))}`));
    if (withWeight.length > 1) {
      const diff = latest - (num(first.weightKg) ?? latest);
      const chips = el('div', 'chips');
      add(chips, chip(`${fmtSigned(diff, 1)} kg since ${dayNum(str(first.date) ?? '')}`, 'neutral', dirOf(diff, 0.05)));
      out.push(chips);
    }
    const lastOf = (k: string): Num => {
      for (let i = ms.length - 1; i >= 0; i--) {
        const v = num(ms[i]?.[k]);
        if (v !== null) return v;
      }
      return null;
    };
    const stat = rec(rec(rec(rec(data).statistics).values).weightKg);
    out.push(
      tiles(
        [
          { label: 'BMI', value: fmt(lastOf('bmi'), 1) },
          { label: 'Body fat', value: fmt(lastOf('bodyFatPercent'), 1), unit: '%' },
          {
            label: 'Range',
            value: num(stat.min) === null ? '–' : `${fmt(num(stat.min), 1)}–${fmt(num(stat.max), 1)}`,
            unit: 'kg',
          },
          { label: 'Weigh-ins', value: String(withWeight.length) },
        ].filter((t) => t.value !== '–'),
      ),
    );
    if (withWeight.length > 1) {
      const sec = section('Trend', 'kg');
      add(
        sec,
        chart({
          labels: withWeight.map((m) => dayLong(str(m.date))),
          ticks: withWeight.map((m) => dayNum(str(m.date) ?? '')),
          series: [{ label: 'Weight', color: 'var(--s1)', values: withWeight.map((m) => num(m.weightKg)) }],
          mode: 'line',
          fmt: (v) => `${fmt(v, 1)} kg`,
          axisFmt: (v) => fmt(v, Number.isInteger(v) ? 0 : 1),
        }),
      );
      add(
        sec,
        dataTable(
          ['Date', 'Weight', 'BMI', 'Body fat'],
          withWeight
            .slice()
            .reverse()
            .map((m) => [
              dayLong(str(m.date)),
              `${fmt(num(m.weightKg), 1)} kg`,
              fmt(num(m.bmi), 1),
              num(m.bodyFatPercent) === null ? '–' : `${fmt(num(m.bodyFatPercent), 1)}%`,
            ]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const vo2View: View = (env, data) => {
    const d = rec(data);
    const days = list(d.days);
    const latest = rec(d.latest);
    const out: HTMLElement[] = [header(env, 'VO2 max', 'run', periodLabel(env))];
    const lastKnown = (k: string): Num => {
      for (let i = days.length - 1; i >= 0; i--) {
        const v = num(days[i]?.[k]);
        if (v !== null) return v;
      }
      return null;
    };
    const generic = num(latest.generic) ?? lastKnown('generic');
    const cycling = num(latest.cycling) ?? lastKnown('cycling');
    if (generic === null && cycling === null) {
      out.push(
        empty(
          'No VO2 max estimate',
          'Garmin only estimates VO2 max after qualifying outdoor runs, walks or rides with heart rate.',
        ),
      );
      return out;
    }
    const lastDate = (k: string): string | null => {
      for (let i = days.length - 1; i >= 0; i--) if (num(days[i]?.[k]) !== null) return str(days[i]?.date);
      return null;
    };
    const primary = generic !== null ? 'generic' : 'cycling';
    out.push(
      hero(
        fmt(generic ?? cycling, 1),
        'ml/kg/min',
        `${primary === 'generic' ? 'Running' : 'Cycling'} · updated ${dayLong(lastDate(primary))}`,
      ),
    );
    const firstOf = (k: string): Num => {
      for (const x of days) {
        const v = num(x[k]);
        if (v !== null) return v;
      }
      return null;
    };
    const change = (k: string, current: Num): Delta | null => {
      const f = firstOf(k);
      if (f === null || current === null || days.length < 2) return null;
      const diff = current - f;
      return { text: `${fmtSigned(diff, 1)} in period`, tone: deltaTone(diff, true, 0.2), dir: dirOf(diff, 0.2) };
    };
    out.push(
      tiles([
        { label: 'Running', value: fmt(generic, 1), delta: change('generic', generic) },
        { label: 'Cycling', value: fmt(cycling, 1), delta: change('cycling', cycling) },
      ]),
    );
    if (days.length > 1) {
      const sec = section('Estimates', 'ml/kg/min');
      const series: Series[] = [{ label: 'Running', color: 'var(--s1)', values: days.map((x) => num(x.generic)) }];
      if (present(days.map((x) => num(x.cycling))).length > 0)
        series.push({ label: 'Cycling', color: 'var(--s2)', values: days.map((x) => num(x.cycling)) });
      if (series.length > 1)
        add(sec, legend(series.map((s) => ({ label: s.label, color: s.color, kind: 'line' as const }))));
      add(
        sec,
        chart({
          labels: days.map((x) => dayLong(str(x.date))),
          ticks: days.map((x) => dayNum(str(x.date) ?? '')),
          series,
          mode: 'line',
          connectGaps: true,
          fmt: (v) => fmt(v, 1),
          axisFmt: (v) => fmt(v),
        }),
      );
      add(
        sec,
        dataTable(
          ['Date', 'Running', 'Cycling'],
          days.map((x) => [dayLong(str(x.date)), fmt(num(x.generic), 1), fmt(num(x.cycling), 1)]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const activityIcon = (type: string): string => {
    if (/run/.test(type)) return 'run';
    if (/cycl|bik|rid/.test(type)) return 'bike';
    if (/walk|hik/.test(type)) return 'walk';
    if (/strength|weight|gym/.test(type)) return 'lift';
    if (/swim/.test(type)) return 'swim';
    return 'pulse';
  };
  const pace = (type: string, speedMps: Num, distance: Num, duration: Num): { label: string; value: string } | null => {
    const speed = speedMps ?? (distance !== null && duration !== null && duration > 0 ? distance / duration : null);
    if (speed === null || speed <= 0) return null;
    if (/run|walk|hik/.test(type)) {
      const secPerKm = 1000 / speed;
      const m = Math.floor(secPerKm / 60);
      const s = Math.round(secPerKm % 60);
      return { label: 'Avg pace', value: `${String(m)}:${String(s === 60 ? 59 : s).padStart(2, '0')} /km` };
    }
    return { label: 'Avg speed', value: `${fmt(speed * 3.6, 1)} km/h` };
  };

  const activitiesView: View = (env, data) => {
    const d = rec(data);
    const acts = list(d.activities);
    const out: HTMLElement[] = [header(env, 'Activities', 'run', periodLabel(env))];
    if (acts.length === 0) {
      out.push(empty('No activities', 'No recorded activities in this period.'));
      return out;
    }
    const dur = acts.reduce((a, x) => a + (num(x.durationSeconds) ?? 0), 0);
    const dist = acts.reduce((a, x) => a + (num(x.distanceMeters) ?? 0), 0);
    const kcal = acts.reduce((a, x) => a + (num(x.calories) ?? 0), 0);
    const pg = rec(d.pagination);
    out.push(
      hero(
        String(acts.length),
        acts.length === 1 ? 'activity' : 'activities',
        pg.hasMore === true ? 'More are available' : '',
      ),
    );
    out.push(
      tiles([
        { label: 'Total time', value: fmtDuration(dur) },
        { label: 'Distance', value: dist > 0 ? fmtKm(dist) : '–' },
        { label: 'Calories', value: kcal > 0 ? fmt(kcal) : '–', unit: 'kcal' },
      ]),
    );
    const sec = section('Recent');
    const listEl = el('div', 'acts');
    for (const a of acts.slice(0, 12)) {
      const type = str(a.type) ?? 'other';
      const row = el('div', 'act');
      const ic = el('div', 'act-icon');
      add(ic, icon(activityIcon(type), 18));
      const mid = el('div');
      mid.style.minWidth = '0';
      add(mid, el('div', 'act-name', str(a.name) ?? humanize(type)));
      add(mid, el('div', 'act-meta', `${humanize(type)} · ${fmtDateTime(str(a.startTime))}`));
      const right = el('div', 'act-stats');
      const distance = num(a.distanceMeters);
      add(
        right,
        el('b', '', distance !== null && distance > 0 ? fmtKm(distance) : fmtDuration(num(a.durationSeconds))),
      );
      const meta: string[] = [];
      if (distance !== null && distance > 0) meta.push(fmtDuration(num(a.durationSeconds)));
      if (num(a.averageHeartRateBpm) !== null) meta.push(`${fmt(num(a.averageHeartRateBpm))} bpm`);
      add(right, el('div', '', meta.join(' · ')));
      add(row, ic, mid, right);
      add(listEl, row);
    }
    add(sec, listEl);
    out.push(sec);
    return out;
  };

  const activityDetailsView: View = (env, data) => {
    const a = rec(data);
    const type = str(a.type) ?? 'other';
    const out: HTMLElement[] = [header(env, humanize(type), activityIcon(type), fmtDateTime(str(a.startTime)))];
    if (!isRec(data)) {
      out.push(empty('Activity not found', 'Garmin did not return this activity.'));
      return out;
    }
    const distance = num(a.distanceMeters);
    const duration = num(a.durationSeconds);
    if (distance !== null && distance > 0)
      out.push(hero(fmt(distance / 1000, 2), 'km', `${str(a.name) ?? ''} · ${fmtDuration(duration)}`));
    else out.push(hero(fmtDuration(duration), '', str(a.name) ?? ''));
    const p = pace(type, num(a.averageSpeedMps), distance, duration);
    const specs: TileSpec[] = [{ label: 'Duration', value: fmtDuration(duration) }];
    if (p) specs.push({ label: p.label, value: p.value });
    specs.push(
      { label: 'Avg heart rate', value: fmt(num(a.averageHeartRateBpm)), unit: 'bpm' },
      { label: 'Max heart rate', value: fmt(num(a.maxHeartRateBpm)), unit: 'bpm' },
      { label: 'Calories', value: fmt(num(a.calories)), unit: 'kcal' },
    );
    if (num(a.elevationGainMeters) !== null)
      specs.push({ label: 'Elevation gain', value: fmt(num(a.elevationGainMeters)), unit: 'm' });
    if (num(a.maxSpeedMps) !== null)
      specs.push({ label: 'Max speed', value: fmt((num(a.maxSpeedMps) ?? 0) * 3.6, 1), unit: 'km/h' });
    out.push(tiles(specs));
    const aerobic = num(a.trainingEffectAerobic);
    const anaerobic = num(a.trainingEffectAnaerobic);
    if (aerobic !== null || anaerobic !== null) {
      const teLabel = (v: Num) => {
        if (v === null) return '';
        if (v < 1) return 'No benefit';
        if (v < 2) return 'Minor';
        if (v < 3) return 'Maintaining';
        if (v < 4) return 'Improving';
        if (v < 5) return 'Highly improving';
        return 'Overreaching';
      };
      const sec = section('Training effect', '0–5');
      add(
        sec,
        tiles([
          { label: `Aerobic · ${teLabel(aerobic)}`, value: fmt(aerobic, 1) },
          { label: `Anaerobic · ${teLabel(anaerobic)}`, value: fmt(anaerobic, 1) },
        ]),
      );
      (sec.lastElementChild as HTMLElement).style.marginTop = '0';
      out.push(sec);
    }
    return out;
  };

  const TRAINING_METHODS: Record<string, string> = {
    hr_max: '% of max heart rate',
    hr_reserve: '% of heart rate reserve',
    lactate_threshold: '% of lactate threshold',
  };
  const bpmRange = (low: Num, high: Num): string =>
    low === null ? '–' : high === null ? `${fmt(low)}+` : `${fmt(low)}–${fmt(high)}`;

  const hrZonesView: View = (env, data) => {
    const sets = list(rec(data).zoneSets);
    const first = sets[0];
    const out: HTMLElement[] = [header(env, 'Heart rate zones', 'heart', '')];
    if (!first) {
      out.push(empty('No zones configured', 'Set heart rate zones in Garmin Connect or on your device.'));
      return out;
    }
    const method = str(first.trainingMethod);
    out.push(
      hero(
        fmt(num(first.maxHeartRateBpm)),
        'bpm',
        `Max heart rate${method !== null ? ` · zones as ${TRAINING_METHODS[method] ?? humanize(method)}` : ''}`,
      ),
    );
    out.push(
      tiles(
        [
          { label: 'Resting', value: fmt(num(first.restingHeartRateBpm)), unit: 'bpm' },
          { label: 'Lactate threshold', value: fmt(num(first.lactateThresholdBpm)), unit: 'bpm' },
        ].filter((t) => t.value !== '–'),
      ),
    );
    for (const set of sets) {
      const zones = list(set.zones);
      const sec = section(`${humanize(str(set.sport) ?? 'default')} zones`, 'bpm');
      add(
        sec,
        tiles(
          zones.map((z) => ({
            label: `Zone ${fmt(num(z.zone))}`,
            value: bpmRange(num(z.lowBpm), num(z.highBpm)),
            unit: 'bpm',
          })),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const spo2View: View = (env, data) => {
    const out: HTMLElement[] = [header(env, 'Blood oxygen', 'pulse', periodLabel(env))];
    if (!isRec(data)) {
      out.push(empty('No SpO2 readings', 'Pulse Ox may be off on your device, or it has not synced yet.'));
      return out;
    }
    const d = rec(data);
    const avg = num(d.averagePercent);
    out.push(hero(fmt(avg ?? num(d.latestPercent)), '%', avg !== null ? 'Daily average' : 'Latest reading'));
    out.push(
      tiles(
        [
          { label: 'Lowest', value: fmt(num(d.lowestPercent)), unit: '%' },
          {
            label: 'Latest',
            value: fmt(num(d.latestPercent)),
            unit: '%',
            title: fmtDateTime(str(d.latestTime)),
          },
          { label: 'During sleep', value: fmt(num(d.sleepAveragePercent)), unit: '%' },
          { label: '7-day average', value: fmt(num(d.sevenDayAveragePercent)), unit: '%' },
        ].filter((t) => t.value !== '–'),
      ),
    );
    const hourly = list(d.hourly);
    if (hourly.length > 1) {
      const sec = section('Hourly average', '%');
      const s = sampleSeries(hourly);
      const lowest = Math.min(...present(s.values), 90);
      add(
        sec,
        chart({
          labels: s.labels,
          ticks: s.ticks,
          series: [{ label: 'SpO2', color: 'var(--s1)', values: s.values }],
          mode: 'line',
          connectGaps: true,
          domain: [Math.floor(lowest / 5) * 5, 100],
          fmt: (v) => `${fmt(v)}%`,
          axisFmt: (v) => fmt(v),
        }),
      );
      add(
        sec,
        dataTable(
          ['Time', 'SpO2'],
          hourly.map((h) => [fmtClock(str(h.timestamp)), `${fmt(num(h.value))}%`]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const fmtMl = (ml: Num): string => (ml === null ? '–' : ml >= 1000 ? `${fmt(ml / 1000, 2)} L` : `${fmt(ml)} ml`);

  const hydrationView: View = (env, data) => {
    const d = rec(data);
    const days = list(d.days);
    const out: HTMLElement[] = [header(env, 'Hydration', 'pulse', periodLabel(env))];
    const intake = days.map((x) => num(x.intakeMl));
    if (present(intake).length === 0) {
      out.push(empty('Nothing logged', 'No fluid intake was logged in Garmin Connect for this period.'));
      return out;
    }
    const goals = present(days.map((x) => num(x.goalMl)));
    const goal = goals[goals.length - 1] ?? null;
    const total = num(d.totalIntakeMl) ?? present(intake).reduce((a, b) => a + b, 0);
    const cov = rec(env.coverage);
    const requested = num(cov.requestedDays) ?? days.length;
    if (requested <= 1) {
      const one = days[0] ?? {};
      out.push(hero(fmtMl(num(one.intakeMl)), '', goal !== null ? `Goal ${fmtMl(goal)}` : ''));
    } else {
      out.push(hero(fmtMl(total), '', `${fmtMl(mean(intake))} per logged day on average`));
    }
    const sweat = present(days.map((x) => num(x.sweatLossMl)));
    out.push(
      tiles(
        [
          {
            label: 'Goal reached',
            value: goals.length > 0 ? `${fmt(num(d.daysGoalMet))} of ${String(days.length)}` : '–',
            unit: 'days',
          },
          { label: 'Sweat loss', value: sweat.length > 0 ? fmtMl(sweat.reduce((a, b) => a + b, 0)) : '–' },
          { label: 'Days logged', value: `${String(days.length)} of ${String(requested)}` },
        ].filter((t) => t.value !== '–'),
      ),
    );
    if (days.length > 1) {
      const sec = section('Intake per day', 'ml');
      add(
        sec,
        chart({
          labels: days.map((x) => dayLong(str(x.date))),
          ticks: rangeTicks(days),
          series: [{ label: 'Intake', color: 'var(--s1)', values: intake }],
          mode: 'bar',
          fmt: (v) => fmtMl(v),
          axisFmt: (v) => compact(v),
          ref: goal !== null ? { value: goal, label: `Goal ${fmtMl(goal)}` } : null,
        }),
      );
      add(
        sec,
        dataTable(
          ['Day', 'Intake', 'Goal', 'Sweat loss'],
          days.map((x) => [
            dayLong(str(x.date)),
            fmtMl(num(x.intakeMl)),
            fmtMl(num(x.goalMl)),
            fmtMl(num(x.sweatLossMl)),
          ]),
        ),
      );
      out.push(sec);
    }
    return out;
  };

  const nutritionView: View = (env, data) => {
    const out: HTMLElement[] = [header(env, 'Nutrition', 'bolt', periodLabel(env))];
    if (!isRec(data)) {
      out.push(empty('Nothing logged', 'No food was logged in Garmin Connect for this day.'));
      return out;
    }
    const d = rec(data);
    const t = rec(d.totals);
    const g = rec(d.goals);
    const derived = rec(d.derived);
    const goal = num(g.adjustedCalories) ?? num(g.calories);
    const remaining = num(derived.caloriesRemaining);
    const caption =
      goal === null
        ? 'Logged today'
        : remaining !== null && remaining >= 0
          ? `of ${fmt(goal)} goal · ${fmt(remaining)} remaining`
          : `of ${fmt(goal)} goal · ${fmt(Math.abs(remaining ?? 0))} over`;
    out.push(hero(fmt(num(t.calories)), 'kcal', caption));
    const macros = [
      { key: 'carbsGrams', goalKey: 'carbsGrams', label: 'Carbs', kcal: 4, color: 'var(--s1)', ink: '#ffffff' },
      { key: 'proteinGrams', goalKey: 'proteinGrams', label: 'Protein', kcal: 4, color: 'var(--s3)', ink: '#00261c' },
      { key: 'fatGrams', goalKey: 'fatGrams', label: 'Fat', kcal: 9, color: 'var(--s2)', ink: '#2a1206' },
    ];
    const parts = macros
      .map((m) => {
        const grams = num(t[m.key]);
        return { label: m.label, value: (grams ?? 0) * m.kcal, color: m.color, ink: m.ink, text: `${fmt(grams)} g` };
      })
      .filter((p) => p.value > 0);
    if (parts.length > 0) {
      const sec = section('Calories by macro');
      add(sec, legend(parts.map((p) => ({ label: p.label, color: p.color, kind: 'bar' as const, value: p.text }))));
      add(sec, segmentedBar(parts));
      out.push(sec);
    }
    out.push(
      tiles(
        macros.map((m) => {
          const grams = num(t[m.key]);
          const target = num(g[m.goalKey]);
          return {
            label: target !== null ? `${m.label} · goal ${fmt(target)} g` : m.label,
            value: fmt(grams),
            unit: 'g',
          };
        }),
      ),
    );
    const meals = list(d.meals);
    if (meals.length > 0) {
      const sec = section('Meals');
      const listEl = el('div', 'acts');
      for (const meal of meals) {
        const foods = list(meal.foods);
        const row = el('div', 'act');
        const ic = el('div', 'act-icon');
        add(ic, icon('bolt', 18));
        const mid = el('div');
        mid.style.minWidth = '0';
        add(mid, el('div', 'act-name', str(meal.name) ?? 'Meal'));
        const names = foods.map((f) => str(f.name)).filter((n): n is string => n !== null);
        add(mid, el('div', 'act-meta', names.length > 0 ? names.join(', ') : `${String(foods.length)} items`));
        const right = el('div', 'act-stats');
        const mt = rec(meal.totals);
        add(right, el('b', '', `${fmt(num(mt.calories))} kcal`));
        add(
          right,
          el('div', '', `C ${fmt(num(mt.carbsGrams))} · P ${fmt(num(mt.proteinGrams))} · F ${fmt(num(mt.fatGrams))}`),
        );
        add(row, ic, mid, right);
        add(listEl, row);
      }
      add(sec, listEl);
      out.push(sec);
    }
    return out;
  };

  const cycleView: View = (env, data) => {
    const out: HTMLElement[] = [header(env, 'Menstrual cycle', 'moon', periodLabel(env))];
    if (!isRec(data)) {
      out.push(empty('No cycle data', 'Cycle tracking may not be set up in Garmin Connect.'));
      return out;
    }
    const c = rec(data);
    const derived = rec(c.derived);
    const day = num(c.dayInCycle);
    const length = num(c.predictedCycleLengthDays);
    const phase = str(derived.phase);
    if (c.pregnancyCycle === true) {
      out.push(hero(fmt(num(c.pregnancyWeek)), 'weeks', 'Pregnancy tracking'));
      out.push(tiles([{ label: 'Due date', value: dayLong(str(c.dueDate)) }].filter((x) => x.value !== '–')));
      return out;
    }
    out.push(
      hero(
        day === null ? '–' : `Day ${fmt(day)}`,
        length !== null ? `of ${fmt(length)}` : '',
        phase !== null ? `${humanize(phase)} phase (estimated)` : '',
      ),
    );
    const chips = el('div', 'chips');
    if (derived.inFertileWindow === true) add(chips, chip('In fertile window', 'neutral', 'info'));
    if (c.predictedCycle === true) add(chips, chip('Predicted cycle', 'neutral'));
    if (chips.childElementCount > 0) out.push(chips);
    const period = num(c.periodLengthDays);
    const luteal = num(c.lutealPhaseStartDay);
    if (length !== null && period !== null && luteal !== null && luteal > period && length >= luteal) {
      const sec = section('Cycle', day !== null ? `today is day ${fmt(day)}` : '');
      add(
        sec,
        segmentedBar([
          { label: 'Menstrual', value: period, color: 'var(--s2)', ink: '#2a1206', text: `Days 1–${fmt(period)}` },
          {
            label: 'Follicular',
            value: luteal - 1 - period,
            color: 'var(--s3)',
            ink: '#00261c',
            text: `Days ${fmt(period + 1)}–${fmt(luteal - 1)}`,
          },
          {
            label: 'Luteal',
            value: length - luteal + 1,
            color: 'var(--s7)',
            ink: '#ffffff',
            text: `Days ${fmt(luteal)}–${fmt(length)}`,
          },
        ]),
      );
      add(
        sec,
        legend([
          { label: 'Menstrual', color: 'var(--s2)', kind: 'bar' },
          { label: 'Follicular', color: 'var(--s3)', kind: 'bar' },
          { label: 'Luteal', color: 'var(--s7)', kind: 'bar' },
        ]),
      );
      out.push(sec);
    }
    const fws = num(c.fertileWindowStartDay);
    const fwl = num(c.fertileWindowLengthDays);
    const until = num(derived.daysUntilNextPeriod);
    out.push(
      tiles(
        [
          {
            label: 'Next period',
            value: dayLong(str(derived.nextPeriodDate)),
            title: until !== null ? `In ${fmt(until)} days` : '',
          },
          { label: 'Predicted ovulation', value: dayLong(str(c.predictedOvulationDate)) },
          {
            label: 'Fertile window',
            value: fws !== null && fwl !== null ? `Days ${fmt(fws)}–${fmt(fws + fwl - 1)}` : '–',
          },
          { label: 'Cycle started', value: dayLong(str(c.cycleStartDate)) },
        ].filter((x) => x.value !== '–'),
      ),
    );
    return out;
  };

  const wellnessView: View = (env, data) => {
    const acts = list(rec(data).activities);
    const out: HTMLElement[] = [header(env, 'Wellness sessions', 'pulse', periodLabel(env))];
    if (acts.length === 0) {
      out.push(empty('No sessions', 'No Health Snapshot or other wellness sessions in this period.'));
      return out;
    }
    const latest = acts[acts.length - 1] ?? {};
    out.push(
      hero(
        String(acts.length),
        acts.length === 1 ? 'session' : 'sessions',
        `Latest · ${fmtDateTime(str(latest.startTime) ?? str(latest.date))}`,
      ),
    );
    const metric = (a: Rec, type: string): Num => num(list(a.metrics).find((m) => str(m.type) === type)?.average);
    const units: Record<string, string> = {
      heart_rate: 'bpm',
      stress: '',
      respiration: 'brpm',
      spo2: '%',
      rmssd_hrv: 'ms',
      sdrr_hrv: 'ms',
    };
    const specs = list(latest.metrics)
      .filter((m) => num(m.average) !== null)
      .slice(0, 6)
      .map((m) => {
        const type = str(m.type) ?? '';
        const label = type === 'rmssd_hrv' ? 'HRV (RMSSD)' : type === 'spo2' ? 'SpO2' : humanize(type);
        return { label, value: fmt(num(m.average)), unit: units[type] ?? '' };
      });
    if (specs.length > 0) {
      const sec = section('Latest session', 'averages');
      add(sec, tiles(specs));
      (sec.lastElementChild as HTMLElement).style.marginTop = '0';
      out.push(sec);
    }
    const sec = section('Sessions');
    const listEl = el('div', 'acts');
    for (const a of acts.slice().reverse().slice(0, 12)) {
      const type = str(a.type);
      const row = el('div', 'act');
      const ic = el('div', 'act-icon');
      add(ic, icon('pulse', 18));
      const mid = el('div');
      mid.style.minWidth = '0';
      add(mid, el('div', 'act-name', str(a.name) ?? (type !== null ? humanize(type) : 'Session')));
      add(mid, el('div', 'act-meta', fmtDateTime(str(a.startTime) ?? str(a.date))));
      const right = el('div', 'act-stats');
      add(right, el('b', '', fmtDuration(num(a.durationSeconds))));
      const hr = metric(a, 'heart_rate');
      add(right, el('div', '', hr !== null ? `${fmt(hr)} bpm` : ''));
      add(row, ic, mid, right);
      add(listEl, row);
    }
    add(sec, listEl);
    out.push(sec);
    return out;
  };

  const weightGoalView: View = (env, data) => {
    const out: HTMLElement[] = [header(env, 'Weight goal', 'scale', periodLabel(env))];
    if (!isRec(data)) {
      out.push(empty('No weight goal', 'Set a weight goal in Garmin Connect to track progress here.'));
      return out;
    }
    const g = rec(data);
    const derived = rec(g.derived);
    const goal = num(g.goalKg);
    const low = num(g.rangeLowKg);
    const high = num(g.rangeHighKg);
    const since = str(g.goalStartDate);
    if (goal !== null) out.push(hero(fmt(goal, 1), 'kg', since !== null ? `Goal since ${dayLong(since)}` : 'Goal'));
    else out.push(hero(`${fmt(low, 1)}–${fmt(high, 1)}`, 'kg', 'Target range'));
    const diff = num(derived.differenceFromGoalKg);
    if (diff !== null) {
      const chips = el('div', 'chips');
      const text =
        Math.abs(diff) < 0.05 ? 'At your goal' : `${fmt(Math.abs(diff), 1)} kg ${diff > 0 ? 'above' : 'below'} goal`;
      add(chips, chip(text, 'neutral', Math.abs(diff) < 0.05 ? 'check' : diff > 0 ? 'up' : 'down'));
      out.push(chips);
    }
    out.push(
      tiles(
        [
          {
            label: 'Latest weigh-in',
            value: fmt(num(derived.latestWeightKg), 1),
            unit: 'kg',
            title: dayLong(str(derived.latestWeightDate)),
          },
          {
            label: 'Target range',
            value: low !== null && high !== null ? `${fmt(low, 1)}–${fmt(high, 1)}` : '–',
            unit: 'kg',
          },
          { label: 'Goal ends', value: dayLong(str(g.goalEndDate)) },
        ].filter((x) => x.value !== '–'),
      ),
    );
    return out;
  };

  const settingsView: View = (env, data) => {
    const out: HTMLElement[] = [header(env, 'Garmin settings', 'info', '')];
    if (!isRec(data)) {
      out.push(empty('No settings', 'Garmin returned no settings for this account.'));
      return out;
    }
    const s = rec(data);
    const label = (v: unknown) => {
      const t = str(v);
      return t === null ? '–' : humanize(t);
    };
    const timeFormat = (v: unknown) => {
      const t = str(v);
      if (t === null) return '–';
      if (/twenty_?four|24/.test(t)) return '24-hour';
      if (/twelve|12/.test(t)) return '12-hour';
      return humanize(t.replace(/^time_?/, ''));
    };
    const dateFormat = (v: unknown) => {
      const t = str(v);
      if (t === null) return '–';
      const parts = /^(d+|m+|y+)(d+|m+|y+)(d+|m+|y+)$/i.exec(t);
      return parts ? parts.slice(1).join('/').toUpperCase() : t.toUpperCase();
    };
    out.push(
      tiles(
        [
          { label: 'Units', value: label(s.measurementSystem) },
          { label: 'Time zone', value: str(s.timeZone) ?? '–' },
          { label: 'Language', value: str(s.locale) ?? '–' },
          { label: 'Week starts', value: label(s.firstDayOfWeek) },
          { label: 'Time format', value: timeFormat(s.timeFormat) },
          { label: 'Date format', value: dateFormat(s.dateFormat) },
          { label: 'Hydration unit', value: label(s.hydrationUnit) },
          { label: 'Glucose unit', value: label(s.glucoseUnit) },
        ].filter((x) => x.value !== '–'),
      ),
    );
    const training = Array.isArray(s.trainingDays)
      ? s.trainingDays.filter((d): d is string => typeof d === 'string')
      : [];
    const long = Array.isArray(s.longTrainingDays)
      ? s.longTrainingDays.filter((d): d is string => typeof d === 'string')
      : [];
    if (training.length > 0 || long.length > 0) {
      const sec = section('Training days', long.length > 0 ? 'long day marked' : '');
      const chips = el('div', 'chips');
      for (const day of ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']) {
        const isLong = long.includes(day);
        const on = isLong || training.includes(day);
        add(chips, chip(humanize(day).slice(0, 3), on ? 'good' : 'neutral', isLong ? 'run' : on ? 'check' : undefined));
      }
      add(sec, chips);
      out.push(sec);
    }
    if (s.wheelchairMode === true) {
      const chips = el('div', 'chips');
      add(chips, chip('Wheelchair mode on', 'neutral', 'info'));
      out.push(chips);
    }
    return out;
  };

  const VIEWS: Record<string, View> = {
    'hr-zones': hrZonesView,
    spo2: spo2View,
    hydration: hydrationView,
    nutrition: nutritionView,
    cycle: cycleView,
    wellness: wellnessView,
    'weight-goal': weightGoalView,
    settings: settingsView,
    'fitness-age': fitnessAgeView,
    sleep: sleepView,
    'sleep-patterns': sleepPatternsView,
    weekly: weeklyView,
    daily: dailyView,
    'body-battery': bodyBatteryView,
    'heart-rate': heartRateView,
    hrv: hrvView,
    stress: stressView,
    steps: stepsView,
    weight: weightView,
    vo2: vo2View,
    activities: activitiesView,
    'activity-details': activityDetailsView,
  };

  // ---------- render ----------
  let lastResult: Rec | null = null;
  let lastWidth = 0;

  const renderSkeleton = (): void => {
    const wrap = el('div');
    wrap.setAttribute('aria-busy', 'true');
    const line = (w: string, h: number, mt = 0) => {
      const s = el('div', 'sk');
      s.style.width = w;
      s.style.height = `${String(h)}px`;
      s.style.marginTop = `${String(mt)}px`;
      return s;
    };
    add(wrap, line('34%', 12), line('48%', 46, 16), line('62%', 12, 10));
    const grid = el('div', 'tiles');
    for (let i = 0; i < 3; i++) add(grid, line('100%', 58));
    add(wrap, grid, line('100%', 140, 18));
    app.replaceChildren(wrap);
  };

  const renderError = (result: Rec): void => {
    let message = 'The request failed.';
    let code = '';
    for (const c of list(result.content)) {
      const text = str(c.text);
      if (text === null) continue;
      try {
        const parsed = rec(rec(JSON.parse(text) as unknown).error);
        message = str(parsed.message) ?? text;
        code = str(parsed.code) ?? '';
      } catch {
        message = text;
      }
    }
    const box = el('div', 'error');
    const ic = el('div', 'error-icon');
    add(ic, icon('alert', 20));
    const body = el('div');
    add(body, el('div', 'empty-title', 'Could not load your Garmin data'));
    add(body, el('div', '', message));
    if (code !== '') add(body, el('code', '', code));
    add(box, ic, body);
    app.replaceChildren(box);
  };

  const render = (result: Rec): void => {
    lastResult = result;
    lastWidth = app.clientWidth;
    hideTip();
    if (result.isError === true) {
      renderError(result);
      return;
    }
    let env = rec(result.structuredContent);
    if (Object.keys(env).length === 0) {
      for (const c of list(result.content)) {
        const text = str(c.text);
        if (text === null) continue;
        try {
          env = rec(JSON.parse(text) as unknown);
        } catch {
          /* not JSON */
        }
      }
    }
    timeZone = str(env.timezone) ?? timeZone;
    const fn = VIEWS[view];
    const nodes = fn ? fn(env, env.data) : [empty('Unsupported view', view)];
    app.replaceChildren(...nodes, ...footer(env));
  };

  // ---------- host bridge (MCP Apps, JSON-RPC over postMessage) ----------
  let nextId = 1;
  const pending = new Map<number, (value: Rec) => void>();
  const post = (message: Rec): void => {
    window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  };
  const request = (method: string, params: Rec): Promise<Rec> =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      post({ id, method, params });
    });
  const notify = (method: string, params: Rec = {}): void => {
    post({ method, params });
  };

  const applyContext = (ctx: Rec): void => {
    const root = doc.documentElement;
    const theme = str(ctx.theme);
    if (theme === 'dark' || theme === 'light') root.setAttribute('data-theme', theme);
    const styles = rec(ctx.styles);
    for (const [k, v] of Object.entries(rec(styles.variables))) {
      if (k.startsWith('--') && typeof v === 'string' && v !== '') root.style.setProperty(k, v);
    }
    const fonts = str(rec(styles.css).fonts);
    if (fonts !== null) {
      let tag = doc.getElementById('host-fonts');
      if (!tag) {
        tag = el('style');
        tag.id = 'host-fonts';
        add(doc.head, tag);
      }
      tag.textContent = fonts;
    }
    const loc = str(ctx.locale);
    if (loc !== null) locale = loc;
    if (lastResult && (theme !== null || loc !== null)) render(lastResult);
  };

  const respond = (id: unknown, result: Rec): void => {
    post({ id, result });
  };

  // Desktop hosts post from the parent frame. Mobile WebViews may deliver through a native bridge, where the
  // source is null, so accept that too. Other frames can never inject data: messages must be JSON-RPC.
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window.parent && event.source !== null) return;
    const msg = rec(event.data);
    if (msg.jsonrpc !== '2.0') return;
    const method = str(msg.method);
    if (method === null) {
      if (typeof msg.id === 'number') {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        if (resolve) resolve(rec(msg.result));
      }
      return;
    }
    const params = rec(msg.params);
    switch (method) {
      case 'ui/notifications/tool-result':
        render(params);
        break;
      case 'ui/notifications/tool-input':
        if (!lastResult) renderSkeleton();
        break;
      case 'ui/notifications/tool-cancelled':
        if (!lastResult) app.replaceChildren(empty('Cancelled', 'The request was cancelled.'));
        break;
      case 'ui/notifications/host-context-changed':
        applyContext(params);
        break;
      case 'ui/resource-teardown':
      case 'ping':
        respond(msg.id, {});
        break;
      default:
        if (msg.id !== undefined) post({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  });

  // size reporting
  let lastW = 0;
  let lastH = 0;
  let scheduled = false;
  const reportSize = (): void => {
    scheduled = false;
    const html = doc.documentElement;
    const prev = html.style.height;
    html.style.height = 'max-content';
    const height = Math.ceil(html.getBoundingClientRect().height);
    html.style.height = prev;
    const width = Math.ceil(window.innerWidth);
    if (width === lastW && height === lastH) return;
    lastW = width;
    lastH = height;
    notify('ui/notifications/size-changed', { width, height });
    const sdk = rec((window as unknown as Rec).openai);
    if (typeof sdk.notifyIntrinsicHeight === 'function') {
      (sdk.notifyIntrinsicHeight as (h: number) => void).call(sdk, height);
    }
  };
  const scheduleSize = (): void => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(reportSize);
  };
  const ro = new ResizeObserver(scheduleSize);
  ro.observe(doc.documentElement);
  ro.observe(doc.body);

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (lastResult && Math.abs(app.clientWidth - lastWidth) > 8) render(lastResult);
    }, 120);
  });

  // theme fallback before the host answers
  if (window.matchMedia('(prefers-color-scheme: dark)').matches) doc.documentElement.setAttribute('data-theme', 'dark');
  renderSkeleton();

  let initialized = false;
  const markInitialized = (): void => {
    if (initialized) return;
    initialized = true;
    notify('ui/notifications/initialized');
  };
  void request('ui/initialize', {
    appInfo: { name: 'garmin-mcp', version: '1' },
    appCapabilities: { availableDisplayModes: ['inline'] },
    protocolVersion: PROTOCOL_VERSION,
  }).then((result) => {
    applyContext(rec(result.hostContext));
    markInitialized();
  });
  // If the handshake reply never arrives, still tell the host the card is ready so it sends the result.
  window.setTimeout(markInitialized, 2500);

  // Hosts that expose the result as globals (window.openai), as some mobile clients do, instead of or as
  // well as sending ui/notifications/tool-result.
  let lastGlobalOutput: unknown = null;
  const readGlobals = (): void => {
    const g = rec((window as unknown as Rec).openai);
    const theme = str(g.theme);
    const loc = str(g.locale);
    if (theme !== null || loc !== null) applyContext({ theme, locale: loc });
    const output = g.toolOutput;
    if (isRec(output) && Object.keys(output).length > 0 && output !== lastGlobalOutput) {
      lastGlobalOutput = output;
      render({ structuredContent: output });
    }
  };
  window.addEventListener('openai:set_globals', readGlobals);
  readGlobals();

  // Never spin forever: say so if no result shows up.
  window.setTimeout(() => {
    readGlobals();
    if (!lastResult) {
      app.replaceChildren(
        empty(
          'The card did not receive data',
          'Your chat app did not pass the result to this card. The answer text has the details.',
        ),
      );
    }
  }, 20_000);
}
