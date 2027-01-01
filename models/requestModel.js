const { exec, execOne } = require('../config/db');
const { buildUpdate, likeTerm } = require('../utils/sql');

const BASE_SELECT = `
  SELECT r.id, r.subscription_id, r.customer_id, r.request_type, r.requested_plan_id, r.status, r.reason,
         r.admin_remarks, r.reviewed_by, r.reviewed_at, r.created_at, r.updated_at,
         u.name AS customer_name, u.email AS customer_email,
         s.subscription_code, s.status AS subscription_status, s.plan_id AS current_plan_id,
         s.expiry_date AS current_expiry_date, s.payment_status,
         cp.name AS current_plan_name, cp.price AS current_plan_price,
         rp.name AS requested_plan_name, rp.price AS requested_plan_price,
         rp.duration_value AS requested_plan_duration_value, rp.duration_unit AS requested_plan_duration_unit,
         rv.name AS reviewed_by_name
  FROM subscription_requests r
  JOIN users u ON u.id = r.customer_id
  JOIN subscriptions s ON s.id = r.subscription_id
  JOIN membership_plans cp ON cp.id = s.plan_id
  LEFT JOIN membership_plans rp ON rp.id = r.requested_plan_id
  LEFT JOIN users rv ON rv.id = r.reviewed_by`;

async function list(executor, filters) {
  const { search, status, request_type, customer_id, subscription_id, offset, limit } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR s.subscription_code LIKE ? OR cp.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  if (status) {
    where.push('r.status = ?');
    params.push(status);
  }
  if (request_type) {
    where.push('r.request_type = ?');
    params.push(request_type);
  }
  if (customer_id) {
    where.push('r.customer_id = ?');
    params.push(customer_id);
  }
  if (subscription_id) {
    where.push('r.subscription_id = ?');
    params.push(subscription_id);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscription_requests r
     JOIN users u ON u.id = r.customer_id
     JOIN subscriptions s ON s.id = r.subscription_id
     JOIN membership_plans cp ON cp.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql}
     ORDER BY FIELD(r.status, 'pending', 'approved', 'rejected'), r.created_at DESC, r.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE r.id = ? LIMIT 1`, [id]);
}

async function lockById(executor, id) {
  return execOne(executor, 'SELECT * FROM subscription_requests WHERE id = ? FOR UPDATE', [id]);
}

async function findPending(executor, subscriptionId, types) {
  const placeholders = types.map(() => '?').join(',');
  return execOne(
    executor,
    `SELECT id, request_type FROM subscription_requests
     WHERE subscription_id = ? AND status = 'pending' AND request_type IN (${placeholders}) LIMIT 1`,
    [subscriptionId, ...types]
  );
}

async function create(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO subscription_requests (subscription_id, customer_id, request_type, requested_plan_id, status, reason)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
    [data.subscription_id, data.customer_id, data.request_type, data.requested_plan_id || null, data.reason || null]
  );
  return result.insertId;
}

async function update(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE subscription_requests SET ${clause} WHERE id = ?`, [...values, id]);
}

module.exports = { list, findById, lockById, findPending, create, update };
