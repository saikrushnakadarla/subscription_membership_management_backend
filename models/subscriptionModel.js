const { exec, execOne } = require('../config/db');
const { buildUpdate, likeTerm } = require('../utils/sql');

const BASE_SELECT = `
  SELECT s.id, s.subscription_code, s.user_id, s.plan_id, s.status, s.payment_status,
         s.start_date, s.expiry_date, s.activated_at, s.cancelled_at, s.cancellation_reason,
         s.approved_by, s.approved_at, s.coupon_id, s.total_amount, s.amount_paid, s.balance_amount,
         s.notes, s.created_by, s.created_at, s.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone, u.status AS customer_status,
         p.name AS plan_name, p.price AS plan_price, p.duration_value AS plan_duration_value,
         p.duration_unit AS plan_duration_unit, p.status AS plan_status, p.description AS plan_description,
         ap.name AS approved_by_name
  FROM subscriptions s
  JOIN users u ON u.id = s.user_id
  JOIN membership_plans p ON p.id = s.plan_id
  LEFT JOIN users ap ON ap.id = s.approved_by`;

async function findById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE s.id = ? LIMIT 1`, [id]);
}

/** Row-lock the subscription for the duration of a transaction. */
async function lockById(executor, id) {
  return execOne(executor, 'SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [id]);
}

async function create(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO subscriptions (subscription_code, user_id, plan_id, status, payment_status, coupon_id,
                                total_amount, amount_paid, balance_amount, notes, created_by)
     VALUES (?, ?, ?, 'pending', 'unpaid', ?, ?, 0, ?, ?, ?)`,
    [
      data.subscription_code,
      data.user_id,
      data.plan_id,
      data.coupon_id || null,
      data.total_amount ?? 0,
      data.total_amount ?? 0,
      data.notes || null,
      data.created_by || null,
    ]
  );
  return result.insertId;
}

async function update(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE subscriptions SET ${clause} WHERE id = ?`, [...values, id]);
}

async function list(executor, filters) {
  const { search, status, payment_status, plan_id, user_id, offset, limit, expiry_from, expiry_to } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(s.subscription_code LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR p.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  if (status) {
    where.push('s.status = ?');
    params.push(status);
  }
  if (payment_status) {
    where.push('s.payment_status = ?');
    params.push(payment_status);
  }
  if (plan_id) {
    where.push('s.plan_id = ?');
    params.push(plan_id);
  }
  if (user_id) {
    where.push('s.user_id = ?');
    params.push(user_id);
  }
  if (expiry_from) {
    where.push('s.expiry_date >= ?');
    params.push(expiry_from);
  }
  if (expiry_to) {
    where.push('s.expiry_date <= ?');
    params.push(expiry_to);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscriptions s
     JOIN users u ON u.id = s.user_id JOIN membership_plans p ON p.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql}
     ORDER BY FIELD(s.status, 'pending', 'active', 'expired', 'cancelled'), s.created_at DESC, s.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function addHistory(executor, entry) {
  const [result] = await executor.execute(
    `INSERT INTO subscription_history (subscription_id, action, from_status, to_status, from_plan_id, to_plan_id, notes, performed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.subscription_id,
      entry.action,
      entry.from_status || null,
      entry.to_status || null,
      entry.from_plan_id || null,
      entry.to_plan_id || null,
      entry.notes || null,
      entry.performed_by || null,
    ]
  );
  return result.insertId;
}

async function getHistory(executor, subscriptionId) {
  return exec(
    executor,
    `SELECT h.id, h.action, h.from_status, h.to_status, h.from_plan_id, h.to_plan_id, h.notes,
            h.performed_by, h.created_at, fp.name AS from_plan_name, tp.name AS to_plan_name, u.name AS performed_by_name
     FROM subscription_history h
     LEFT JOIN membership_plans fp ON fp.id = h.from_plan_id
     LEFT JOIN membership_plans tp ON tp.id = h.to_plan_id
     LEFT JOIN users u ON u.id = h.performed_by
     WHERE h.subscription_id = ?
     ORDER BY h.id DESC`,
    [subscriptionId]
  );
}

async function upcomingRenewals(executor, { today, until, search, offset, limit }) {
  const where = [`s.status = 'active'`, 's.expiry_date >= ?', 's.expiry_date <= ?'];
  const params = [today, until];
  if (search) {
    where.push('(s.subscription_code LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR p.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscriptions s JOIN users u ON u.id = s.user_id JOIN membership_plans p ON p.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY s.expiry_date ASC, s.id ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function expiringBetween(executor, { from, to }) {
  return exec(
    executor,
    `${BASE_SELECT} WHERE s.status = 'active' AND s.expiry_date >= ? AND s.expiry_date <= ? ORDER BY s.expiry_date ASC`,
    [from, to]
  );
}

async function expiredList(executor, { search, offset, limit }) {
  const where = [`s.status = 'expired'`];
  const params = [];
  if (search) {
    where.push('(s.subscription_code LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR p.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscriptions s JOIN users u ON u.id = s.user_id JOIN membership_plans p ON p.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY s.expiry_date DESC, s.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

/** All subscriptions (with plan + invoices + payments) for a customer profile. */
async function listByUser(executor, userId, { offset = 0, limit = 50 } = {}) {
  const rows = await exec(
    executor,
    `${BASE_SELECT} WHERE s.user_id = ? ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`,
    [userId, limit, offset]
  );
  return rows;
}

/** Active subscriptions whose expiry date has passed (candidates for expiry). */
async function findLapsed(executor, today) {
  return exec(
    executor,
    `SELECT id, user_id, plan_id, status, subscription_code, expiry_date FROM subscriptions
     WHERE status = 'active' AND expiry_date < ?`,
    [today]
  );
}

module.exports = {
  findById,
  lockById,
  create,
  update,
  list,
  addHistory,
  getHistory,
  upcomingRenewals,
  expiringBetween,
  expiredList,
  listByUser,
  findLapsed,
};
