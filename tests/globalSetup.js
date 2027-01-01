/*
 * Rebuilds the application database schema and seeds baseline data before the suite runs.
 *
 * NOTE: tests run against the same single database as the app (DB_NAME). Running the
 * suite resets all business data in that database, so only run `npm test` when it is
 * safe to wipe the database (e.g. before go-live, or on a copy with DB_NAME overridden).
 */
const { runSchema } = require('../scripts/migrate');
const { seed } = require('../scripts/seed');
const { closePool } = require('../config/db');
const env = require('../config/env');

module.exports = async () => {
  if (!env.db.name) {
    throw new Error('DB_NAME must be configured before running tests.');
  }
  await runSchema();
  await seed();
  await closePool();
};
