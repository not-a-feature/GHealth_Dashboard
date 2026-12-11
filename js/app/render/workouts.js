import { Charts } from '../../charts/index.js';
import { $, store } from '../util.js';
import { HR_ZONES } from '../constants.js';
import { state, isPending, rangePhrase } from '../state.js';
import { navFlag } from '../nav-state.js';
import { cardWrap, statRow } from './cards.js';
import { cached } from '../cache.js';
import { listPoints, unionOf, gh } from '../api.js';
import { timeFilters } from '../filters.js';
import { demoWorkoutHr, demoRoute } from '../demo.js';
import { show } from '../ui.js';
import { U, isUS, KM_PER_MI } from '../units.js';

// The "hide short workouts" distance threshold is stored in km; the menu
// offers round numbers in the display unit and picks the closest one.
function setDistOptions(minKm) {
  const sel = $('#wo-min-dist');
  const steps = [0.5, 1, 2, 5];
  const toKm = isUS() ? KM_PER_MI : 1;
  sel.textContent = '';
  for (const n of steps) {
    const o = document.createElement('option');
    o.value = String(n * toKm);
    o.textContent = `${n} ${U.distUnit()}`;
    sel.appendChild(o);
  }
  const best = steps.reduce((a, n) => (Math.abs(n * toKm - minKm) < Math.abs(a * toKm - minKm) ? n : a), steps[0]);
  sel.value = String(best * toKm);
  return best * toKm;
}

