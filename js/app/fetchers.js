import { parseIso, addDays, isoDate } from './util.js';
import { metric } from './cache.js';
import { dailyRollup, listPoints, rollupToSeries, dailyTypeToSeries } from './api.js';
import { dateFilters, timeFilters } from './filters.js';
import { normalizeSleep, normalizeWeight, normalizeExercise, normalizeIntradayHr, normalizeBodyFat, normalizeHrZones } from './normalize.js';

// Physical-time bounds are padded by the largest UTC offset (±14 h): a day's
// samples recorded in another time zone (travel) fall outside the viewer's
// own midnight-to-midnight window. Normalizers then keep only the samples
// whose civil (local) date is in range.
// Local day D anywhere on Earth (UTC-12…UTC+14) lies within
// [D 00:00Z − 14 h, (D+1) 00:00Z + 12 h]; anchor on UTC midnight, not the
// viewer's, and pad 14 h both ways.
const PAD_MS = 14 * 3600 * 1000;
const padUtc = (iso, dir) => new Date(Date.parse(iso + 'T00:00:00Z') + dir * PAD_MS).toISOString();

export function fetchers(todayIso, startIso, endExIso, days = 90) {
  const today = parseIso(todayIso);
  return {
    steps: metric(`steps:${startIso}:${todayIso}`, async () =>
      rollupToSeries(await dailyRollup('steps', startIso, endExIso)).filter((r) => r.date <= todayIso)),
    azm: metric(`azm2:${startIso}:${todayIso}`, async () =>
      rollupToSeries(await dailyRollup('active-zone-minutes', startIso, endExIso)).filter((r) => r.date <= todayIso)),
    energy: metric(`energy:${startIso}:${todayIso}`, async () =>
      rollupToSeries(await dailyRollup('active-energy-burned', startIso, endExIso)).filter((r) => r.date <= todayIso)),
    distance: metric(`distance:${startIso}:${todayIso}`, async () =>
      rollupToSeries(await dailyRollup('distance', startIso, endExIso))
        .map((r) => ({ date: r.date, value: r.value != null ? r.value / 1e6 : null })) // mm → km
        .filter((r) => r.date <= todayIso)),
    floors: metric(`floors:${startIso}:${todayIso}`, async () =>
      rollupToSeries(await dailyRollup('floors', startIso, endExIso)).filter((r) => r.date <= todayIso)),

    rhr: metric(`rhr:${startIso}:${todayIso}`, async () =>
      dailyTypeToSeries(
        await listPoints('daily-resting-heart-rate', dateFilters('daily-resting-heart-rate', startIso, endExIso)),
        ['beatsPerMinute'],
      ).filter((r) => r.date >= startIso && r.date <= todayIso)),

    hrv: metric(`hrv2:${startIso}:${todayIso}`, async () =>
      dailyTypeToSeries(
        await listPoints('daily-heart-rate-variability', dateFilters('daily-heart-rate-variability', startIso, endExIso)),
        ['averageHeartRateVariabilityMilliseconds'], { strict: true },
      ).filter((r) => r.date >= startIso && r.date <= todayIso)),

    spo2: metric(`spo2:${startIso}:${todayIso}`, async () =>
      dailyTypeToSeries(
        await listPoints('daily-oxygen-saturation', dateFilters('daily-oxygen-saturation', startIso, endExIso)),
        ['averagePercentage'],
      ).filter((r) => r.date >= startIso && r.date <= todayIso)),

    rr: metric(`rr:${startIso}:${todayIso}`, async () =>
      dailyTypeToSeries(
        await listPoints('daily-respiratory-rate', dateFilters('daily-respiratory-rate', startIso, endExIso)),
        ['breathsPerMinute', 'breathsPerMinuteAverage', 'averageBreathsPerMinute'],
      ).filter((r) => r.date >= startIso && r.date <= todayIso)),

    vo2max: metric(`vo2max:${startIso}:${todayIso}`, async () =>
      dailyTypeToSeries(
        await listPoints('daily-vo2-max', dateFilters('daily-vo2-max', startIso, endExIso)),
        ['vo2Max', 'vo2MaxMillilitersPerMinuteKilogram', 'millilitersPerKilogramPerMinute'],
      ).filter((r) => r.date >= startIso && r.date <= todayIso)),

    hrzones: metric(`hrzones2:${startIso}:${todayIso}`, async () =>
      normalizeHrZones(await dailyRollup('time-in-heart-rate-zone', startIso, endExIso), startIso, todayIso)),

    bodyfat: metric(`bodyfat3:${startIso}:${todayIso}`, async () => {
      const startUtc = padUtc(startIso, -1);
      const endUtc = padUtc(endExIso, 1);
      const filters = timeFilters('body-fat', 'sample_time.physical_time', startUtc, endUtc);
      const points = await listPoints('body-fat', filters);
      return normalizeBodyFat(points, startIso, todayIso);
    }),

    sleep: metric(`sleep5:${startIso}:${todayIso}`, async () => {
      const startUtc = padUtc(startIso, -1);
      const endUtc = padUtc(endExIso, 1);
      const filters = [
        ...timeFilters('sleep', 'interval.civil_end_time', `${startIso}T00:00:00`, `${endExIso}T00:00:00`),
        ...timeFilters('sleep', 'interval.civil_end_time', startIso, endExIso),
        ...timeFilters('sleep', 'interval.end_time', startUtc, endUtc),
      ];
      // ~1.2 sessions a night with naps; leave headroom for long custom ranges
      const points = await listPoints('sleep', filters, { pageSize: 25, maxPages: Math.max(8, Math.ceil(days / 12)) });
      return normalizeSleep(points, startIso, todayIso);
    }),

    weight: metric(`weight3:${startIso}:${todayIso}`, async () => {
      const startUtc = padUtc(startIso, -1);
      const endUtc = padUtc(endExIso, 1);
      const filters = timeFilters('weight', 'sample_time.physical_time', startUtc, endUtc);
      const points = await listPoints('weight', filters);
      return normalizeWeight(points, startIso, todayIso);
    }),

    exercise: metric(`exercise7:${startIso}:${todayIso}`, async () => {
      const startUtc = padUtc(startIso, -1);
      const endUtc = padUtc(endExIso, 1);
      const filters = [
        ...timeFilters('exercise', 'interval.start_time', startUtc, endUtc),
        ...timeFilters('exercise', 'interval.civil_start_time', `${startIso}T00:00:00`, `${endExIso}T00:00:00`),
      ];
      // 25 per page is the API max; 8 pages capped the list at 200 workouts
      // (~4 weeks for someone who logs walks), so allow up to 1,000
      const points = await listPoints('exercise', filters, { pageSize: 25, maxPages: Math.max(40, Math.ceil(days / 5)) });
      const list = normalizeExercise(points, startIso, endExIso);
      // the cache stores plain JSON, so mark the cut-off on the oldest item
      if (points.truncated && !list.length) throw new Error('Google returned more workouts than the dashboard fetches (1,000) before reaching this range');
      if (points.truncated) list[list.length - 1].listCutoff = true;
      return list;
    }),

    hrToday: metric(`hr2:${todayIso}`, async () => {
      const startUtc = padUtc(todayIso, -1);
      const endUtc = padUtc(isoDate(addDays(today, 1)), 1);
      const filters = timeFilters('heart-rate', 'sample_time.physical_time', startUtc, endUtc);
      const points = await listPoints('heart-rate', filters, { pageSize: 10000, maxPages: 8 });
      return normalizeIntradayHr(points, todayIso);
    }),
  };
}
