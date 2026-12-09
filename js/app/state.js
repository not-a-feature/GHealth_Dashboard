import { $, isoDate, addDays, parseIso, store } from './util.js';
import { FETCH_DAYS, RANGE_KEY, MAX_RANGE_DAYS } from './constants.js';
import { fetchers } from './fetchers.js';
import { renderTiles, sparkJobs } from './render/tiles.js';
import { renderTodayCharts, renderTrends } from './render/today-trends.js';
import { renderWorkouts } from './render/workouts.js';
import { route } from './render/detail.js';

export const state = {
  range: 30, data: null, loadedAt: null, currentDetail: null, currentWorkout: null,
  sleepNight: null, pendingCount: 0, demo: false, woShowAll: false,
};

export const isPending = (e) => !!(e && e.pending);

// "updated 4:05 PM" only claims what actually loaded: sources that failed are
// counted and named (optional charts hide themselves when empty, so without
// this a failed fetch would look exactly like "no data").
// oldest fetch time among the saved copies still on screen
const savedLabel = (failed) => {
  const ts = failed.map(([k]) => state.data[k] && state.data[k].savedAt).filter(Boolean);
  if (!ts.length) return null;
  const d = new Date(Math.min(...ts));
  const sameDay = d.toDateString() === new Date().toDateString();
  return (sameDay ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ')
    + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};
export function updateStatus() {
  const el = $('#data-status');
  const D = state.data || {};
  const failed = Object.entries(D)
    .filter(([, e]) => e && typeof e === 'object' && !e.pending && (e.ok === false || e.refreshErr))
    .map(([k, e]) => [k, { err: e.ok === false ? e.err : e.refreshErr }]);
  let text = state.pendingCount > 0
    ? 'loading…'
    : (state.loadedAt ? `updated ${state.loadedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : '');
  if (failed.length && state.pendingCount === 0) {
    const n = `${failed.length} source${failed.length > 1 ? 's' : ''}`;
    const saved = savedLabel(failed); // only failed sources still showing a saved copy
    text = text
      ? `${text} · ${n} failed` + (saved ? ` (showing data saved ${saved})` : '')
      : saved ? `couldn't refresh ${n} · showing data saved ${saved}` : `couldn't load ${n}`;
    el.title = failed.map(([k, e]) => `${k}: ${String((e.err && e.err.message) || e.err)}`).join('\n');
  } else el.removeAttribute('title');
  el.textContent = text;
  el.classList.toggle('status-warn', failed.length > 0 && state.pendingCount === 0);
}

// Which dashboard sections each metric feeds, so a finished fetch only
// re-renders what actually changed instead of rebuilding the whole page.
const SECTIONS = {
  steps: ['tiles', 'trends'], azm: ['tiles', 'trends'], energy: ['tiles', 'trends'],
  rhr: ['tiles', 'trends'], sleep: ['tiles', 'trends'], weight: ['tiles', 'trends'],
  hrv: ['trends'], spo2: ['trends'], rr: ['trends'],
  hrzones: ['trends'], distance: ['trends'], floors: ['trends'],
  vo2max: ['trends'], bodyfat: ['trends'],
  hrToday: ['today'], exercise: ['workouts'],
};

let renderTimer = null;
const dirtySections = new Set();
export function scheduleRender(sections) {
  for (const s of sections || ['tiles', 'today', 'trends', 'workouts']) dirtySections.add(s);
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    if (!state.data) return;
    if (state.currentWorkout != null) { dirtySections.clear(); return; } // workout page manages its own async parts
    if (location.hash) { dirtySections.clear(); route(); return; } // detail page or pending deep link — rebuild via router
    const d = [...dirtySections];
    dirtySections.clear();
    if (d.includes('tiles')) { renderTiles(); for (const job of sparkJobs.splice(0)) job(); }
    if (d.includes('today')) renderTodayCharts();
    if (d.includes('trends')) renderTrends();
    if (d.includes('workouts')) renderWorkouts();
    updateStatus();
  }, 120);
}

// All metrics load in parallel (the API is HTTP/2, so requests multiplex on
// one connection); the critical set is awaited only to surface auth errors.
const CRITICAL = ['steps', 'azm', 'energy', 'rhr', 'sleep', 'weight', 'hrToday'];

// Stale-while-revalidate: seed every metric from its last cached value so the
// dashboard paints instantly, then always refetch from the API. A reload
// therefore triggers all API calls yet never flashes an empty page, and a
// failed refresh keeps the last good values on screen.
// A saved custom range, or null for the default "last 90 days". Invalid or
// out-of-date ranges (end in the future, too long) are ignored.
export function customRange() {
  const r = store.get(RANGE_KEY);
  const ok = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!r || !ok(r.from) || !ok(r.to) || r.from > r.to || r.to > isoDate(new Date())) return null;
  const days = Math.round((parseIso(r.to) - parseIso(r.from)) / 86400000) + 1;
  return days <= MAX_RANGE_DAYS ? { from: r.from, to: r.to, days } : null;
}

const rangeDate = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
// page subtitle: "Feb 1, 2025 – Feb 28, 2025", or "last 90 days"
export function rangeText(D = state.data) {
  return D && D.custom ? `${rangeDate(D.startIso)} – ${rangeDate(D.todayIso)}` : 'last 90 days';
}
// for sentences: "from Feb 1, 2025 to Feb 28, 2025", or "in the last 90 days"
export function rangePhrase(D = state.data) {
  return D && D.custom ? `from ${rangeDate(D.startIso)} to ${rangeDate(D.todayIso)}` : 'in the last 90 days';
}

export async function loadData() {
  const now = new Date();
  // With a custom range, its last day plays the part of "today" everywhere.
  const custom = customRange();
  const todayIso = custom ? custom.to : isoDate(now);
  const startIso = custom ? custom.from : isoDate(addDays(now, -FETCH_DAYS));
  const endExIso = isoDate(addDays(parseIso(todayIso), 1));
  const days = custom ? custom.days : FETCH_DAYS + 1;
  const f = fetchers(todayIso, startIso, endExIso, days);
  const keys = Object.keys(f);
  const data = { todayIso, startIso, custom: !!custom };
  for (const k of keys) {
    data[k] = f[k].cached !== undefined ? { ok: true, v: f[k].cached, stale: true, savedAt: f[k].cachedAt } : { pending: true };
  }
  state.data = data;
  state.pendingCount = keys.length;
  updateStatus();

  const run = (k) => f[k].load()
    .then((v) => ({ ok: true, v }), (err) => ({ ok: false, err }))
    .then((res) => {
      // on a failed refresh, keep the stale values we're already showing,
      // but remember the failure so the status line can say so
      if (res.ok || !(data[k] && data[k].stale)) data[k] = res;
      else data[k] = { ...data[k], refreshErr: res.err };
      state.pendingCount--;
      if (res.ok) state.loadedAt = new Date(); // "updated" = when data last actually arrived
      updateStatus();
      scheduleRender(SECTIONS[k]);
      return res;
    });

  const critical = CRITICAL.map(run);
  for (const k of keys) if (!CRITICAL.includes(k)) run(k);

  const first = await Promise.all(critical);
  if (first.every((r) => !r.ok)) {
    const auth = first.find((r) => /sign in again|Not signed in/i.test(String(r.err && r.err.message)));
    if (auth) throw auth.err;
  }
}
