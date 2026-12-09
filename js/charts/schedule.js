import { E, M, frame, emptyNote, makeTip, tipTitle, tipRow, shortDate, longDate } from './core.js';
import { offsetMin, toWall, wallClock } from './wallclock.js';

// clock time at the place the session was recorded (see wallclock.js)
const clock = (s, ms) => wallClock(toWall(ms, offsetMin(s, ms)));
const hourLabel = (h) => `${String(((Math.round(h) % 24) + 24) % 24).padStart(2, '0')}:00`;
const durLabel = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};

// Sleep schedule: one rounded bar per night from bedtime down to wake time,
// so bed/wake consistency is visible at a glance. Time flows downward (bed at
// the top), sessions are placed on an hours-since-previous-noon scale so
// nights that straddle midnight stay contiguous.
// sessions: [{dateIso, startMs, endMs}] (naps/extra sessions get their own bar)
// nightDates: every date that has a night in the totals, so nights the
// chart can't place are listed below it instead of silently missing.
export function sleepSchedule(container, { sessions, height = 240, color, nightDates = [] }) {
  const ses = (sessions || []).filter((s) => s.endMs > s.startMs);
  if (!ses.length) return emptyNote(container, 'No sleep sessions in this range.');
  const { svg, pw, ph } = frame(container, height);
  const tip = makeTip(container);

  // hours since MIDNIGHT starting the day before the night's date (so noon
  // the evening before = 12, midnight = 24, 7 am = 31; hourLabel(h) prints
  // h mod 24), both in the session's own wall-clock time — a night in another
  // time zone still sits at the hours the clock there showed. (This used to
  // anchor at noon, which shifted every label by 12 h and dropped nights that
  // began before midnight via the 12..44 filter below.)
  const rel = (s, ms) => {
    const anchor = Date.parse(s.dateIso + 'T00:00:00Z') - 86400000;
    return (toWall(ms, offsetMin(s, ms)) - anchor) / 3600000;
  };
  // start at the start clock, then add elapsed time: subtracting two
  // different zones' clocks can make a cross-zone night negative
  const all = ses.map((s) => { const y0 = rel(s, s.startMs); return { s, y0, y1: y0 + (s.endMs - s.startMs) / 3600000 }; });
  const inWindow = (b) => b.y0 >= 12 && b.y1 <= 48; // noon the day before … midnight
  const bars = all.filter(inWindow);
  noteMissing(container, all.filter((b) => !inWindow(b)), nightDates, new Set(ses.map((s) => s.dateIso)));
  if (!bars.length) return emptyNote(container, 'No sleep sessions in this range.');
  const lo = Math.floor(Math.min(...bars.map((b) => b.y0)) - 0.5);
  const hi = Math.ceil(Math.max(...bars.map((b) => b.y1)) + 0.5);
  const Y = (h) => M.t + ((h - lo) / (hi - lo)) * ph; // earlier hour = higher up

  // horizontal hour grid (2h steps), labels on the left like the y-axis
  const step = hi - lo > 12 ? 3 : 2;
  for (let h = Math.ceil(lo); h <= hi; h++) {
    if (h % step !== 0) continue;
    const y = Y(h);
    E('line', { x1: M.l, x2: M.l + pw, y1: y, y2: y, class: 'gridline' }, svg);
    E('text', { x: M.l - 8, y: y + 3.5, 'text-anchor': 'end', class: 'axis-text' }, svg)
      .textContent = hourLabel(h);
  }

  // one band per CALENDAR day from the first night to the last, so weeks
  // without data show as empty space instead of being squeezed out
  const seen = [...new Set([...bars.map((b) => b.s.dateIso), ...nightDates])].sort();
  const dates = [];
  for (let t = Date.parse(seen[0] + 'T00:00:00Z'); t <= Date.parse(seen[seen.length - 1] + 'T00:00:00Z'); t += 86400000) {
    dates.push(new Date(t).toISOString().slice(0, 10));
  }
  const band = pw / dates.length;
  const barW = Math.min(16, Math.max(3, band - 4));
  const xOf = new Map(dates.map((d, i) => [d, M.l + i * band + (band - barW) / 2]));

  for (const b of bars) {
    const x = xOf.get(b.s.dateIso);
    const y = Y(b.y0);
    const hgt = Math.max(2, Y(b.y1) - y);
    const r = Math.min(barW / 2, hgt / 2);
    const kind = b.s.nap ? 'nap' : 'night';
    // a session that crossed time zones names both clocks (a flight nap can
    // "end" at an earlier local time than it started)
    const z = (m) => `UTC${m >= 0 ? '+' : '−'}${Math.abs(m / 60)}`;
    const cross = Number.isFinite(b.s.tzStartOffsetMin) && Number.isFinite(b.s.tzOffsetMin)
      && b.s.tzStartOffsetMin !== b.s.tzOffsetMin;
    const span = cross
      ? `${clock(b.s, b.s.startMs)} (${z(b.s.tzStartOffsetMin)}) – ${clock(b.s, b.s.endMs)} (${z(b.s.tzOffsetMin)})`
      : `${clock(b.s, b.s.startMs)} – ${clock(b.s, b.s.endMs)}`;
    const rect = E('rect', {
      x, y, width: barW, height: hgt, rx: r,
      // naps: same colour, faded and outlined, so they don't read as nights
      style: `fill:${color || 'var(--sleep-light)'}` + (b.s.nap ? ';fill-opacity:0.35;stroke:var(--sleep-light);stroke-width:1' : ''),
      class: 'bar-hit', tabindex: 0,
      'aria-label': `${longDate(b.s.dateIso)}: ${kind}, ${span}${b.s.source ? `, from ${b.s.source}` : ''}`,
    }, svg);
    const show = () => {
      rect.classList.add('lift');
      tip.show(x + barW / 2, y, (el) => {
        tipTitle(el, longDate(b.s.dateIso) + (b.s.nap ? ' · nap' : ''));
        tipRow(el, { color: color || 'var(--sleep-light)', value: span });
        tipRow(el, { value: durLabel((b.s.endMs - b.s.startMs) / 60000), name: 'in bed' });
        if (b.s.source) tipRow(el, { value: b.s.source, name: 'source' });
      });
    };
    const hide = () => { rect.classList.remove('lift'); tip.hide(); };
    rect.addEventListener('pointerenter', show);
    rect.addEventListener('pointerleave', hide);
    rect.addEventListener('focus', show);
    rect.addEventListener('blur', hide);
  }

  if (bars.some((b) => b.s.nap)) {
    const key = document.createElement('p');
    key.className = 'fineprint';
    key.textContent = 'Faded bars are naps.';
    queueMicrotask(() => container.insertBefore(key, container.querySelector('.schedule-missing')));
  }

  // x-axis date ticks (~5)
  const want = Math.min(5, dates.length);
  const tickStep = Math.max(1, Math.ceil(dates.length / want));
  for (let i = 0; i < dates.length; i += tickStep) {
    E('text', {
      x: xOf.get(dates[i]) + barW / 2, y: M.t + ph + 16,
      'text-anchor': 'middle', class: 'axis-text',
    }, svg).textContent = shortDate(dates[i]);
  }
}

