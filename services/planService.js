const { pool, withTransaction } = require('../config/db');
const planModel = require('../models/planModel');
const subscriptionModel = require('../models/subscriptionModel');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');
const { toNumber } = require('../utils/money');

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
  const { rows, total } = await planModel.list(executor, {
    search: query.search,
    status: query.status,
    sort: query.sort,
    offset,
    limit,
  });
  return { rows: rows.map(serializePlan), meta: buildMeta(total, page, limit) };
}

async function getPlan(id, executor = pool) {
  const plan = await planModel.findById(executor, id);
  if (!plan) throw new AppError(404, 'Membership plan not found.');
  return serializePlan(plan);
}

async function listActivePlans(query, executor = pool) {
  const plans = await planModel.listActive(executor, { search: query.search });
  return plans.map(serializePlan);
}

async function generateUniqueSlug(conn, name, excludeId = null) {
  const base = slugify(name) || 'plan';
  let candidate = base;
  let suffix = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await planModel.existsByNameOrSlug(conn, { slug: candidate, excludeId })) {
    candidate = `${base}-${suffix++}`;
    if (suffix > 500) throw new AppError(409, 'Unable to generate a unique plan slug.');
  }
  return candidate;
}

async function createPlan(data, actor) {
  return withTransaction(async (conn) => {
    const name = String(data.name).trim();
    const duplicate = await planModel.existsByNameOrSlug(conn, { name });
    if (duplicate) throw new AppError(409, `A membership plan named "${name}" already exists.`);
    const slug = await generateUniqueSlug(conn, name);
    const id = await planModel.create(conn, {
      name,
      slug,
      description: data.description || null,
      price: toNumber(data.price),
      duration_value: data.duration_value,
      duration_unit: data.duration_unit,
      status: data.status || 'active',
      created_by: actor.id || null,
    });
    await planModel.replaceFeatures(conn, id, data.features || []);
    await auditService.record(conn, actor, {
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
    const existing = await planModel.findById(conn, id);
    if (!existing) throw new AppError(404, 'Membership plan not found.');
    const fields = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new AppError(422, 'Plan name is required.');
      if (name !== existing.name) {
        const duplicate = await planModel.existsByNameOrSlug(conn, { name, excludeId: id });
        if (duplicate) throw new AppError(409, `A membership plan named "${name}" already exists.`);
        fields.name = name;
        const currentSlugMatches = await planModel.existsByNameOrSlug(conn, { slug: slugify(existing.name), excludeId: id });
        // Keep slug stable unless it was auto-derived from the old name.
        if (!currentSlugMatches) fields.slug = await generateUniqueSlug(conn, name, id);
      }
    }
    if (data.description !== undefined) fields.description = data.description || null;
    if (data.price !== undefined) fields.price = toNumber(data.price);
    if (data.duration_value !== undefined) fields.duration_value = data.duration_value;
    if (data.duration_unit !== undefined) fields.duration_unit = data.duration_unit;
    if (data.status !== undefined) fields.status = data.status;
    await planModel.update(conn, id, fields);
    if (data.features !== undefined) {
      await planModel.replaceFeatures(conn, id, data.features || []);
    }
    await auditService.record(conn, actor, {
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
    const existing = await planModel.findById(conn, id);
    if (!existing) throw new AppError(404, 'Membership plan not found.');
    await planModel.update(conn, id, { status });
    await auditService.record(conn, actor, {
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
    const existing = await planModel.findById(conn, id);
    if (!existing) throw new AppError(404, 'Membership plan not found.');
    const count = await planModel.countSubscriptions(conn, id);
    if (count > 0) {
      throw new AppError(409, `This plan has ${count} subscription record(s) and cannot be deleted. Deactivate it instead.`);
    }
    await planModel.remove(conn, id);
    await auditService.record(conn, actor, {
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
  const plan = await planModel.findActive(executor, id);
  if (!plan) throw new AppError(404, 'This membership plan is not available.');
  const full = await getPlan(id, executor);
  return full;
}

module.exports = {
  slugify,
  serializePlan,
  listPlans,
  getPlan,
  listActivePlans,
  createPlan,
  updatePlan,
  setPlanStatus,
  deletePlan,
  getPublicPlan,
};
