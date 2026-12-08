// Wall-clock time: what a clock on the wall read where an event happened.
// A sleep logged in Astana (UTC+5) should read 23:00–07:00 even when the
// dashboard is opened from another time zone. We shift the instant by the
// session's UTC offset and then format it as if it were UTC.

// UTC offset (minutes) recorded for a session, else the browser's own offset
// at that instant (the old behavior, used for demo and pre-fix cached data).
export const offsetMin = (s) =>
  (s && Number.isFinite(s.tzOffsetMin) ? s.tzOffsetMin : -new Date(s.startMs).getTimezoneOffset());

export const toWall = (ms, offMin) => ms + offMin * 60000;

export const wallClock = (wallMs) =>
  new Date(wallMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
