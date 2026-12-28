// Civil dates are 'YYYY-MM-DD' strings, which compare correctly as text. Day
// numbers (days since 1970-01-01) are used for arithmetic. No time zones.
const DAY = 86400000;
export const WEEKDAYS = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
export const toDay = date => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY);
export const fromDay = day => new Date(day * DAY).toISOString().slice(0, 10);
export const addDays = (date, days) => fromDay(toDay(date) + days);
// 0 is Monday. 1970-01-01 was a Thursday.
export const weekday = date => ((toDay(date) + 3) % 7 + 7) % 7;
export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}
// The viewer's local date.
export function localToday(now = new Date()) {
  return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
