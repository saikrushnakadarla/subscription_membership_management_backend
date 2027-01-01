const { exec, execOne } = require('../config/db');
const { buildUpdate, likeTerm } = require('../utils/sql');

const BASE_SELECT = `
  SELECT i.id, i.invoice_no, i.subscription_id, i.customer_id, i.invoice_type, i.description,
         i.amount, i.discount_amount, i.amount_paid, (i.amount - i.amount_paid) AS balance_amount, i.status,
         i.issue_date, i.due_date, i.paid_at, i.cancelled_at, i.notes, i.created_by, i.created_at, i.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
         s.subscription_code, s.plan_id, s.status AS subscription_status, p.name AS plan_name,
         p.duration_value AS plan_duration_value, p.duration_unit AS plan_duration_unit
  FROM invoices i
  JOIN users u ON u.id = i.customer_id
  JOIN subscriptions s ON s.id = i.subscription_id
  JOIN membership_plans p ON p.id = s.plan_id`;

async function list(executor, filters) {
  const { search, status, customer_id, subscription_id, from, to, offset, limit } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(i.invoice_no LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR s.subscription_code LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  if (status) {
    where.push('i.status = ?');
    params.push(status);
  }
  if (customer_id) {
    where.push('i.customer_id = ?');
    params.push(customer_id);
  }
  if (subscription_id) {
    where.push('i.subscription_id = ?');
    params.push(subscription_id);
  }
  if (from) {
    where.push('i.issue_date >= ?');
    params.push(from);
  }
  if (to) {
    where.push('i.issue_date <= ?');
    params.push(to);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM invoices i
     JOIN users u ON u.id = i.customer_id
     JOIN subscriptions s ON s.id = i.subscription_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY i.created_at DESC, i.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE i.id = ? LIMIT 1`, [id]);
}

async function lockById(executor, id) {
  return execOne(executor, 'SELECT * FROM invoices WHERE id = ? FOR UPDATE', [id]);
}

async function listBySubscription(executor, subscriptionId) {
  return exec(
    executor,
    `${BASE_SELECT} WHERE i.subscription_id = ? ORDER BY i.id ASC`,
    [subscriptionId]
  );
}

async function listByCustomer(executor, customerId) {
  return exec(executor, `${BASE_SELECT} WHERE i.customer_id = ? ORDER BY i.id DESC`, [customerId]);
}

async function create(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO invoices (invoice_no, subscription_id, customer_id, invoice_type, description, amount, discount_amount,
                           amount_paid, status, issue_date, due_date, notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'unpaid', ?, ?, ?, ?)`,
    [
      data.invoice_no,
      data.subscription_id,
      data.customer_id,
      data.invoice_type,
      data.description || null,
      data.amount,
      data.discount_amount || 0,
      data.issue_date,
      data.due_date,
      data.notes || null,
      data.created_by || null,
    ]
  );
  return result.insertId;
}

async function update(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE invoices SET ${clause} WHERE id = ?`, [...values, id]);
}

/** Oldest open invoice for a subscription (unpaid or partially paid). */
async function findOldestOpen(executor, subscriptionId) {
  return execOne(
    executor,
    `SELECT * FROM invoices WHERE subscription_id = ? AND status IN ('unpaid','partially_paid')
     ORDER BY id ASC LIMIT 1`,
    [subscriptionId]
  );
}

module.exports = {
  list,
  findById,
  lockById,
  listBySubscription,
  listByCustomer,
  create,
  update,
  findOldestOpen,
};
