const { exec, execOne } = require('../config/db');

async function create(executor, { user_id, title, message, type = 'info', link = null }) {
  const [result] = await executor.execute(
    'INSERT INTO notifications (user_id, title, message, type, link) VALUES (?, ?, ?, ?, ?)',
    [user_id, title, message, type, link]
  );
  return result.insertId;
}

async function list(executor, userId, { unread_only, offset, limit }) {
  const where = ['user_id = ?'];
  const params = [userId];
  if (unread_only) where.push('is_read = 0');
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(executor, `SELECT COUNT(*) AS total FROM notifications ${whereSql}`, params);
  const rows = await exec(
    executor,
    `SELECT id, title, message, type, link, is_read, read_at, created_at FROM notifications ${whereSql}
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows: rows.map((row) => ({ ...row, is_read: Boolean(row.is_read) })), total: Number(totalRow.total) };
}

async function unreadCount(executor, userId) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND is_read = 0', [
    userId,
  ]);
  return Number(row.total);
}

async function markRead(executor, userId, id) {
  const [result] = await executor.execute(
    'UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, NOW()) WHERE id = ? AND user_id = ?',
    [id, userId]
  );
  return result.affectedRows > 0;
}

async function markAllRead(executor, userId) {
  const [result] = await executor.execute(
    'UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, NOW()) WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  return result.affectedRows;
}

module.exports = { create, list, unreadCount, markRead, markAllRead };
