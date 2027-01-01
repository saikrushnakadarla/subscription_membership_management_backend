const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? round2(n) : 0;
};

/** Format an amount as Indian Rupees, e.g. 1234567.5 -> "12,34,567.50" */
function formatINR(value) {
  const amount = round2(Number(value) || 0);
  const negative = amount < 0;
  const [whole, fraction] = Math.abs(amount).toFixed(2).split('.');
  const lastThree = whole.slice(-3);
  const other = whole.slice(0, -3);
  const grouped = other ? other.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + lastThree : lastThree;
  return `${negative ? '-' : ''}${grouped}.${fraction}`;
}

module.exports = { round2, toNumber, formatINR };
