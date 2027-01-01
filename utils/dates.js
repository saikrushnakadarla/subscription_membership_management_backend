/**
 * Date helpers working with calendar dates as 'YYYY-MM-DD' strings to avoid
 * timezone drift between Node, MySQL and the browser. Membership periods are
 * inclusive: a 1-month plan starting 2026-01-01 expires on 2026-01-31.
 */

const pad = (n) => String(n).padStart(2, '0');

/** Today's calendar date in the server's local timezone. */
function todayStr(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Current local date-time as MySQL DATETIME string. */
function nowMysql(date = new Date()) {
  return `${todayStr(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function parseDateStr(value) {
  if (value instanceof Date) {
    return new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()));
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return null;
  const [, y, m, d] = match;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return dt;
}

function formatDateObj(dt) {
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function isValidDateStr(value) {
  return parseDateStr(value) !== null;
}

function addDays(dateStr, days) {
  const dt = parseDateStr(dateStr);
  if (!dt) throw new Error(`Invalid date: ${dateStr}`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDateObj(dt);
}

/** Add calendar months/years, clamping to the last day of the target month. */
function addMonths(dateStr, months) {
  const dt = parseDateStr(dateStr);
  if (!dt) throw new Error(`Invalid date: ${dateStr}`);
  const day = dt.getUTCDate();
  const target = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return formatDateObj(target);
}

function addDuration(dateStr, value, unit) {
  const n = Number(value);
  if (unit === 'days') return addDays(dateStr, n);
  if (unit === 'months') return addMonths(dateStr, n);
  if (unit === 'years') return addMonths(dateStr, n * 12);
  throw new Error(`Unsupported duration unit: ${unit}`);
}

/** Inclusive expiry date: start + duration - 1 day. */
function calculateExpiry(startDate, durationValue, durationUnit) {
  return addDays(addDuration(startDate, durationValue, durationUnit), -1);
}

/** Whole days from a to b (b - a). */
function diffDays(fromDateStr, toDateStr) {
  const a = parseDateStr(fromDateStr);
  const b = parseDateStr(toDateStr);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/** Convert an ISO datetime / date input into a MySQL DATETIME string (local). */
function toMysqlDateTime(input) {
  if (!input) return nowMysql();
  if (input instanceof Date) return nowMysql(input);
  const str = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return `${str} 00:00:00`;
  const dt = new Date(str);
  if (Number.isNaN(dt.getTime())) throw new Error(`Invalid datetime: ${input}`);
  return nowMysql(dt);
}

module.exports = {
  todayStr,
  nowMysql,
  parseDateStr,
  isValidDateStr,
  addDays,
  addMonths,
  addDuration,
  calculateExpiry,
  diffDays,
  toMysqlDateTime,
};
