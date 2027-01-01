const { closePool } = require('../config/db');

afterAll(async () => {
  await closePool();
});
