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
  toNumber,
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const v = require('../validations/planValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Plan data access                                                    */
/* ------------------------------------------------------------------ */

async function attachFeatures(executor, plans) {
  if (!plans.length) return plans;
  const ids = plans.map((p) => p.id);
  const placeholders = ids.map(() => '?').join(',');
  const features = await exec(
    executor,
    `SELECT id, plan_id, feature, sort_order FROM plan_features WHERE plan_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`,
    ids
  );
  const grouped = new Map();
  for (const f of features) {
    if (!grouped.has(f.plan_id)) grouped.set(f.plan_id, []);
    grouped.get(f.plan_id).push(f);
  }
  return plans.map((p) => ({ ...p, features: grouped.get(p.id) || [] }));
}

async function listPlanRows(executor, { search, status, offset, limit, sort }) {
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(p.name LIKE ? OR p.description LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term);
  }
  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  const order =
    sort === 'price_asc'
      ? 'p.price ASC'
      : sort === 'price_desc'
        ? 'p.price DESC'
        : 'p.created_at DESC, p.id DESC';
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(executor, `SELECT COUNT(*) AS total FROM membership_plans p ${whereSql}`, params);
  const rows = await exec(
    executor,
    `SELECT p.id, p.name, p.slug, p.description, p.price, p.duration_value, p.duration_unit, p.status,
            p.created_by, p.created_at, p.updated_at, cu.name AS created_by_name,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id) AS total_subscriptions,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id AND s.status = 'active') AS active_subscriptions
     FROM membership_plans p
     LEFT JOIN users cu ON cu.id = p.created_by
     ${whereSql}
     ORDER BY ${order}
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows: await attachFeatures(executor, rows), total: Number(totalRow.total) };
}

/** Full plan row with features (admin/detail view). */
async function findPlanById(executor, id) {
  const plan = await execOne(
    executor,
    `SELECT p.*, cu.name AS created_by_name,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id) AS total_subscriptions,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id AND s.status = 'active') AS active_subscriptions
     FROM membership_plans p LEFT JOIN users cu ON cu.id = p.created_by
     WHERE p.id = ? LIMIT 1`,
    [id]
  );
  if (!plan) return null;
  const [withFeatures] = await attachFeatures(executor, [plan]);
  return withFeatures;
}

/** Basic active plan row (business logic). */
async function findActivePlan(executor, id) {
  return execOne(executor, `SELECT * FROM membership_plans WHERE id = ? AND status = 'active' LIMIT 1`, [id]);
}

async function listActivePlanRows(executor, { search } = {}) {
  const where = [`p.status = 'active'`];
  const params = [];
  if (search) {
    where.push('(p.name LIKE ? OR p.description LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term);
  }
  const rows = await exec(
    executor,
    `SELECT p.id, p.name, p.slug, p.description, p.price, p.duration_value, p.duration_unit, p.status, p.created_at
     FROM membership_plans p WHERE ${where.join(' AND ')}
     ORDER BY p.price ASC, p.id ASC`,
    params
  );
  return attachFeatures(executor, rows);
}

async function existsByNameOrSlug(executor, { name, slug, excludeId = null }) {
  const clauses = [];
  const params = [];
  if (name) {
    clauses.push('name = ?');
    params.push(name);
  }
  if (slug) {
    clauses.push('slug = ?');
    params.push(slug);
  }
  if (!clauses.length) return null;
  let sql = `SELECT id, name, slug FROM membership_plans WHERE (${clauses.join(' OR ')})`;
  if (excludeId) {
    sql += ' AND id <> ?';
    params.push(excludeId);
  }
  return execOne(executor, `${sql} LIMIT 1`, params);
}

async function createPlanRow(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO membership_plans (name, slug, description, price, duration_value, duration_unit, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.name,
      data.slug,
      data.description || null,
      data.price,
      data.duration_value,
      data.duration_unit,
      data.status || 'active',
      data.created_by || null,
    ]
  );
  return result.insertId;
}

async function updatePlanRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE membership_plans SET ${clause} WHERE id = ?`, [...values, id]);
}

async function replaceFeatures(executor, planId, features) {
  await executor.execute('DELETE FROM plan_features WHERE plan_id = ?', [planId]);
  let order = 0;
  for (const feature of features) {
    const text = String(feature).trim();
    if (!text) continue;
    // eslint-disable-next-line no-await-in-loop
    await executor.execute('INSERT INTO plan_features (plan_id, feature, sort_order) VALUES (?, ?, ?)', [
      planId,
      text,
      order++,
    ]);
  }
}

async function removePlanRow(executor, id) {
  await executor.execute('DELETE FROM membership_plans WHERE id = ?', [id]);
}