// List nights the schedule can't draw, with the reason, under the chart.
function noteMissing(container, outside, nightDates, sessionDates) {
  const lines = [];
  for (const d of nightDates) {
    if (!sessionDates.has(d)) lines.push([d, `${longDate(d)}: no start/end times in the sleep record`]);
  }
  for (const b of outside) {
    const off = offsetMin(b.s, b.s.startMs) / 60;
    lines.push([b.s.dateIso, `${longDate(b.s.dateIso)}${b.s.nap ? ' (nap)' : ''}: ${clock(b.s, b.s.startMs)} – ${clock(b.s, b.s.endMs)} `
      + `(UTC${off >= 0 ? '+' : ''}${off}) falls outside the chart's noon-to-midnight window`]);
  }
  if (!lines.length) return;
  const det = document.createElement('details');
  det.className = 'fineprint schedule-missing';
  const sum = document.createElement('summary');
  sum.textContent = `${lines.length} sleep session${lines.length > 1 ? 's' : ''} not shown in the schedule`;
  det.appendChild(sum);
  const ul = document.createElement('ul');
  for (const [, text] of lines.sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const li = document.createElement('li');
    li.textContent = text;
    ul.appendChild(li);
  }
  det.appendChild(ul);
  // after the chart, once it has rendered
  queueMicrotask(() => container.appendChild(det));
}
