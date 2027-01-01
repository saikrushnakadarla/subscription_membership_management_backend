const { exec, execOne } = require('../config/db');
const { buildUpdate, likeTerm } = require('../utils/sql');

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

async function list(executor, { search, status, offset, limit, sort }) {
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

async function findById(executor, id) {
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

async function findActive(executor, id) {
  return execOne(executor, `SELECT * FROM membership_plans WHERE id = ? AND status = 'active' LIMIT 1`, [id]);
}

async function listActive(executor, { search } = {}) {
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

async function create(executor, data) {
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

async function update(executor, id, fields) {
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
    await executor.execute('INSERT INTO plan_features (plan_id, feature, sort_order) VALUES (?, ?, ?)', [
      planId,
      text,
      order++,
    ]);
  }
}

async function remove(executor, id) {
  await executor.execute('DELETE FROM membership_plans WHERE id = ?', [id]);
}

async function countSubscriptions(executor, planId) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM subscriptions WHERE plan_id = ?', [planId]);
  return Number(row.total);
}

module.exports = {
  list,
  findById,
  findActive,
  listActive,
  existsByNameOrSlug,
  create,
  update,
  replaceFeatures,
  remove,
  countSubscriptions,
};