async function countPlanSubscriptions(executor, planId) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM subscriptions WHERE plan_id = ?', [planId]);
  return Number(row.total);
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function serializePlan(plan) {
  return {
    ...plan,
    price: toNumber(plan.price),
    features: (plan.features || []).map((f) => ({ id: f.id, feature: f.feature, sort_order: f.sort_order })),
  };
}

async function listPlans(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listPlanRows(executor, {
    search: query.search,
    status: query.status,
    sort: query.sort,
    offset,
    limit,
  });
  return { rows: rows.map(serializePlan), meta: buildMeta(total, page, limit) };
}

async function getPlan(id, executor = pool) {
  const plan = await findPlanById(executor, id);
  if (!plan) throw new AppError(404, 'Membership plan not found.');
  return serializePlan(plan);
}

async function listActivePlans(query, executor = pool) {
  const plans = await listActivePlanRows(executor, { search: query.search });
  return plans.map(serializePlan);
}

async function generateUniqueSlug(conn, name, excludeId = null) {
  const base = slugify(name) || 'plan';
  let candidate = base;
  let suffix = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await existsByNameOrSlug(conn, { slug: candidate, excludeId })) {
    candidate = `${base}-${suffix++}`;
    if (suffix > 500) throw new AppError(409, 'Unable to generate a unique plan slug.');
  }
  return candidate;
}

async function createPlan(data, actor) {
  return withTransaction(async (conn) => {
    const name = String(data.name).trim();
    const duplicate = await existsByNameOrSlug(conn, { name });
    if (duplicate) throw new AppError(409, `A membership plan named "${name}" already exists.`);
    const slug = await generateUniqueSlug(conn, name);
    const id = await createPlanRow(conn, {
      name,
      slug,
      description: data.description || null,
      price: toNumber(data.price),
      duration_value: data.duration_value,
      duration_unit: data.duration_unit,
      status: data.status || 'active',
      created_by: actor.id || null,
    });
    await replaceFeatures(conn, id, data.features || []);
    await recordAudit(conn, actor, {
      action: 'plan.created',
      entityType: 'plan',
      entityId: id,
      description: `Membership plan "${name}" created`,
      newValues: { name, price: toNumber(data.price), duration_value: data.duration_value, duration_unit: data.duration_unit, status: data.status || 'active' },
    });
    return getPlan(id, conn);
  });
}

async function updatePlan(id, data, actor) {
  return withTransaction(async (conn) => {
    const existing = await findPlanById(conn, id);
    if (!existing) throw new AppError(404, 'Membership plan not found.');
    const fields = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new AppError(422, 'Plan name is required.');
      if (name !== existing.name) {
        const duplicate = await existsByNameOrSlug(conn, { name, excludeId: id });
        if (duplicate) throw new AppError(409, `A membership plan named "${name}" already exists.`);
        fields.name = name;
        const currentSlugMatches = await existsByNameOrSlug(conn, { slug: slugify(existing.name), excludeId: id });
        // Keep slug stable unless it was auto-derived from the old name.
        if (!currentSlugMatches) fields.slug = await generateUniqueSlug(conn, name, id);
      }
    }
    if (data.description !== undefined) fields.description = data.description || null;
    if (data.price !== undefined) fields.price = toNumber(data.price);
    if (data.duration_value !== undefined) fields.duration_value = data.duration_value;
    if (data.duration_unit !== undefined) fields.duration_unit = data.duration_unit;
    if (data.status !== undefined) fields.status = data.status;
    await updatePlanRow(conn, id, fields);
    if (data.features !== undefined) {
      await replaceFeatures(conn, id, data.features || []);
    }
    await recordAudit(conn, actor, {
      action: 'plan.updated',
      entityType: 'plan',
      entityId: id,
      description: `Membership plan "${fields.name || existing.name}" updated`,
      newValues: { ...fields, ...(data.features !== undefined ? { features: data.features } : {}) },
    });
    return getPlan(id, conn);
  });
}

async function setPlanStatus(id, status, actor) {
  return withTransaction(async (conn) => {
    const existing = await findPlanById(conn, id);
    if (!existing) throw new AppError(404, 'Membership plan not found.');
    await updatePlanRow(conn, id, { status });
    await recordAudit(conn, actor, {
      action: 'plan.status_changed',
      entityType: 'plan',
      entityId: id,
      description: `Membership plan "${existing.name}" ${status === 'active' ? 'activated' : 'deactivated'}`,
      newValues: { status },
    });
    return getPlan(id, conn);
  });
}