const durFmt = (sec) => {
  if (sec == null) return '—';
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`;
};
// pace arrives as sec/km and is shown per km or per mile
const paceFmt = (secPerKm) => {
  const v = U.pace(secPerKm);
  if (v == null || v <= 0) return null;
  let m = Math.floor(v / 60), s = Math.round(v % 60);
  if (s === 60) { m += 1; s = 0; }
  return `${m}:${String(s).padStart(2, '0')} ${U.paceUnit()}`;
};
const distFmt = (km, dec = 2) => (km != null ? Charts.fmtNum(U.dist(km), dec) + ' ' + U.distUnit() : null);

// ---------- workout detail page (#w/<record id>, or #w/<index> without one) ----------
// Links use the data point's ID so a bookmarked or reloaded page still shows
// the same workout after new ones are added (a list index shifts).
export function goWorkout(key) {
  navFlag.internal = true;
  location.hash = 'w/' + encodeURIComponent(key);
}
const findWorkout = (list, key) => {
  const k = String(key);
  const byId = list.findIndex((w) => w.id != null && String(w.id) === k);
  if (byId >= 0) return list[byId];
  const merged = list.find((w) => (w.dupIds || []).some((d) => String(d) === k)); // link to a merged duplicate
  if (merged) return merged;
  const m = /^i?(\d+)$/.exec(k); // "i3" from our links; bare "3" from ?wo= demo links
  return m ? list[Number(m[1])] : null;
};

// Heart rate during one activity, averaged into short steps (10 s for a
// short workout, longer for long ones: at most ~300 points), plus the highest
// single sample, which per-minute averages hid (a 170 bpm peak drew as 158).
const hrStepSec = (w) => Math.max(10, Math.ceil(((w.endMs - w.startMs) / 1000) / 300 / 10) * 10);
async function fetchWorkoutHr(w) {
  if (state.demo) {
    const pts = await demoWorkoutHr(w);
    const top = pts.reduce((a, p) => (!a || p.value > a.value ? p : a), null);
    return { stepSec: 60, pts, max: top ? { bpm: top.value, sec: top.slot * 60 } : null };
  }
  if (!w.startMs || !w.endMs) throw new Error('no time interval on this activity');
  const stepSec = hrStepSec(w);
  return cached(`wohr3:${w.startMs}:${stepSec}`, 24 * 3600 * 1000, async () => {
    const startUtc = new Date(w.startMs - 60000).toISOString();
    const endUtc = new Date(w.endMs + 60000).toISOString();
    const filters = timeFilters('heart-rate', 'sample_time.physical_time', startUtc, endUtc);
    const points = await listPoints('heart-rate', filters, { pageSize: 10000, maxPages: 3 });
    const buckets = new Map();
    let max = null;
    for (const p of points) {
      const hrp = p.heartRate || unionOf(p);
      if (!hrp || hrp.beatsPerMinute == null || !hrp.sampleTime || !hrp.sampleTime.physicalTime) continue;
      const t = new Date(hrp.sampleTime.physicalTime).getTime();
      // only samples inside the activity (the query is padded a minute each side)
      if (t < w.startMs || t > w.endMs) continue;
      const bpm = Number(hrp.beatsPerMinute);
      const slot = Math.floor((t - w.startMs) / (stepSec * 1000));
      const b = buckets.get(slot) || { sum: 0, n: 0 };
      b.sum += bpm;
      b.n++;
      buckets.set(slot, b);
      if (!max || bpm > max.bpm) max = { bpm: Math.round(bpm), sec: Math.round((t - w.startMs) / 1000) };
    }
    const pts = [...buckets.entries()]
      .map(([slot, b]) => ({ slot, value: Math.round(b.sum / b.n) }))
      .sort((a, b) => a.slot - b.slot);
    return { stepSec, pts, max };
  });
}

// exportExerciseTcx's JSON response is ExportExerciseTcxResponse
// {tcxData: "<TrainingCenterDatabase…"}. Reading only `data`/`body` (an
// HttpBody shape) found nothing, so every route came back empty. HttpBody
// and inline-string shapes are still accepted.
const b64ToText = (b64) => {
  const bin = atob(String(b64).replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''));
  return new TextDecoder('utf-8').decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
};
function decodeHttpBody(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (typeof body.tcxData === 'string') {
    const t = body.tcxData.trimStart();
    return t.startsWith('<') ? t : b64ToText(t);
  }
  const b64 = body.data || body.body;
  if (!b64) return typeof body.contents === 'string' ? body.contents : '';
  return b64ToText(b64);
}

// GPS track via exportExerciseTcx. The raw `?alt=media` download endpoint
// sends no CORS headers (the browser blocks reading it despite a 200), so we
// request the default JSON response — served from the CORS-enabled API — which
// returns {tcxData} holding the TCX.
const downsample = (arr, cap) => {
  if (arr.length <= cap) return arr;
  const step = Math.ceil(arr.length / cap);
  return arr.filter((_, i) => i % step === 0 || i === arr.length - 1);
};

// Returns {points, samples}: points = lat/lon for the map; samples = per-
// trackpoint {tMs, distM, altM} feeding the pace-split and elevation charts.
async function fetchWorkoutRoute(w) {
  if (state.demo) return demoRoute(w);
  if (!w.id) throw new Error('no track reference on this activity');
  return cached(`wotcx5:${w.id}`, 7 * 24 * 3600 * 1000, async () => {
    const body = await gh(
      // partialData: also return HR/distance trackpoints when there's no GPS
      `/v4/users/me/dataTypes/exercise/dataPoints/${encodeURIComponent(w.id)}:exportExerciseTcx?partialData=true`,
    );
    const text = decodeHttpBody(body);
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    const points = [];
    const samples = [];
    const num = (tp, tag) => {
      const el = tp.querySelector(tag);
      const n = el ? Number(el.textContent) : NaN;
      return Number.isNaN(n) ? null : n;
    };
    for (const tp of doc.querySelectorAll('Trackpoint')) {
      const lat = num(tp, 'LatitudeDegrees');
      const lon = num(tp, 'LongitudeDegrees');
      if (lat != null && lon != null) points.push({ lat, lon });
      const timeEl = tp.querySelector('Time');
      const tMs = timeEl ? new Date(timeEl.textContent).getTime() : NaN;
      const distM = num(tp, 'DistanceMeters');
      if (!Number.isNaN(tMs) && distM != null) {
        samples.push({ tMs, distM, altM: num(tp, 'AltitudeMeters') });
      }
    }
    // downsample both before caching (localStorage quota)
    return { points: downsample(points, 500), samples: downsample(samples, 500) };
  });
}

// Time per split (km or mile) from the cumulative distance samples:
// interpolate the timestamp at each split boundary; a trailing partial split
// counts when it's at least 200 m (its pace normalized). Paces are sec/km.
function paceSplits(samples, unitM = 1000) {
  const s = samples.filter((p) => p.distM != null).sort((a, b) => a.distM - b.distM);
  if (s.length < 2) return [];
  const totalM = s[s.length - 1].distM - s[0].distM;
  if (totalM < 400) return [];
  const t0 = s[0].tMs, d0 = s[0].distM;
  const timeAt = (m) => { // linear interpolation on cumulative distance
    for (let i = 1; i < s.length; i++) {
      if (s[i].distM - d0 >= m) {
        const a = s[i - 1], b = s[i];
        const span = b.distM - a.distM;
        const f = span > 0 ? (m - (a.distM - d0)) / span : 0;
        return a.tMs + (b.tMs - a.tMs) * f;
      }
    }
    return s[s.length - 1].tMs;
  };
  const out = [];
  let prevT = t0;
  const full = Math.floor(totalM / unitM);
  for (let k = 1; k <= full; k++) {
    const t = timeAt(k * unitM);
    out.push({ label: String(k), secPerKm: ((t - prevT) / 1000) * (1000 / unitM) });
    prevT = t;
  }
  const restM = totalM - full * unitM;
  if (restM >= 200) {
    const t = s[s.length - 1].tMs;
    out.push({
      label: '+' + (restM / unitM).toFixed(2), // the final partial split's own length
      secPerKm: ((t - prevT) / 1000) * (1000 / restM),
    });
  }
  return out.filter((r) => Number.isFinite(r.secPerKm) && r.secPerKm > 0);
}

export function showWorkoutPage(key) {
  const D = state.data;
  const w = D && D.exercise && D.exercise.ok && findWorkout(D.exercise.v, key);
  if (!w) { location.hash = ''; return; }
  state.currentDetail = null;
  state.currentWorkout = key;
  show('view-detail');
  $('#detail-title').textContent = `${woIcon(w.name)} ${w.name}`;
  $('#detail-sub').textContent = `${Charts.longDate(w.dateIso)}${w.timeStr ? ' · ' + w.timeStr : ''}`;
  const body = $('#detail-body');
  body.textContent = '';
  statRow(body, [
    { label: 'duration', value: durFmt(w.durSec) },
    { label: 'distance', value: distFmt(w.distanceKm) },
    { label: 'avg pace', value: paceFmt(w.paceSecPerKm) },
    { label: 'calories', value: w.kcal != null ? Charts.fmtNum(w.kcal) + ' kcal' : null },
    { label: 'avg heart rate', value: w.avgHr != null ? Charts.fmtNum(w.avgHr) + ' bpm' : null },
    { label: 'steps', value: w.steps != null ? Charts.fmtNum(w.steps) : null },
    { label: 'active zone minutes', value: w.azm != null ? Charts.fmtNum(w.azm) + ' min' : null },
    { label: 'elevation gain', value: w.elevM != null ? Charts.fmtNum(U.elev(w.elevM)) + ' ' + U.elevUnit() : null },
  ]);
  if (w.dups && w.dups.length) {
    // the copies merged into this one, so nothing they recorded is hidden
    const note = document.createElement('p');
    note.className = 'fineprint';
    note.textContent = `Merged duplicate record${w.dups.length > 1 ? 's' : ''}: ` + w.dups.map((d) => [
      `${d.name} ${d.timeStr || ''}`.trim(), durFmt(d.durSec), distFmt(d.distanceKm),
      d.paceSecPerKm != null ? paceFmt(d.paceSecPerKm) : null,
      d.steps != null ? Charts.fmtNum(d.steps) + ' steps' : null,
    ].filter(Boolean).join(' · ')).join('; ') + '.';
    body.appendChild(note);
  }

  // Each async section can remove itself (title + card) when it turns out
  // there is no data for it, instead of showing a "no data" note.
  const section = (title) => {
    const h3 = document.createElement('h3');
    h3.className = 'detail-section-title';
    h3.textContent = title;
    body.appendChild(h3);
    const box = cardWrap(body);
    const card = box.closest('.card');
    return {
      box,
      remove: () => { h3.remove(); card.remove(); },
      // inline display beats any .card stylesheet rule, so this reliably
      // hides/reveals the whole section (title + card)
      setHidden: (hidden) => { h3.style.display = card.style.display = hidden ? 'none' : ''; },
    };
  };
  const paint = (sec, fn) => {
    sec.box.textContent = '';
    fn(sec.box);
  };

  const hr = section('Heart rate during activity');
  Charts.emptyNote(hr.box, 'Loading heart rate…');
  const durLabel = (m) => (m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}h` : `${m}m`);
  const clockIn = (sec) => {
    const m = Math.floor(sec / 60), s = sec % 60;
    return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  };
  fetchWorkoutHr(w).then(({ stepSec, pts, max }) => {
    if (!hr.box.isConnected) return;
    if (!pts.length) return hr.remove();
    // the exact top reading joins the stat row (Google reports it as "max")
    if (max) {
      const row = body.querySelector('.stat-row');
      if (row && !row.querySelector('[data-stat="maxhr"]')) {
        const cell = document.createElement('div');
        cell.className = 'stat-mini'; cell.dataset.stat = 'maxhr';
        const v = document.createElement('div'); v.className = 'stat-mini-value'; v.textContent = `${max.bpm} bpm`;
        const l = document.createElement('div'); l.className = 'stat-mini-label'; l.textContent = 'max heart rate';
        cell.append(v, l);
        const avg = [...row.children].find((c) => /avg heart rate/.test(c.textContent));
        if (avg) avg.after(cell); else row.appendChild(cell);
      }
    }
    // one slot per step of the activity; steps without samples stay empty
    const bySlot = new Map(pts.map((p) => [p.slot, p.value]));
    const grid = [...Array(pts[pts.length - 1].slot + 1).keys()];
    const secOf = (slot) => slot * stepSec;
    // x ticks on whole minutes, about 6 of them
    const totalMin = secOf(grid.length - 1) / 60;
    const every = [1, 2, 5, 10, 15, 30, 60].find((m) => totalMin / m <= 7) || 120;
    const tickIdx = grid.filter((g) => secOf(g) % (every * 60) === 0);
    const peakIdx = max ? Math.min(grid.length - 1, Math.floor(max.sec / stepSec)) : -1;
    paint(hr, (b) => Charts.lineChart(b, {
      labels: grid.map(String),
      tickLabels: grid.map((g) => durLabel(Math.round(secOf(g) / 60))),
      tickIdx,
      titleForIndex: (ix) => `${clockIn(secOf(grid[ix]))} in`,
      series: [{ name: 'Heart rate', color: 'var(--c-hr)', values: grid.map((m) => (bySlot.has(m) ? bySlot.get(m) : null)) }],
      unit: 'bpm', area: true, height: 240, zones: HR_ZONES,
      peak: max ? { index: peakIdx, value: max.bpm, label: `max ${max.bpm}` } : null,
    }));
  }).catch((e) => {
    // say it failed rather than silently dropping the section
    if (hr.box.isConnected) paint(hr, (b) => Charts.emptyNote(b, `Couldn't load heart rate (${String((e && e.message) || e).replace(/\.$/, '')}).`));
  });

  if (w.distanceKm != null && w.distanceKm > 0.05) {
    // One TCX fetch feeds three sections (route map, pace splits, elevation).
    // All stay hidden until their data actually exists — no empty map box or
    // "Loading…" placeholder; the map is revealed *before* Leaflet initialises,
    // so the container already has its real size.
    const map = section('Route');
    const pace = section(`Pace per ${U.splitName().toLowerCase()}`);
    const elev = section('Elevation');
    map.setHidden(true);
    pace.setHidden(true);
    elev.setHidden(true);
    fetchWorkoutRoute(w).then(({ points, samples }) => {
      if (!map.box.isConnected) return;
      if (points.length >= 2) {
        map.setHidden(false);
        paint(map, (b) => Charts.routeMap(b, { points, color: 'var(--c-steps)' }));
      } else if (w.hasGps === true) {
        // recorded with GPS but no points came back: say so
        map.setHidden(false);
        paint(map, (b) => Charts.emptyNote(b, 'No GPS route: Google returned no location points for this activity.'));
      } else map.remove(); // treadmill / phone-estimated distance: no route to show

      const splits = paceSplits(samples, U.splitM());
      if (splits.length) {
        pace.setHidden(false);
        paint(pace, (b) => Charts.columnChart(b, {
          data: splits.map((sp) => ({ date: sp.label, value: sp.secPerKm })),
          color: 'var(--c-azm)', height: 220,
          fmt: (v) => paceFmt(v) || '—',
          // ticks without the unit: "10:44 /mi" doesn't fit the axis margin
          axisFmt: (v) => (v === 0 ? '0:00' : (paceFmt(v) || '').replace(/\s*\/(mi|km)$/, '')),
          xFmt: (lab) => (lab[0] === '+' ? `last ${lab.slice(1)}` : lab),
          titleFmt: (lab) => (lab[0] === '+' ? `Final ${lab.slice(1)} ${U.distUnit()}` : `${U.splitName()} ${lab}`),
        }));
      } else pace.remove();

      // resample onto an even distance grid so the x axis is true distance
      // (TCX samples are spaced by time, 0.2 m to 15 m apart)
      const raw = samples.filter((sm) => sm.altM != null && sm.distM != null);
      const alts = [];
      if (raw.length >= 2) {
        const d0 = raw[0].distM, d1 = raw[raw.length - 1].distM, N = 200;
        let j = 0;
        for (let k = 0; k <= N; k++) {
          const d = d0 + ((d1 - d0) * k) / N;
          while (j < raw.length - 2 && raw[j + 1].distM < d) j++;
          const a = raw[j], b = raw[j + 1];
          const f = b.distM > a.distM ? Math.min(1, Math.max(0, (d - a.distM) / (b.distM - a.distM))) : 0;
          alts.push({ distM: d, altM: a.altM + (b.altM - a.altM) * f });
        }
      }
      if (alts.length >= 2) {
        const startM = alts[0].distM;
        const kmLab = (sm) => distFmt((sm.distM - startM) / 1000, 1);
        elev.setHidden(false);
        paint(elev, (b) => Charts.lineChart(b, {
          labels: alts.map((sm) => String(sm.distM)),
          tickLabels: alts.map(kmLab),
          titleForIndex: (ix) => kmLab(alts[ix]),
          series: [{ name: 'Elevation', color: 'var(--c-floors)', values: alts.map((sm) => U.elev(sm.altM)) }],
          unit: U.elevUnit(), area: true, height: 200, endLabel: false, dots: false,
        }));
      } else elev.remove();
    }).catch((e) => {
      if (!map.box.isConnected) return;
      pace.remove();
      elev.remove();
      // 403 = the token predates the location scope — data may well exist,
      // so ask for a re-consent instead of silently hiding the card.
      // hide only for answers that mean "no track for this workout"
      const msg = String((e && e.message) || '');
      const noTrack = e.status === 404
        // explicit "this workout has no track" phrases only; "No location
        // permission" or "No route to upstream" are real errors and show
        || (e.status === 400 && /\bno (gps|location|track|route) data\b|\bno tcx\b|\b(gps data|location data|track data|route data|tcx)( is)? not (found|available)\b/i.test(msg));
      if (noTrack && w.hasGps !== true) { map.remove(); return; }
      map.setHidden(false);
      if (e.status === 403) {
        paint(map, (b) => Charts.emptyNote(b, 'GPS routes need the location permission — please sign out and sign in again to grant it.'));
      } else {
        paint(map, (b) => Charts.emptyNote(b, `Couldn't load the GPS route (${String((e && e.message) || e).replace(/\.$/, '')}).`));
      }
    });
  }
  window.scrollTo(0, 0);
}

