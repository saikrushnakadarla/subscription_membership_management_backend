const { exec, execOne } = require('../config/db');
const { likeTerm } = require('../utils/sql');

const BASE_SELECT = `
  SELECT pay.id, pay.payment_code, pay.receipt_no, pay.subscription_id, pay.invoice_id, pay.customer_id,
         pay.amount, pay.method, pay.reference_no, pay.paid_at, pay.notes, pay.recorded_by,
         pay.idempotency_key, pay.created_at, pay.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
         s.subscription_code, s.plan_id, p.name AS plan_name, s.status AS subscription_status,
         i.invoice_no, i.invoice_type, i.status AS invoice_status,
         i.amount AS invoice_amount, i.amount_paid AS invoice_amount_paid,
         (i.amount - i.amount_paid) AS invoice_balance,
         rb.name AS recorded_by_name
  FROM payments pay
  JOIN users u ON u.id = pay.customer_id
  JOIN subscriptions s ON s.id = pay.subscription_id
  JOIN membership_plans p ON p.id = s.plan_id
  JOIN invoices i ON i.id = pay.invoice_id
  LEFT JOIN users rb ON rb.id = pay.recorded_by`;

async function list(executor, filters) {
  const { search, method, customer_id, subscription_id, from, to, offset, limit } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push(
      '(pay.payment_code LIKE ? OR pay.receipt_no LIKE ? OR pay.reference_no LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR s.subscription_code LIKE ? OR i.invoice_no LIKE ?)'
    );
    const term = likeTerm(search);
    params.push(term, term, term, term, term, term, term);
  }
  if (method) {
    where.push('pay.method = ?');
    params.push(method);
  }
  if (customer_id) {
    where.push('pay.customer_id = ?');
    params.push(customer_id);
  }
  if (subscription_id) {
    where.push('pay.subscription_id = ?');
    params.push(subscription_id);
  }
  if (from) {
    where.push('pay.paid_at >= ?');
    params.push(`${from} 00:00:00`);
  }
  if (to) {
    where.push('pay.paid_at <= ?');
    params.push(`${to} 23:59:59`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM payments pay
     JOIN users u ON u.id = pay.customer_id
     JOIN subscriptions s ON s.id = pay.subscription_id
     JOIN invoices i ON i.id = pay.invoice_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY pay.paid_at DESC, pay.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE pay.id = ? LIMIT 1`, [id]);
}

async function listBySubscription(executor, subscriptionId) {
  return exec(executor, `${BASE_SELECT} WHERE pay.subscription_id = ? ORDER BY pay.paid_at DESC, pay.id DESC`, [
    subscriptionId,
  ]);
}

async function listByCustomer(executor, customerId) {
  return exec(executor, `${BASE_SELECT} WHERE pay.customer_id = ? ORDER BY pay.paid_at DESC, pay.id DESC`, [customerId]);
}

async function findByIdempotencyKey(executor, key) {
  if (!key) return null;
  const row = await execOne(executor, 'SELECT id, payment_code, receipt_no, invoice_id FROM payments WHERE idempotency_key = ? LIMIT 1', [key]);
  return row ? findById(executor, row.id) : null;
}

async function findByMethodReference(executor, method, referenceNo) {
  if (!referenceNo) return null;
  const row = await execOne(executor, 'SELECT id FROM payments WHERE method = ? AND reference_no = ? LIMIT 1', [
    method,
    referenceNo,
  ]);
  return row || null;
}

async function create(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO payments (payment_code, receipt_no, subscription_id, invoice_id, customer_id, amount, method,
                           reference_no, paid_at, notes, recorded_by, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.payment_code,
      data.receipt_no,
      data.subscription_id,
      data.invoice_id,
      data.customer_id,
      data.amount,
      data.method,
      data.reference_no || null,
      data.paid_at,
      data.notes || null,
      data.recorded_by || null,
      data.idempotency_key || null,
    ]
  );
  return result.insertId;
}

module.exports = { list, findById, listBySubscription, listByCustomer, findByIdempotencyKey, findByMethodReference, create };
