// Wall-clock time: what a clock on the wall read where an event happened.
// A sleep logged in Astana (UTC+5) should read 23:00–07:00 even when the
// dashboard is opened from another time zone. We shift the instant by the
// session's UTC offset and then format it as if it were UTC.

// UTC offset (minutes) recorded for a session, else the browser's own offset
// at that instant (the old behavior, used for demo and pre-fix cached data).
// With `ms`, a session whose start and end offsets differ (it spans a DST
// change) uses the start offset for the first half and the end offset after.
export const offsetMin = (s, ms) => {
  if (!s || !Number.isFinite(s.tzOffsetMin)) {
    return -new Date(ms != null ? ms : s.startMs).getTimezoneOffset();
  }
  if (ms != null && Number.isFinite(s.tzStartOffsetMin) && s.tzStartOffsetMin !== s.tzOffsetMin
      && ms < (s.startMs + s.endMs) / 2) return s.tzStartOffsetMin;
  return s.tzOffsetMin;
};

export const toWall = (ms, offMin) => ms + offMin * 60000;

export const wallClock = (wallMs) =>
  new Date(wallMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
