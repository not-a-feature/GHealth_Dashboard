import { isoDate, civilToIso } from './util.js';
import { unionOf } from './api.js';

const STAGE_MAP = {
  DEEP: 'deep', LIGHT: 'light', REM: 'rem',
  AWAKE: 'awake', WAKE: 'awake', RESTLESS: 'awake',
  ASLEEP: 'light', // classic (no-stages) logs: count plain sleep as light
};

// A CivilDateTime ({date, time}) read as if it were UTC — i.e. the local wall
// clock at the place it was recorded, in epoch-ms form.
const civilWallMs = (c) => {
  if (!c || !c.date || !c.time || !c.date.year) return null;
  const d = c.date, t = c.time;
  return Date.UTC(d.year, d.month - 1, d.day, t.hours || 0, t.minutes || 0, t.seconds || 0);
};

// UTC offset (minutes) where a session was recorded: local wall clock minus
// the physical instant. Rounded to 15 min (every real zone is a multiple).
function offsetAt(civ, phys) {
  const wall = civilWallMs(civ);
  if (wall == null || !phys) return null;
  const off = (wall - new Date(phys).getTime()) / 60000;
  return Number.isFinite(off) && Math.abs(off) <= 14 * 60 ? Math.round(off / 15) * 15 : null;
}
// A google.protobuf.Duration offset such as "18000s" / "-21600s" → minutes.
function durOffset(d) {
  if (d == null) return null;
  const sec = typeof d === 'object' ? Number(d.seconds || 0) : parseFloat(String(d));
  return Number.isFinite(sec) && Math.abs(sec) <= 14 * 3600 ? Math.round(sec / 900) * 15 : null;
}
// Sleep intervals carry startUtcOffset/endUtcOffset rather than civil times;
// prefer those, then derive from civil times.
function intervalOffsetMin(iv) {
  const end = durOffset(iv.endUtcOffset) ?? offsetAt(iv.civilEndTime, iv.endTime);
  return end != null ? end : durOffset(iv.startUtcOffset) ?? offsetAt(iv.civilStartTime, iv.startTime);
}
// The start can differ from the end across a DST change (or a flight).
function intervalStartOffsetMin(iv) {
  const start = durOffset(iv.startUtcOffset) ?? offsetAt(iv.civilStartTime, iv.startTime);
  return start != null ? start : intervalOffsetMin(iv);
}
// Night's date = the local (recorded-zone) date it ended on.
function localEndDate(iv) {
  const off = intervalOffsetMin(iv);
  if (!iv.endTime || off == null) return null;
  return new Date(new Date(iv.endTime).getTime() + off * 60000).toISOString().slice(0, 10);
}

// Where a point came from, for display: the device if named, else the app,
// else the platform it was uploaded through. null if the API gave nothing.
const PLATFORMS = {
  FITBIT: 'Fitbit', HEALTH_CONNECT: 'Health Connect', HEALTH_KIT: 'Apple Health', FIT: 'Google Fit',
  FITBIT_WEB_API: 'Fitbit Web API', NEST: 'Nest', GOOGLE_WEB_API: 'Google Health API',
  GOOGLE_PARTNER_INTEGRATION: 'Google partner',
};
const APPS = {
  'com.google.android.apps.fitness': 'Google Fit', 'com.fitbit.FitbitMobile': 'Fitbit', 'com.google.fitbit': 'Fitbit',
  'com.urbandroid.sleep': 'Sleep as Android', 'com.whoop.android': 'WHOOP', 'dev.psmith.whoopimport': 'WHOOP Importer',
  'com.samsung.android.wear.shealth': 'Samsung Health', 'com.sec.android.app.shealth': 'Samsung Health',
  'com.ouraring.oura': 'Oura', 'com.withings.wiscale2': 'Withings', 'com.google.android.apps.healthdata': 'Health Connect',
};
const FORM = { FITNESS_BAND: 'band', WATCH: 'watch', PHONE: 'phone', RING: 'ring', SMART_DISPLAY: 'smart display', TABLET: 'tablet' };
export function sourceLabel(ds) {
  if (!ds || typeof ds !== 'object') return null;
  const dev = ds.device || {};
  const name = (dev.displayName || '').trim()
    || [dev.manufacturer, FORM[dev.formFactor]].filter(Boolean).join(' ').trim();
  const pkg = ds.application && ds.application.packageName;
  const app = pkg ? (APPS[pkg] || pkg) : null;
  const plat = PLATFORMS[ds.platform] || null;
  const via = app || plat;
  if (name && via && !name.toLowerCase().includes(via.toLowerCase())) return `${name} · ${via}`;
  return name || via || null;
}

