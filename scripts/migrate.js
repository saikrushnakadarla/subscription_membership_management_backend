/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const env = require('../config/env');

const MIGRATIONS_DIR = path.join(__dirname, '../database/migrations');

/** Create the configured database (if missing) and apply every migration in order. */
async function runSchema() {
  const dbName = env.db.name.replace(/`/g, '');
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  if (files.length === 0) {
    throw new Error(`No .sql migration files found in ${MIGRATIONS_DIR}`);
  }

  const conn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
  });
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${dbName}\``);
    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      // eslint-disable-next-line no-await-in-loop
      await conn.query(sql);
    }
    return { database: dbName, files };
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  runSchema()
    .then(({ database, files }) => {
      console.log(`[migrate] schema applied to database "${database}" (${env.db.host}:${env.db.port})`);
      console.log(`[migrate] migrations applied: ${files.join(', ')}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[migrate] failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runSchema, MIGRATIONS_DIR };