const WO_FILTER_KEY = 'ghd_wo_filter';
const woFilter = () => ({ on: false, minMin: 5, minKm: 1, ...(store.get(WO_FILTER_KEY) || {}) });

const WO_ICONS = [
  [/run|lauf|jog/i, '🏃'],
  [/ride|bike|cycl|rad/i, '🚴'],
  [/walk|spazier|gehen/i, '🚶'],
  [/hike|wander/i, '🥾'],
  [/strength|weight|kraft|gym/i, '🏋️'],
  [/swim|schwimm/i, '🏊'],
  [/yoga|pilates|stretch/i, '🧘'],
  [/hiit|aerobic|cardio|workout|circuit/i, '🔥'],
  [/tennis|padel|squash|badminton/i, '🎾'],
  [/soccer|football|fussball|fußball/i, '⚽'],
  [/row|ruder/i, '🚣'],
  [/ski|snowboard/i, '⛷️'],
];
const woIcon = (name) => {
  for (const [re, icon] of WO_ICONS) if (re.test(name)) return icon;
  return '⚡';
};

export function renderWorkouts() {
  const wrap = $('#workout-list');
  wrap.textContent = '';
  const D = state.data;
  if (!D.exercise) return;
  if (isPending(D.exercise)) {
    $('#workouts-sub').textContent = 'loading…';
    const d = document.createElement('div');
    d.className = 'empty-note card';
    d.textContent = 'Loading workouts…';
    wrap.appendChild(d);
    return;
  }
  const f = woFilter();
  $('#wo-hide-short').checked = f.on;
  $('#wo-min-dur').value = String(f.minMin);
  // filter by the cutoff the menu shows (a saved 1 km shows as "0.5 mi"),
  // without overwriting the saved choice, so switching units back restores it
  f.minKm = setDistOptions(f.minKm);
  $('#wo-limits').classList.toggle('hidden', !f.on);
  if (!D.exercise.ok) {
    const d = document.createElement('div');
    d.className = 'empty-note card';
    d.textContent = `Couldn't load workouts: ${String((D.exercise.err && D.exercise.err.message) || D.exercise.err)}`;
    wrap.appendChild(d);
    return;
  }
  const all = D.exercise.v;
  if (!all.length) {
    const d = document.createElement('div');
    d.className = 'empty-note card';
    // a failed refresh over a saved empty list is not "no workouts"
    const re = D.exercise.refreshErr;
    d.textContent = re
      ? `Couldn't refresh workouts: ${String((re && re.message) || re)}`
      : `No workouts recorded ${rangePhrase()}.`;
    wrap.appendChild(d);
    return;
  }
  const isShort = (w) =>
    (w.durSec != null && w.durSec < f.minMin * 60)
    || (w.distanceKm != null && w.distanceKm < f.minKm);
  const shown = f.on ? all.filter((w) => !isShort(w)) : all;
  const dups = all.reduce((n, w) => n + (w.dupIds ? w.dupIds.length : 0), 0);
  $('#workouts-sub').textContent = (f.on && shown.length !== all.length
    ? `${shown.length} of ${all.length} ${rangePhrase()} (short ones hidden)`
    : `${all.length} ${rangePhrase()}`)
    + (dups ? ` · ${dups} duplicate${dups > 1 ? 's' : ''} merged` : '')
    + (all.some((w) => w.listCutoff) ? ` · list incomplete: Google had more, oldest shown is ${Charts.shortDate(all[all.length - 1].dateIso)}` : '');
  if (!shown.length) {
    const d = document.createElement('div');
    d.className = 'empty-note card';
    d.textContent = 'All workouts in this range are shorter than the current limits.';
    wrap.appendChild(d);
    return;
  }
  const visible = state.woShowAll ? shown : shown.slice(0, 20);
  for (const w of visible) {
    const row = document.createElement('button');
    row.className = 'workout-row';
    row.type = 'button';
    const left = document.createElement('div');
    left.className = 'wo-left';
    const ic = document.createElement('span');
    ic.className = 'wo-icon';
    ic.textContent = woIcon(w.name);
    ic.setAttribute('aria-hidden', 'true');
    left.appendChild(ic);
    const tw = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'wo-name';
    name.textContent = w.name;
    const when = document.createElement('div');
    when.className = 'wo-when';
    when.textContent = `${Charts.longDate(w.dateIso)}${w.timeStr ? ' · ' + w.timeStr : ''}`;
    tw.append(name, when);
    left.appendChild(tw);
    row.appendChild(left);
    const right = document.createElement('div');
    right.className = 'wo-metrics';
    const metric = (val, lab) => {
      if (val == null) return;
      const m = document.createElement('span');
      m.className = 'wo-metric';
      const v = document.createElement('strong');
      v.textContent = val;
      m.appendChild(v);
      m.appendChild(document.createTextNode(' ' + lab));
      right.appendChild(m);
    };
    metric(durFmt(w.durSec), '');
    if (w.distanceKm != null) metric(Charts.fmtNum(U.dist(w.distanceKm), 2), U.distUnit());
    if (w.kcal != null) metric(Charts.fmtNum(w.kcal), 'kcal');
    if (w.avgHr != null) metric(Charts.fmtNum(w.avgHr), 'bpm');
    row.appendChild(right);
    row.addEventListener('click', () => goWorkout(w.id != null ? w.id : 'i' + all.indexOf(w)));
    wrap.appendChild(row);
  }
  if (shown.length > visible.length) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'show-more-btn';
    more.textContent = `Show all ${shown.length} workouts`;
    more.addEventListener('click', () => {
      state.woShowAll = true;
      renderWorkouts();
    });
    wrap.appendChild(more);
  }
}

export function wireWorkoutFilters() {
  $('#wo-hide-short').addEventListener('change', (ev) => {
    store.set(WO_FILTER_KEY, { ...woFilter(), on: ev.target.checked });
    if (state.data) renderWorkouts();
  });
  $('#wo-min-dur').addEventListener('change', (ev) => {
    store.set(WO_FILTER_KEY, { ...woFilter(), minMin: Number(ev.target.value) });
    if (state.data) renderWorkouts();
  });
  $('#wo-min-dist').addEventListener('change', (ev) => {
    store.set(WO_FILTER_KEY, { ...woFilter(), minKm: Number(ev.target.value) });
    if (state.data) renderWorkouts();
  });
}
