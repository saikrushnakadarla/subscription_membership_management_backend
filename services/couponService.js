const { pool, withTransaction } = require('../config/db');
const couponModel = require('../models/couponModel');
const planModel = require('../models/planModel');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');
const { round2, toNumber, formatINR } = require('../utils/money');
const { toMysqlDateTime } = require('../utils/dates');

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

/**
 * Pure discount calculation. Throws AppError(422) when the coupon cannot be
 * applied to the given order amount at the given time.
 */
function computeDiscount(coupon, price, now = new Date()) {
  if (!coupon) throw new AppError(422, 'Invalid coupon code.', { code: 'COUPON_INVALID' });
  if (coupon.status !== 'active') throw new AppError(422, 'This coupon is not active.', { code: 'COUPON_INACTIVE' });
  const validFrom = new Date(String(coupon.valid_from).replace(' ', 'T'));
  const validUntil = new Date(String(coupon.valid_until).replace(' ', 'T'));
  if (!Number.isNaN(validFrom.getTime()) && now < validFrom) {
    throw new AppError(422, 'This coupon is not yet valid.', { code: 'COUPON_NOT_STARTED' });
  }
  if (!Number.isNaN(validUntil.getTime()) && now > validUntil) {
    throw new AppError(422, 'This coupon has expired.', { code: 'COUPON_EXPIRED' });
  }
  if (coupon.usage_limit !== null && coupon.usage_limit !== undefined && coupon.used_count >= coupon.usage_limit) {
    throw new AppError(422, 'This coupon has reached its usage limit.', { code: 'COUPON_LIMIT_REACHED' });
  }
  const amount = round2(price);
  const minOrder = toNumber(coupon.min_order_amount);
  if (amount < minOrder) {
    throw new AppError(422, `This coupon requires a minimum order of ₹${formatINR(minOrder)}.`, { code: 'COUPON_MIN_ORDER' });
  }
  let discount =
    coupon.discount_type === 'percent'
      ? round2((amount * toNumber(coupon.discount_value)) / 100)
      : round2(coupon.discount_value);
  if (coupon.discount_type === 'percent' && coupon.max_discount_amount !== null && coupon.max_discount_amount !== undefined) {
    discount = Math.min(discount, round2(coupon.max_discount_amount));
  }
  discount = Math.min(Math.max(discount, 0), amount);
  return { discount, total: round2(amount - discount) };
}

