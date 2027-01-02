const mysql = require('mysql2/promise');
const env = require('./env');

const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.name,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  decimalNumbers: true,
  dateStrings: true,
  charset: 'utf8mb4_unicode_ci',
  multipleStatements: false,
});

async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

async function queryOne(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

/**
 * Run a function inside a database transaction. The callback receives a
 * connection that must be used for every statement inside the transaction.
 */
async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {
      /* rollback failure is non-recoverable for this connection */
    }
    throw err;
  } finally {
    conn.release();
  }
}

/** Convenience helpers that work with either a pool or a transaction connection. */
async function exec(executor, sql, params = []) {
  const [rows] = await executor.execute(sql, params);
  return rows;
}

async function execOne(executor, sql, params = []) {
  const rows = await exec(executor, sql, params);
  return rows[0] || null;
}

async function closePool() {
  await pool.end();
}

module.exports = { pool, query, queryOne, withTransaction, exec, execOne, closePool };
