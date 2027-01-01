const { exec, execOne } = require('../config/db');
const { buildUpdate, likeTerm } = require('../utils/sql');

const BASE_SELECT = `
  SELECT c.id, c.code, c.description, c.discount_type, c.discount_value, c.max_discount_amount,
         c.min_order_amount, c.valid_from, c.valid_until, c.usage_limit, c.used_count, c.status,
         c.created_by, c.created_at, c.updated_at, cu.name AS created_by_name,
         (SELECT COALESCE(SUM(cr.discount_amount), 0) FROM coupon_redemptions cr WHERE cr.coupon_id = c.id) AS total_discount_given
  FROM coupons c
  LEFT JOIN users cu ON cu.id = c.created_by`;

async function list(executor, { search, status, offset, limit }) {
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

async function findById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE c.id = ? LIMIT 1`, [id]);
}

async function findByCode(executor, code) {
  return execOne(executor, `${BASE_SELECT} WHERE c.code = ? LIMIT 1`, [code]);
}

async function lockByCode(executor, code) {
  return execOne(executor, 'SELECT * FROM coupons WHERE code = ? FOR UPDATE', [code]);
}

async function create(executor, data) {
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

async function update(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE coupons SET ${clause} WHERE id = ?`, [...values, id]);
}

async function remove(executor, id) {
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

module.exports = {
  list,
  findById,
  findByCode,
  lockByCode,
  create,
  update,
  remove,
  incrementUsage,
  addRedemption,
  listRedemptions,
  countRedemptions,
};
