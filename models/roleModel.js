const { exec, execOne } = require('../config/db');
const { buildUpdate } = require('../utils/sql');

async function listPermissions(executor) {
  return exec(executor, 'SELECT id, name, module, description FROM permissions ORDER BY module, name');
}

async function listRoles(executor) {
  const roles = await exec(
    executor,
    `SELECT r.id, r.name, r.description, r.is_system, r.created_at,
            (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count
     FROM roles r ORDER BY FIELD(r.name, 'admin', 'staff', 'customer'), r.id`
  );
  const perms = await exec(
    executor,
    `SELECT rp.role_id, rp.permission_id FROM role_permissions rp`
  );
  const map = new Map();
  for (const row of perms) {
    if (!map.has(row.role_id)) map.set(row.role_id, []);
    map.get(row.role_id).push(row.permission_id);
  }
  return roles.map((role) => ({ ...role, is_system: Boolean(role.is_system), permission_ids: map.get(role.id) || [] }));
}

async function findById(executor, id) {
  return execOne(executor, 'SELECT id, name, description, is_system FROM roles WHERE id = ? LIMIT 1', [id]);
}

async function findByName(executor, name) {
  return execOne(executor, 'SELECT id, name, description, is_system FROM roles WHERE name = ? LIMIT 1', [name]);
}

async function create(executor, { name, description }) {
  const [result] = await executor.execute(
    'INSERT INTO roles (name, description, is_system) VALUES (?, ?, 0)',
    [name, description || null]
  );
  return result.insertId;
}

async function update(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE roles SET ${clause} WHERE id = ?`, [...values, id]);
}

async function remove(executor, id) {
  await executor.execute('DELETE FROM roles WHERE id = ?', [id]);
}

async function setPermissions(executor, roleId, permissionIds) {
  await executor.execute('DELETE FROM role_permissions WHERE role_id = ?', [roleId]);
  const unique = [...new Set(permissionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  for (const pid of unique) {
    await executor.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, pid]);
  }
}

async function countUsers(executor, roleId) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM users WHERE role_id = ?', [roleId]);
  return Number(row.total);
}

module.exports = { listPermissions, listRoles, findById, findByName, create, update, remove, setPermissions, countUsers };
