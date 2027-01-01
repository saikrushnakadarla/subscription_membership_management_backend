const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

function monthDescriptor(year, monthIndex) {
  const normalized = new Date(Date.UTC(year, monthIndex, 1));
  const y = normalized.getUTCFullYear();
  const m = normalized.getUTCMonth();
  return {
    key: `${y}-${pad(m + 1)}`,
    label: `${MONTH_LABELS[m]} ${y}`,
    start: `${y}-${pad(m + 1)}-01`,
    nextStart: m === 11 ? `${y + 1}-01-01` : `${y}-${pad(m + 2)}-01`,
  };
}

/** Last `count` months (including the current month), ascending. */
function lastMonths(count, endDate = new Date()) {
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    out.push(monthDescriptor(endDate.getFullYear(), endDate.getMonth() - i));
  }
  return out;
}

/** Every month from the month of `from` to the month of `to` (inclusive), ascending. */
function monthsBetween(fromStr, toStr) {
  const [fy, fm] = fromStr.split('-').map(Number);
  const [ty, tm] = toStr.split('-').map(Number);
  const out = [];
  let y = fy;
  let m = fm - 1;
  let guard = 0;
  while ((y < ty || (y === ty && m <= tm - 1)) && guard < 120) {
    out.push(monthDescriptor(y, m));
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
    guard += 1;
  }
  return out;
}

module.exports = { MONTH_LABELS, monthDescriptor, lastMonths, monthsBetween };
