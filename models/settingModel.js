const { exec } = require('../config/db');

async function getAll(executor) {
  const rows = await exec(executor, 'SELECT `key`, `value`, updated_at FROM settings ORDER BY `key`');
  return rows.reduce((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
}

async function get(executor, key, fallback = null) {
  const rows = await exec(executor, 'SELECT `value` FROM settings WHERE `key` = ? LIMIT 1', [key]);
  return rows.length ? rows[0].value : fallback;
}

async function setMany(executor, entries, userId = null) {
  for (const [key, value] of Object.entries(entries)) {
    await executor.execute(
      'INSERT INTO settings (`key`, `value`, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), updated_by = VALUES(updated_by)',
      [key, value === null || value === undefined ? null : String(value), userId]
    );
  }
}

module.exports = { getAll, get, setMany };
