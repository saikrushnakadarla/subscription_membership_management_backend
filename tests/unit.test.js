const {
  addDays,
  addMonths,
  addDuration,
  calculateExpiry,
  diffDays,
  isValidDateStr,
  toMysqlDateTime,
} = require('../utils/dates');
const { round2, toNumber, formatINR } = require('../utils/money');
const { computeDiscount } = require('../services/couponService');

describe('date utilities', () => {
  test('addDays crosses month and year boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29'); // leap year
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  test('addMonths clamps to the last day of the target month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', 1)).toBe('2026-02-15');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
  });

  test('membership periods are inclusive (expiry = start + duration - 1 day)', () => {
    expect(calculateExpiry('2026-01-01', 1, 'months')).toBe('2026-01-31');
    expect(calculateExpiry('2026-01-01', 30, 'days')).toBe('2026-01-30');
    expect(calculateExpiry('2026-01-01', 1, 'years')).toBe('2026-12-31');
    expect(calculateExpiry('2026-01-31', 1, 'months')).toBe('2026-02-27');
    expect(addDuration('2026-01-01', 2, 'years')).toBe('2028-01-01');
  });

  test('diffDays and validity checks', () => {
    expect(diffDays('2026-01-01', '2026-01-31')).toBe(30);
    expect(diffDays('2026-01-31', '2026-01-01')).toBe(-30);
    expect(diffDays('bad', '2026-01-01')).toBeNull();
    expect(isValidDateStr('2026-02-29')).toBe(false);
    expect(isValidDateStr('2028-02-29')).toBe(true);
    expect(isValidDateStr('2026-13-01')).toBe(false);
  });

  test('toMysqlDateTime normalizes date-only strings', () => {
    expect(toMysqlDateTime('2026-05-10')).toBe('2026-05-10 00:00:00');
    expect(toMysqlDateTime(new Date(2026, 4, 10, 9, 5, 7))).toBe('2026-05-10 09:05:07');
    expect(() => toMysqlDateTime('not-a-date')).toThrow();
  });
});

describe('money utilities', () => {
  test('round2 avoids floating point drift', () => {
    expect(round2(1.005)).toBeCloseTo(1.01, 5);
    expect(round2(10.235)).toBe(10.24);
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });

  test('toNumber falls back to 0 for invalid input', () => {
    expect(toNumber('125.5')).toBe(125.5);
    expect(toNumber(null)).toBe(0);
    expect(toNumber('abc')).toBe(0);
  });

  test('formatINR groups using the Indian numbering system', () => {
    expect(formatINR(1234567.5)).toBe('12,34,567.50');
    expect(formatINR(999)).toBe('999.00');
    expect(formatINR(100000)).toBe('1,00,000.00');
    expect(formatINR(-1500)).toBe('-1,500.00');
  });
});

describe('coupon discount calculation', () => {
  const future = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const base = {
    status: 'active',
    valid_from: `${past} 00:00:00`,
    valid_until: `${future} 23:59:59`,
    usage_limit: null,
    used_count: 0,
    min_order_amount: 0,
    discount_type: 'percent',
    discount_value: 10,
    max_discount_amount: null,
  };

  test('percentage discount with cap', () => {
    expect(computeDiscount({ ...base, discount_value: 10 }, 2000)).toEqual({ discount: 200, total: 1800 });
    expect(computeDiscount({ ...base, discount_value: 20, max_discount_amount: 300 }, 2000)).toEqual({
      discount: 300,
      total: 1700,
    });
  });

  test('fixed discount never exceeds the price', () => {
    expect(computeDiscount({ ...base, discount_type: 'fixed', discount_value: 500 }, 2000)).toEqual({
      discount: 500,
      total: 1500,
    });
    expect(computeDiscount({ ...base, discount_type: 'fixed', discount_value: 5000 }, 2000)).toEqual({
      discount: 2000,
      total: 0,
    });
  });

  test('rules: inactive, expired, not started, usage limit, minimum order', () => {
    expect(() => computeDiscount({ ...base, status: 'inactive' }, 1000)).toThrow(/not active/i);
    expect(() => computeDiscount({ ...base, valid_until: `${past} 00:00:00` }, 1000)).toThrow(/expired/i);
    expect(() => computeDiscount({ ...base, valid_from: `${future} 00:00:00` }, 1000)).toThrow(/not yet valid/i);
    expect(() => computeDiscount({ ...base, usage_limit: 2, used_count: 2 }, 1000)).toThrow(/usage limit/i);
    expect(() => computeDiscount({ ...base, min_order_amount: 5000 }, 1000)).toThrow(/minimum order/i);
    expect(() => computeDiscount(null, 1000)).toThrow(/invalid coupon/i);
  });
});
