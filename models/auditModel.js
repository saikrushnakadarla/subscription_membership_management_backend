const { exec, execOne } = require('../config/db');
const { likeTerm } = require('../utils/sql');

async function log(executor, entry) {
  await executor.execute(
    `INSERT INTO audit_logs (user_id, actor_name, actor_role, action, entity_type, entity_id, description, new_values, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.userId || null,
      entry.actorName || 'System',
      entry.actorRole || 'system',
      entry.action,
      entry.entityType || null,
      entry.entityId || null,
      entry.description || null,
      entry.newValues ? JSON.stringify(entry.newValues) : null,
      entry.ipAddress || null,
    ]
  );
}

async function list(executor, { search, action, from, to, offset, limit }) {
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(a.description LIKE ? OR a.actor_name LIKE ? OR a.entity_type LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term);
  }
  if (action) {
    where.push('a.action LIKE ?');
    params.push(`${action}%`);
  }
  if (from) {
    where.push('a.created_at >= ?');
    params.push(`${from} 00:00:00`);
  }
  if (to) {
    where.push('a.created_at <= ?');
    params.push(`${to} 23:59:59`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(executor, `SELECT COUNT(*) AS total FROM audit_logs a ${whereSql}`, params);
  const rows = await exec(
    executor,
    `SELECT a.id, a.user_id, a.actor_name, a.actor_role, a.action, a.entity_type, a.entity_id,
            a.description, a.new_values, a.ip_address, a.created_at
     FROM audit_logs a ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function listActions(executor) {
  const rows = await exec(executor, 'SELECT DISTINCT action FROM audit_logs ORDER BY action ASC');
  return rows.map((r) => r.action);
}

module.exports = { log, list, listActions };
