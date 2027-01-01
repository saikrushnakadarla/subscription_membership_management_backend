/* eslint-disable no-console */
/**
 * CLI runner for the baseline seeder.
 * The seed logic and data live in ../database/seeders/seed.js.
 */
const { seed, PERMISSIONS, STAFF_PERMISSIONS, DEFAULT_SETTINGS } = require('../database/seeders/seed');

if (require.main === module) {
  seed()
    .then((info) => {
      console.log(`[seed] database "${info.database}" ready`);
      console.log(`[seed] roles: ${info.roles}, permissions: ${info.permissions}`);
      console.log(`[seed] bootstrap admin: ${info.adminEmail} (password from SEED_ADMIN_PASSWORD)`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[seed] failed:', err.message);
      process.exit(1);
    });
}

module.exports = { seed, PERMISSIONS, STAFF_PERMISSIONS, DEFAULT_SETTINGS };