export function normalizeSleep(points, startIso, endIso) {
  const days = new Map(); // date -> {deep,light,rem,awake, asleep, inPeriod}
  const sessions = []; // every session keeps its raw stage segments for the hypnogram
  for (const p of points) {
    const s = p.sleep || unionOf(p);
    if (!s) continue;
    const iv = s.interval || {};
    let date = civilToIso(iv.civilEndTime) || localEndDate(iv);
    if (!date && iv.endTime) date = isoDate(new Date(iv.endTime));
    if (!date || date < startIso || date > endIso) continue;
    const sum = s.summary || {};
    const nap = !!(s.metadata && s.metadata.nap);
    const day = days.get(date) || { deep: 0, light: 0, rem: 0, awake: 0, asleep: 0, inPeriod: 0, napMin: 0 };
    if (nap) {
      // naps are listed (hypnogram/schedule) but not added to the night's
      // sleep total, stages or efficiency
      day.napMin += Number(sum.minutesAsleep || 0);
      days.set(date, day);
    }
  if (!nap) {
    for (const st of sum.stagesSummary || []) {
      const key = STAGE_MAP[String(st.type || '').toUpperCase()];
      if (key) day[key] += Number(st.minutes || 0);
    }
    day.asleep += Number(sum.minutesAsleep || 0);
    day.inPeriod += Number(sum.minutesInSleepPeriod || 0) || (Number(sum.minutesAsleep || 0) + Number(sum.minutesAwake || 0));
    days.set(date, day);
  }

    if (iv.startTime && iv.endTime) {
      const segments = (s.stages || [])
        .map((st) => ({
          key: STAGE_MAP[String(st.type || '').toUpperCase()],
          startMs: new Date(st.startTime).getTime(),
          endMs: new Date(st.endTime).getTime(),
        }))
        .filter((seg) => seg.key && seg.endMs > seg.startMs);
      sessions.push({
        dateIso: date,
        startMs: new Date(iv.startTime).getTime(),
        endMs: new Date(iv.endTime).getTime(),
        tzOffsetMin: intervalOffsetMin(iv), // null → charts fall back to the browser's zone
        tzStartOffsetMin: intervalStartOffsetMin(iv),
        nap,
        source: sourceLabel(p.dataSource),
        segments,
      });
    } else if (civilWallMs(iv.civilStartTime) != null && civilWallMs(iv.civilEndTime) != null) {
      // Only civil (wall-clock) times: still place the session on the
      // schedule. Treating wall time as UTC with offset 0 makes the charts
      // show exactly the recorded clock times.
      sessions.push({
        dateIso: date,
        startMs: civilWallMs(iv.civilStartTime),
        endMs: civilWallMs(iv.civilEndTime),
        tzOffsetMin: 0,
        tzStartOffsetMin: 0,
        nap,
        source: sourceLabel(p.dataSource),
        segments: [],
      });
    }
  }
  sessions.sort((a, b) => (a.dateIso + a.startMs < b.dateIso + b.startMs ? -1 : 1));
  const dayList = [...days.entries()]
    .map(([date, d]) => ({ date, ...d }))
    .filter((d) => d.asleep > 0 || d.inPeriod > 0) // a nap-only day has no night to show
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return { days: dayList, sessions };
}

