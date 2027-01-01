const { pool } = require('../config/db');

/**
 * GET /api/health
 * Liveness + database connectivity check.
 */
exports.check = async (req, res) => {
  const time = new Date().toISOString();
  try {
    await pool.query('SELECT 1 AS ok');
    return res.status(200).json({
      success: true,
      data: { status: 'ok', database: 'connected', time },
    });
  } catch (err) {
    return res.status(503).json({
      success: false,
      data: { status: 'degraded', database: 'disconnected', time },
      message: 'The database is unavailable.',
      code: 'DATABASE_UNAVAILABLE',
    });
  }
};
