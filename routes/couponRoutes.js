const router = require('express').Router();
const { pool, exec, execOne, withTransaction } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  validate,
  authenticate,
  requirePermission,
  getActor,
  buildUpdate,
  likeTerm,
  round2,
  toNumber,
  formatINR,
  toMysqlDateTime,
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const { findActivePlan } = require('./planRoutes');
const v = require('../validations/couponValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Coupon data access                                                  */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT c.id, c.code, c.description, c.discount_type, c.discount_value, c.max_discount_amount,
         c.min_order_amount, c.valid_from, c.valid_until, c.usage_limit, c.used_count, c.status,
         c.created_by, c.created_at, c.updated_at, cu.name AS created_by_name,
         (SELECT COALESCE(SUM(cr.discount_amount), 0) FROM coupon_redemptions cr WHERE cr.coupon_id = c.id) AS total_discount_given
  FROM coupons c
  LEFT JOIN users cu ON cu.id = c.created_by`;

async function listCouponRows(executor, { search, status, offset, limit }) {
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(c.code LIKE ? OR c.description LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term);
  }
  if (status) {
    where.push('c.status = ?');
    params.push(status);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(executor, `SELECT COUNT(*) AS total FROM coupons c ${whereSql}`, params);
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findCouponById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE c.id = ? LIMIT 1`, [id]);
}

async function findCouponByCode(executor, code) {
  return execOne(executor, `${BASE_SELECT} WHERE c.code = ? LIMIT 1`, [code]);
}

async function lockCouponByCode(executor, code) {
  return execOne(executor, 'SELECT * FROM coupons WHERE code = ? FOR UPDATE', [code]);
}

async function createCouponRow(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO coupons (code, description, discount_type, discount_value, max_discount_amount, min_order_amount,
                          valid_from, valid_until, usage_limit, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.code,
      data.description || null,
      data.discount_type,
      data.discount_value,
      data.max_discount_amount ?? null,
      data.min_order_amount ?? 0,
      data.valid_from,
      data.valid_until,
      data.usage_limit ?? null,
      data.status || 'active',
      data.created_by || null,
    ]
  );
  return result.insertId;
}

async function updateCouponRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE coupons SET ${clause} WHERE id = ?`, [...values, id]);
}

async function removeCouponRow(executor, id) {
  await executor.execute('DELETE FROM coupons WHERE id = ?', [id]);
}

async function incrementUsage(executor, couponId) {
  const [result] = await executor.execute(
    'UPDATE coupons SET used_count = used_count + 1 WHERE id = ? AND (usage_limit IS NULL OR used_count < usage_limit)',
    [couponId]
  );
  return result.affectedRows > 0;
}

async function addRedemption(executor, { coupon_id, user_id, subscription_id, discount_amount }) {
  await executor.execute(
    'INSERT INTO coupon_redemptions (coupon_id, user_id, subscription_id, discount_amount) VALUES (?, ?, ?, ?)',
    [coupon_id, user_id, subscription_id, discount_amount]
  );
}

async function listRedemptions(executor, couponId) {
  return exec(
    executor,
    `SELECT cr.id, cr.discount_amount, cr.redeemed_at, u.name AS customer_name, u.email AS customer_email,
            s.subscription_code, s.id AS subscription_id
     FROM coupon_redemptions cr
     JOIN users u ON u.id = cr.user_id
     JOIN subscriptions s ON s.id = cr.subscription_id
     WHERE cr.coupon_id = ?
     ORDER BY cr.redeemed_at DESC, cr.id DESC`,
    [couponId]
  );
}

async function countRedemptions(executor, couponId) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM coupon_redemptions WHERE coupon_id = ?', [couponId]);
  return Number(row.total);
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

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
  const plan = await findActivePlan(executor, planId);
  if (!plan) throw new AppError(404, 'This membership plan is not available.');
  const coupon = await findCouponByCode(executor, normalized);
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
  const { rows, total } = await listCouponRows(executor, {
    search: query.search,
    status: query.status,
    offset,
    limit,
  });
  return { rows: rows.map(serializeCoupon), meta: buildMeta(total, page, limit) };
}

async function getCoupon(id, executor = pool) {
  const coupon = await findCouponById(executor, id);
  if (!coupon) throw new AppError(404, 'Coupon not found.');
  const redemptions = await listRedemptions(executor, id);
  return {
    ...serializeCoupon(coupon),
    total_discount_given: toNumber(coupon.total_discount_given),
    redemptions,
  };
}

async function createCoupon(data, actor) {
  const code = normalizeCode(data.code);
  return withTransaction(async (conn) => {
    const existing = await findCouponByCode(conn, code);
    if (existing) throw new AppError(409, `Coupon code "${code}" already exists.`);
    const id = await createCouponRow(conn, {
      ...data,
      code,
      valid_from: toMysqlDateTime(data.valid_from),
      valid_until: toMysqlDateTime(data.valid_until),
      created_by: actor.id || null,
    });
    await recordAudit(conn, actor, {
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
    const existing = await findCouponById(conn, id);
    if (!existing) throw new AppError(404, 'Coupon not found.');
    const fields = {};
    if (data.code !== undefined) {
      const code = normalizeCode(data.code);
      if (code !== existing.code) {
        const duplicate = await findCouponByCode(conn, code);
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
    await updateCouponRow(conn, id, fields);
    await recordAudit(conn, actor, {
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
    const existing = await findCouponById(conn, id);
    if (!existing) throw new AppError(404, 'Coupon not found.');
    await updateCouponRow(conn, id, { status });
    await recordAudit(conn, actor, {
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
    const existing = await findCouponById(conn, id);
    if (!existing) throw new AppError(404, 'Coupon not found.');
    const redemptions = await countRedemptions(conn, id);
    if (redemptions > 0) {
      throw new AppError(409, 'This coupon has already been redeemed and cannot be deleted. Deactivate it instead.');
    }
    await removeCouponRow(conn, id);
    await recordAudit(conn, actor, {
      action: 'coupon.deleted',
      entityType: 'coupon',
      entityId: id,
      description: `Coupon ${existing.code} deleted`,
    });
    return { id };
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listCouponsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listCoupons(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getCouponHandler = asyncHandler(async (req, res) => sendSuccess(res, await getCoupon(req.params.id)));

const createCouponHandler = asyncHandler(async (req, res) => {
  const coupon = await createCoupon(req.body, getActor(req));
  return sendSuccess(res, coupon, 'Coupon created successfully.', 201);
});

const updateCouponHandler = asyncHandler(async (req, res) => {
  const coupon = await updateCoupon(req.params.id, req.body, getActor(req));
  return sendSuccess(res, coupon, 'Coupon updated successfully.');
});

const setCouponStatusHandler = asyncHandler(async (req, res) => {
  const coupon = await setCouponStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, coupon, `Coupon ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

