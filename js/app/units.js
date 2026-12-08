// Display units. Data stays metric everywhere (as Google stores it); values
// are converted only where they're shown, so cached data and CSV sources
// never mix units. Default: US units for an en-US browser, else metric.
import { store } from './util.js';

const KEY = 'ghd_units';
export const KM_PER_MI = 1.609344;
export const KG_PER_LB = 0.45359237;
export const M_PER_FT = 0.3048;

export const unitSystem = () => store.get(KEY)
  || ((navigator.language || '').toLowerCase() === 'en-us' ? 'us' : 'metric');
export const isUS = () => unitSystem() === 'us';
export const setUnitSystem = (u) => store.set(KEY, u === 'us' ? 'us' : 'metric');

const conv = (f) => (v) => (v == null || !Number.isFinite(Number(v)) ? null : f(Number(v)));

export const U = {
  weight: conv((kg) => (isUS() ? kg / KG_PER_LB : kg)),
  weightUnit: () => (isUS() ? 'lb' : 'kg'),
  dist: conv((km) => (isUS() ? km / KM_PER_MI : km)),
  distUnit: () => (isUS() ? 'mi' : 'km'),
  elev: conv((m) => (isUS() ? m / M_PER_FT : m)),
  elevUnit: () => (isUS() ? 'ft' : 'm'),
  // one split / pace unit: a mile or a kilometre, in metres
  splitM: () => (isUS() ? KM_PER_MI * 1000 : 1000),
  splitName: () => (isUS() ? 'Mile' : 'Kilometre'),
  pace: conv((secPerKm) => (isUS() ? secPerKm * KM_PER_MI : secPerKm)),
  paceUnit: () => (isUS() ? '/mi' : '/km'),
};

// Convert a [{date, value}] series for display.
export const convSeries = (series, f) => series.map((r) => ({ ...r, value: f(r.value) }));
