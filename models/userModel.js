const { exec, execOne } = require('../config/db');
const { buildUpdate, likeTerm } = require('../utils/sql');

const BASE_SELECT = `
  SELECT u.id, u.role_id, r.name AS role, u.name, u.email, u.phone, u.status,
         u.last_login_at, u.created_at, u.updated_at
  FROM users u
  JOIN roles r ON r.id = u.role_id`;

async function findByEmail(executor, email) {
  return execOne(executor, `${BASE_SELECT} WHERE u.email = ? LIMIT 1`, [email]);
}

async function findById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE u.id = ? LIMIT 1`, [id]);
}

async function findWithPasswordByEmail(executor, email) {
  return execOne(
    executor,
    `SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = ? LIMIT 1`,
    [email]
  );
}

async function findWithPasswordById(executor, id) {
  return execOne(executor, `SELECT * FROM users WHERE id = ? LIMIT 1`, [id]);
}

async function getPermissions(executor, roleId) {
  const rows = await exec(
    executor,
    `SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? ORDER BY p.name`,
    [roleId]
  );
  return rows.map((r) => r.name);
}

async function create(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO users (role_id, name, email, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, ?)`,
    [data.role_id, data.name, data.email, data.phone || null, data.password_hash, data.status || 'active']
  );
  return result.insertId;
}

async function update(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE users SET ${clause} WHERE id = ?`, [...values, id]);
}

async function updatePassword(executor, id, passwordHash) {
  await executor.execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
}

async function touchLastLogin(executor, id) {
  await executor.execute('UPDATE users SET last_login_at = NOW() WHERE id = ?', [id]);
}

async function emailExists(executor, email, excludeId = null) {
  const rows = excludeId
    ? await exec(executor, 'SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1', [email, excludeId])
    : await exec(executor, 'SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  return rows.length > 0;
}

/** Customers are users with the system role "customer". */
async function listCustomers(executor, { search, status, offset, limit }) {
  const where = [`r.name = 'customer'`];
  const params = [];
  if (search) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term);
  }
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `SELECT u.id, u.name, u.email, u.phone, u.status, u.last_login_at, u.created_at,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = u.id) AS total_subscriptions,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active') AS active_subscriptions,
            (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.customer_id = u.id) AS total_paid,
            (SELECT COALESCE(SUM(s.balance_amount), 0) FROM subscriptions s
              WHERE s.user_id = u.id AND s.status IN ('pending','active','expired')) AS outstanding
     FROM users u JOIN roles r ON r.id = u.role_id
     ${whereSql}
     ORDER BY u.created_at DESC, u.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findCustomerById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE u.id = ? AND r.name = 'customer' LIMIT 1`, [id]);
}

async function countCustomers(executor) {
  const row = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'customer'`
  );
  return Number(row.total);
}

/** Active staff users (admin / staff / custom roles) that hold a permission. */
async function findStaffWithPermission(executor, permissionName) {
  return exec(
    executor,
    `SELECT DISTINCT u.id, u.name, u.email
     FROM users u
     JOIN role_permissions rp ON rp.role_id = u.role_id
     JOIN permissions p ON p.id = rp.permission_id
     JOIN roles r ON r.id = u.role_id
     WHERE p.name = ? AND u.status = 'active' AND r.name <> 'customer'`,
    [permissionName]
  );
}

/** Staff accounts listing (any non-customer user). */
async function listStaff(executor, { search, status, role_id, offset, limit }) {
  const where = [`r.name <> 'customer'`];
  const params = [];
  if (search) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term);
  }
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  if (role_id) {
    where.push('u.role_id = ?');
    params.push(role_id);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY u.created_at ASC, u.id ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function countActiveAdmins(executor, excludeId = null) {
  const params = [];
  let extra = '';
  if (excludeId) {
    extra = ' AND u.id <> ?';
    params.push(excludeId);
  }
  const row = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name = 'admin' AND u.status = 'active'${extra}`,
    params
  );
  return Number(row.total);
}

module.exports = {
  findByEmail,
  findById,
  findWithPasswordByEmail,
  findWithPasswordById,
  getPermissions,
  create,
  update,
  updatePassword,
  touchLastLogin,
  emailExists,
  listCustomers,
  findCustomerById,
  countCustomers,
  findStaffWithPermission,
  listStaff,
  countActiveAdmins,
};