// A sample's day is its civil (wall-clock) date where it was taken; without
// one, the local date of its physical time (not the UTC date).
const sampleDate = (st) => (st.civilTime ? civilToIso(st.civilTime) : null)
  || (st.physicalTime ? isoDate(new Date(st.physicalTime)) : null);
// The API lists newest first, so "last write wins" kept the EARLIEST reading
// of a day. Keep the reading with the latest time instead.
// Readings are ordered by local wall-clock time (civil time where given, else
// the physical time on this browser's clock), so mixed readings compare on
// one clock; on a tie the first listed (the newest, as the API lists them) wins.
function keepLatest(byDate, date, st, value) {
  const phys = Date.parse(st.physicalTime || '');
  const t = civilWallMs(st.civilTime)
    ?? (Number.isFinite(phys) ? phys - new Date(phys).getTimezoneOffset() * 60000 : 0);
  const prev = byDate.get(date);
  if (!prev || t > prev.t) byDate.set(date, { t, value });
}

export function normalizeWeight(points, startIso, endIso) {
  const byDate = new Map();
  for (const p of points) {
    const w = p.weight || unionOf(p);
    if (!w || w.weightGrams == null) continue;
    const st = w.sampleTime || {};
    const date = sampleDate(st);
    if (!date || date < startIso || date > endIso) continue;
    keepLatest(byDate, date, st, Number(w.weightGrams) / 1000);
  }
  return [...byDate.entries()]
    .map(([date, r]) => ({ date, value: r.value }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function normalizeBodyFat(points, startIso, endIso) {
  const byDate = new Map();
  for (const p of points) {
    const f = p.bodyFat || unionOf(p);
    if (!f) continue;
    const pct = f.percentage ?? f.bodyFatPercentage ?? f.percent;
    if (pct == null || Number.isNaN(Number(pct))) continue;
    const st = f.sampleTime || {};
    const date = sampleDate(st);
    if (!date || date < startIso || date > endIso) continue;
    keepLatest(byDate, date, st, Number(pct));
  }
  return [...byDate.entries()]
    .map(([date, r]) => ({ date, value: r.value }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// time-in-heart-rate-zone daily rollup → [{date, light, moderate, vigorous, peak}]
// in minutes. Each rollup point is {civilStartTime, timeInHeartRateZone:
// {timeInHeartRateZones: [{heartRateZone: 'LIGHT', duration: '1234s'}]}}.
// (daily-heart-rate-zones, used before, holds the zone *thresholds* in bpm,
// not time spent, so it can't drive this chart.)
const ZONE_KEYS = ['light', 'moderate', 'vigorous', 'peak'];
const durMin = (d) => {
  const n = parseFloat(String(d ?? '').replace(/s$/, ''));
  return Number.isFinite(n) ? n / 60 : null;
};
export function normalizeHrZones(points, startIso, endIso) {
  const byDate = new Map();
  for (const p of points) {
    const date = civilToIso(p.civilStartTime);
    if (!date || date < startIso || date > endIso) continue;
    const v = p.timeInHeartRateZone || unionOf(p) || {};
    const arr = Array.isArray(v.timeInHeartRateZones) ? v.timeInHeartRateZones : [];
    const day = byDate.get(date) || { light: 0, moderate: 0, vigorous: 0, peak: 0 };
    for (const z of arr) {
      const key = String(z.heartRateZone || z.heartRateZoneType || '').toLowerCase();
      const min = durMin(z.duration);
      if (ZONE_KEYS.includes(key) && min != null) day[key] += min;
    }
    byDate.set(date, day);
  }
  return [...byDate.entries()]
    .map(([date, d]) => ({ date, ...d })) // fractional minutes kept; charts round when showing
    .filter((r) => ZONE_KEYS.some((k) => r[k] > 0))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function normalizeIntradayHr(points, todayIso) {
  const buckets = new Map(); // minutes-of-day slot (5 min) -> {sum, n, max}
  for (const p of points) {
    const hrp = p.heartRate || unionOf(p);
    if (!hrp || hrp.beatsPerMinute == null) continue;
    const st = hrp.sampleTime || {};
    let mins = null;
    if (st.civilTime && st.civilTime.time) {
      if (civilToIso(st.civilTime) !== todayIso) continue; // yesterday's 10:05 is not today's
      mins = (st.civilTime.time.hours || 0) * 60 + (st.civilTime.time.minutes || 0);
    } else if (st.physicalTime) {
      const d = new Date(st.physicalTime);
      if (isoDate(d) !== todayIso) continue;
      mins = d.getHours() * 60 + d.getMinutes();
    }
    if (mins == null) continue;
    const slot = Math.floor(mins / 5) * 5;
    const bpm = Number(hrp.beatsPerMinute);
    const b = buckets.get(slot) || { sum: 0, n: 0, max: -Infinity, maxMin: mins };
    b.sum += bpm;
    b.n++;
    if (bpm > b.max) { b.max = bpm; b.maxMin = mins; }
    buckets.set(slot, b);
  }
  // value: the 5-minute average (plotted); max/maxMin: the highest single
  // sample in the slot and its minute, so a short peak isn't averaged away
  return [...buckets.entries()]
    .map(([slot, b]) => ({ slot, value: Math.round(b.sum / b.n), max: Math.round(b.max), maxMin: b.maxMin }))
    .sort((a, b) => a.slot - b.slot);
}

const parseDuration = (d) => { // proto Duration JSON: "3600s" / "3600.5s"
  if (d == null) return null;
  const n = parseFloat(String(d));
  return Number.isNaN(n) ? null : n;
};
const prettyType = (t) => String(t || '')
  .toLowerCase().replace(/_/g, ' ')
  .replace(/\b\w/g, (c) => c.toUpperCase());

export function normalizeExercise(points, startIso, endExIso) {
  const out = [];
  for (const p of points) {
    const ex = p.exercise || unionOf(p);
    if (!ex || !ex.interval) continue;
    const iv = ex.interval;
    let dateIso = civilToIso(iv.civilStartTime);
    let timeStr = null;
    if (iv.civilStartTime && iv.civilStartTime.time) {
      const t = iv.civilStartTime.time;
      timeStr = `${String(t.hours || 0).padStart(2, '0')}:${String(t.minutes || 0).padStart(2, '0')}`;
    } else if (iv.startTime) {
      // the clock where it was recorded (startUtcOffset), else this browser's
      const off = durOffset(iv.startUtcOffset);
      const d = new Date(iv.startTime);
      if (off != null) {
        const wall = new Date(d.getTime() + off * 60000);
        dateIso = dateIso || wall.toISOString().slice(0, 10);
        timeStr = wall.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
      } else {
        dateIso = dateIso || isoDate(d);
        timeStr = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
      }
    }
    if (!dateIso || dateIso < startIso || dateIso >= endExIso) continue;
    let durSec = parseDuration(ex.activeDuration);
    if (durSec == null && iv.startTime && iv.endTime) {
      durSec = (new Date(iv.endTime) - new Date(iv.startTime)) / 1000;
    }
    const ms = ex.metricsSummary || {};
    out.push({
      id: p.name ? String(p.name).split('/').pop() : null,
      startMs: iv.startTime ? new Date(iv.startTime).getTime() : null,
      endMs: iv.endTime ? new Date(iv.endTime).getTime() : null,
      dateIso,
      timeStr,
      name: ex.displayName || prettyType(ex.exerciseType) || 'Workout',
      durSec,
      distanceKm: ms.distanceMillimeters != null ? Number(ms.distanceMillimeters) / 1e6 : null,
      kcal: ms.caloriesKcal != null ? Math.round(Number(ms.caloriesKcal)) : null,
      avgHr: ms.averageHeartRateBeatsPerMinute != null ? Number(ms.averageHeartRateBeatsPerMinute) : null,
      steps: ms.steps != null ? Number(ms.steps) : null,
      azm: ms.activeZoneMinutes != null ? Number(ms.activeZoneMinutes) : null,
      elevM: ms.elevationGainMillimeters != null ? Number(ms.elevationGainMillimeters) / 1000 : null,
      paceSecPerKm: ms.averagePaceSecondsPerMeter != null ? Number(ms.averagePaceSecondsPerMeter) * 1000 : null,
      // false = recorded without GPS (distance from steps); null = not stated
      hasGps: ex.exerciseMetadata && typeof ex.exerciseMetadata.hasGps === 'boolean' ? ex.exerciseMetadata.hasGps : null,
    });
  }
  // newest first: by date, then start instant (timeStr is "09:52 AM" text,
  // which sorted mornings above afternoons)
  return dedupeWorkouts(out).sort((a, b) => (a.dateIso !== b.dateIso ? (a.dateIso < b.dateIso ? 1 : -1) : b.startMs - a.startMs));
}

// The same activity often arrives twice: once from the watch (calories and
// heart rate) and once "bare" (no calories, no heart rate, a looser window —
// likely the phone's own detection). Drop a bare record when a watch record
// overlaps at least half of the shorter of the two; if the bare one is more
// than twice as long, only when it's the same kind of activity (a 4 h
// strength log isn't a copy of a 24 min walk inside it). The kept record
// lists the dropped ids in `dupIds` so old links still resolve.
const family = (name) => {
  const n = String(name || '').toLowerCase();
  if (/walk|hik/.test(n)) return 'walk';
  if (/run|jog/.test(n)) return 'run';
  if (/strength|weight/.test(n)) return 'strength';
  if (/bik|cycl/.test(n)) return 'bike';
  return n;
};
export function dedupeWorkouts(list) {
  const rich = (w) => w.kcal != null || w.avgHr != null;
  const span = (w) => w.endMs - w.startMs;
  // distances agree within `tol` (both must be known)
  const distClose = (a, b, tol) => a.distanceKm > 0 && b.distanceKm > 0
    && Math.abs(a.distanceKm - b.distanceKm) <= tol * Math.max(a.distanceKm, b.distanceKm);
  const watch = list.filter((w) => rich(w) && w.startMs != null && w.endMs > w.startMs);
  const drop = new Set();
  for (const b of list) {
    if (rich(b) || b.startMs == null || !(b.endMs > b.startMs)) continue;
    let best = null, bestOv = 0;
    for (const r of watch) {
      const ov = Math.min(b.endMs, r.endMs) - Math.max(b.startMs, r.startMs);
      if (ov <= 0 || ov < 0.5 * Math.min(span(b), span(r))) continue;
      if (family(b.name) !== family(r.name)) {
        // different activities (a walk logged during a gym session) are kept
        // apart unless the distances say it's the same outing
        if (!distClose(b, r, 0.15)) continue;
      } else if (b.distanceKm > 0 && r.distanceKm > 0) {
        // much longer window covering more ground: not just a copy
        if (span(b) > 1.5 * span(r) && !distClose(b, r, 0.4)) continue;
      } else if (span(b) > 2.5 * span(r)) {
        continue; // no distances to compare (e.g. strength): only near-matches
      }
      if (ov > bestOv) { best = r; bestOv = ov; }
    }
    if (best) {
      drop.add(b);
      best.dupIds = [...(best.dupIds || []), b.id].filter((x) => x != null);
      // what the dropped copy recorded, shown on the kept workout's page
      best.dups = [...(best.dups || []), {
        name: b.name, timeStr: b.timeStr, durSec: b.durSec, distanceKm: b.distanceKm, steps: b.steps, paceSecPerKm: b.paceSecPerKm,
      }];
      if (best.hasGps == null && b.hasGps != null) best.hasGps = b.hasGps;
      if (best.steps == null && b.steps != null) best.steps = b.steps;
      if (best.distanceKm == null && b.distanceKm != null) best.distanceKm = b.distanceKm;
    }
  }
  return list.filter((w) => !drop.has(w));
}