const deleteCouponHandler = asyncHandler(async (req, res) => {
  await deleteCoupon(req.params.id, getActor(req));
  return sendSuccess(res, null, 'Coupon deleted successfully.');
});

const validateCouponHandler = asyncHandler(async (req, res) => {
  const data = await validateForPlan(req.body.code, req.body.plan_id, pool);
  return sendSuccess(res, data, 'Coupon applied successfully.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /coupons:
 *   get:
 *     tags: [Coupons]
 *     summary: List coupons (coupons.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *     responses:
 *       200: { description: Paginated coupons, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Coupon' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Coupons]
 *     summary: Create a coupon (coupons.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, discount_type, discount_value, valid_from, valid_until]
 *             properties:
 *               code: { type: string, example: WELCOME10 }
 *               description: { type: string }
 *               discount_type: { type: string, enum: [percent, fixed] }
 *               discount_value: { type: number, example: 10 }
 *               max_discount_amount: { type: number, nullable: true }
 *               min_order_amount: { type: number, default: 0 }
 *               valid_from: { type: string, example: '2026-01-01' }
 *               valid_until: { type: string, example: '2026-12-31' }
 *               usage_limit: { type: integer, nullable: true }
 *               status: { type: string, enum: [active, inactive] }
 *     responses:
 *       201: { description: Coupon created }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('coupons.view'), validate({ query: v.listCouponsQuery }), listCouponsHandler);
router.post('/', requirePermission('coupons.manage'), validate({ body: v.createCouponSchema }), createCouponHandler);

/**
 * @openapi
 * /coupons/{id}:
 *   get:
 *     tags: [Coupons]
 *     summary: Coupon detail with redemption history (coupons.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Coupon with redemptions }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     tags: [Coupons]
 *     summary: Update a coupon (coupons.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object } } } }
 *     responses:
 *       200: { description: Updated coupon }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   delete:
 *     tags: [Coupons]
 *     summary: Delete an unused coupon (coupons.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: Coupon has redemptions }
 */
router.get('/:id', requirePermission('coupons.view'), validate({ params: idParam }), getCouponHandler);
router.put('/:id', requirePermission('coupons.manage'), validate({ params: idParam, body: v.updateCouponSchema }), updateCouponHandler);
router.delete('/:id', requirePermission('coupons.manage'), validate({ params: idParam }), deleteCouponHandler);

/**
 * @openapi
 * /coupons/{id}/status:
 *   patch:
 *     tags: [Coupons]
 *     summary: Activate or deactivate a coupon (coupons.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } } }
 *     responses:
 *       200: { description: Status updated }
 */
router.patch('/:id/status', requirePermission('coupons.manage'), validate({ params: idParam, body: v.statusSchema }), setCouponStatusHandler);

module.exports = {
  router,
  // queries
  listCouponRows,
  findCouponById,
  findCouponByCode,
  lockCouponByCode,
  createCouponRow,
  updateCouponRow,
  removeCouponRow,
  incrementUsage,
  addRedemption,
  listRedemptions,
  countRedemptions,
  // service
  normalizeCode,
  computeDiscount,
  serializeCoupon,
  validateForPlan,
  listCoupons,
  getCoupon,
  createCoupon,
  updateCoupon,
  setCouponStatus,
  deleteCoupon,
  validateCouponHandler,
};