function serializeCoupon(row) {
  return {
    id: row.id,
    code: row.code,
    description: row.description,
    discount_type: row.discount_type,
    discount_value: toNumber(row.discount_value),
    max_discount_amount: row.max_discount_amount === null ? null : toNumber(row.max_discount_amount),
    min_order_amount: toNumber(row.min_order_amount),
    valid_from: row.valid_from,
    valid_until: row.valid_until,
    usage_limit: row.usage_limit,
    used_count: row.used_count,
    status: row.status,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Validate a coupon code for a customer-facing plan before they submit a request. */
async function validateForPlan(code, planId, executor = pool) {
  const normalized = normalizeCode(code);
  if (!normalized) throw new AppError(422, 'Enter a coupon code.');
  const plan = await planModel.findActive(executor, planId);
  if (!plan) throw new AppError(404, 'This membership plan is not available.');
  const coupon = await couponModel.findByCode(executor, normalized);
  const { discount, total } = computeDiscount(coupon, plan.price, new Date());
  return {
    coupon: {
      id: coupon.id,
      code: coupon.code,
      description: coupon.description,
      discount_type: coupon.discount_type,
      discount_value: toNumber(coupon.discount_value),
    },
    plan: { id: plan.id, name: plan.name, price: toNumber(plan.price) },
    price: toNumber(plan.price),
    discount,
    total,
  };
}

async function listCoupons(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await couponModel.list(executor, {
    search: query.search,
    status: query.status,
    offset,
    limit,
  });
  return { rows: rows.map(serializeCoupon), meta: buildMeta(total, page, limit) };
}

async function getCoupon(id, executor = pool) {
  const coupon = await couponModel.findById(executor, id);
  if (!coupon) throw new AppError(404, 'Coupon not found.');
  const redemptions = await couponModel.listRedemptions(executor, id);
  return {
    ...serializeCoupon(coupon),
    total_discount_given: toNumber(coupon.total_discount_given),
    redemptions,
  };
}

async function createCoupon(data, actor) {
  const code = normalizeCode(data.code);
  return withTransaction(async (conn) => {
    const existing = await couponModel.findByCode(conn, code);
    if (existing) throw new AppError(409, `Coupon code "${code}" already exists.`);
    const id = await couponModel.create(conn, {
      ...data,
      code,
      valid_from: toMysqlDateTime(data.valid_from),
      valid_until: toMysqlDateTime(data.valid_until),
      created_by: actor.id || null,
    });
    await auditService.record(conn, actor, {
      action: 'coupon.created',
      entityType: 'coupon',
      entityId: id,
      description: `Coupon ${code} created`,
      newValues: { code, discount_type: data.discount_type, discount_value: data.discount_value, status: data.status || 'active' },
    });
    return getCoupon(id, conn);
  });
}

async function updateCoupon(id, data, actor) {
  return withTransaction(async (conn) => {
    const existing = await couponModel.findById(conn, id);
    if (!existing) throw new AppError(404, 'Coupon not found.');
    const fields = {};
    if (data.code !== undefined) {
      const code = normalizeCode(data.code);
      if (code !== existing.code) {
        const duplicate = await couponModel.findByCode(conn, code);
        if (duplicate && duplicate.id !== id) throw new AppError(409, `Coupon code "${code}" already exists.`);
        fields.code = code;
      }
    }
    for (const key of ['description', 'discount_type', 'discount_value', 'min_order_amount', 'status']) {
      if (data[key] !== undefined) fields[key] = data[key];
    }
    if (data.max_discount_amount !== undefined) fields.max_discount_amount = data.max_discount_amount;
    if (data.usage_limit !== undefined) {
      if (data.usage_limit !== null && data.usage_limit < existing.used_count) {
        throw new AppError(422, `Usage limit cannot be lower than the ${existing.used_count} times this coupon has already been used.`);
      }
      fields.usage_limit = data.usage_limit;
    }
    if (data.valid_from !== undefined) fields.valid_from = toMysqlDateTime(data.valid_from);
    if (data.valid_until !== undefined) fields.valid_until = toMysqlDateTime(data.valid_until);
    const nextFrom = fields.valid_from || existing.valid_from;
    const nextUntil = fields.valid_until || existing.valid_until;
    if (new Date(String(nextUntil).replace(' ', 'T')) <= new Date(String(nextFrom).replace(' ', 'T'))) {
      throw new AppError(422, 'Valid until must be after valid from.');
    }
    const nextType = fields.discount_type || existing.discount_type;
    if (nextType === 'percent' && fields.discount_value !== undefined && fields.discount_value > 100) {
      throw new AppError(422, 'Percentage discount cannot exceed 100.');
    }
    await couponModel.update(conn, id, fields);
    await auditService.record(conn, actor, {
      action: 'coupon.updated',
      entityType: 'coupon',
      entityId: id,
      description: `Coupon ${fields.code || existing.code} updated`,
      newValues: fields,
    });
    return getCoupon(id, conn);
  });
}

async function setCouponStatus(id, status, actor) {
  return withTransaction(async (conn) => {
    const existing = await couponModel.findById(conn, id);
    if (!existing) throw new AppError(404, 'Coupon not found.');
    await couponModel.update(conn, id, { status });
    await auditService.record(conn, actor, {
      action: 'coupon.status_changed',
      entityType: 'coupon',
      entityId: id,
      description: `Coupon ${existing.code} set to ${status}`,
      newValues: { status },
    });
    return getCoupon(id, conn);
  });
}

async function deleteCoupon(id, actor) {
  return withTransaction(async (conn) => {
    const existing = await couponModel.findById(conn, id);
    if (!existing) throw new AppError(404, 'Coupon not found.');
    const redemptions = await couponModel.countRedemptions(conn, id);
    if (redemptions > 0) {
      throw new AppError(409, 'This coupon has already been redeemed and cannot be deleted. Deactivate it instead.');
    }
    await couponModel.remove(conn, id);
    await auditService.record(conn, actor, {
      action: 'coupon.deleted',
      entityType: 'coupon',
      entityId: id,
      description: `Coupon ${existing.code} deleted`,
    });
    return { id };
  });
}

module.exports = {
  normalizeCode,
  computeDiscount,
  validateForPlan,
  listCoupons,
  getCoupon,
  createCoupon,
  updateCoupon,
  setCouponStatus,
  deleteCoupon,
};