async function deletePlan(id, actor) {
  return withTransaction(async (conn) => {
    const existing = await findPlanById(conn, id);
    if (!existing) throw new AppError(404, 'Membership plan not found.');
    const count = await countPlanSubscriptions(conn, id);
    if (count > 0) {
      throw new AppError(409, `This plan has ${count} subscription record(s) and cannot be deleted. Deactivate it instead.`);
    }
    await removePlanRow(conn, id);
    await recordAudit(conn, actor, {
      action: 'plan.deleted',
      entityType: 'plan',
      entityId: id,
      description: `Membership plan "${existing.name}" deleted`,
    });
    return { id };
  });
}

/** Customer-facing plan detail with benefits. */
async function getPublicPlan(id, executor = pool) {
  const plan = await findActivePlan(executor, id);
  if (!plan) throw new AppError(404, 'This membership plan is not available.');
  const full = await getPlan(id, executor);
  return full;
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listPlansHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listPlans(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getPlanHandler = asyncHandler(async (req, res) => sendSuccess(res, await getPlan(req.params.id)));

const createPlanHandler = asyncHandler(async (req, res) => {
  const plan = await createPlan(req.body, getActor(req));
  return sendSuccess(res, plan, 'Membership plan created successfully.', 201);
});

const updatePlanHandler = asyncHandler(async (req, res) => {
  const plan = await updatePlan(req.params.id, req.body, getActor(req));
  return sendSuccess(res, plan, 'Membership plan updated successfully.');
});

const setPlanStatusHandler = asyncHandler(async (req, res) => {
  const plan = await setPlanStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, plan, `Membership plan ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

const deletePlanHandler = asyncHandler(async (req, res) => {
  await deletePlan(req.params.id, getActor(req));
  return sendSuccess(res, null, 'Membership plan deleted successfully.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /plans:
 *   get:
 *     tags: [Plans]
 *     summary: List membership plans (paginated, searchable)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *       - { name: sort, in: query, schema: { type: string, enum: [newest, price_asc, price_desc] } }
 *     responses:
 *       200:
 *         description: Plans with features
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/Plan' } }
 *                 meta: { type: object }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: [Plans]
 *     summary: Create a membership plan (plans.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, price, duration_value, duration_unit]
 *             properties:
 *               name: { type: string, example: Gold Annual }
 *               description: { type: string }
 *               price: { type: number, example: 4999 }
 *               duration_value: { type: integer, example: 12 }
 *               duration_unit: { type: string, enum: [days, months, years] }
 *               status: { type: string, enum: [active, inactive] }
 *               features: { type: array, items: { type: string } }
 *     responses:
 *       201:
 *         description: Created plan
 *         content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Plan' } } } } }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('plans.view'), validate({ query: v.listPlansQuery }), listPlansHandler);
router.post('/', requirePermission('plans.manage'), validate({ body: v.createPlanSchema }), createPlanHandler);

/**
 * @openapi
 * /plans/{id}:
 *   get:
 *     tags: [Plans]
 *     summary: Get a plan with features
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Plan, content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Plan' } } } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     tags: [Plans]
 *     summary: Update a plan (plans.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { name: { type: string }, description: { type: string }, price: { type: number }, duration_value: { type: integer }, duration_unit: { type: string, enum: [days, months, years] }, status: { type: string, enum: [active, inactive] }, features: { type: array, items: { type: string } } } }
 *     responses:
 *       200: { description: Updated plan }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   delete:
 *     tags: [Plans]
 *     summary: Delete a plan that has no subscriptions (plans.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: Plan has subscriptions - deactivate instead }
 */
router.get('/:id', requirePermission('plans.view'), validate({ params: idParam }), getPlanHandler);
router.put('/:id', requirePermission('plans.manage'), validate({ params: idParam, body: v.updatePlanSchema }), updatePlanHandler);
router.delete('/:id', requirePermission('plans.manage'), validate({ params: idParam }), deletePlanHandler);

/**
 * @openapi
 * /plans/{id}/status:
 *   patch:
 *     tags: [Plans]
 *     summary: Activate or deactivate a plan (plans.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } }
 *     responses:
 *       200: { description: Status updated }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.patch('/:id/status', requirePermission('plans.manage'), validate({ params: idParam, body: v.statusSchema }), setPlanStatusHandler);

module.exports = {
  router,
  // queries
  attachFeatures,
  listPlanRows,
  findPlanById,
  findActivePlan,
  listActivePlanRows,
  existsByNameOrSlug,
  createPlanRow,
  updatePlanRow,
  replaceFeatures,
  removePlanRow,
  countPlanSubscriptions,
  // service
  slugify,
  serializePlan,
  listPlans,
  getPlan,
  listActivePlans,
  generateUniqueSlug,
  createPlan,
  updatePlan,
  setPlanStatus,
  deletePlan,
  getPublicPlan,
};
