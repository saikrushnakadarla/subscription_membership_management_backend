const router = require('express').Router();
const { pool } = require('../config/db');

/**
 * @openapi
 * /health:
 *   get:
 *     tags: [System]
 *     summary: Liveness and database connectivity check
 *     security: []
 *     responses:
 *       200: { description: Service healthy, content: { application/json: { schema: { type: object, properties: { success: { type: boolean }, data: { type: object, properties: { status: { type: string }, database: { type: string }, time: { type: string } } } } } } } }
 *       503: { description: Database unavailable }
 */
router.get('/health', async (req, res) => {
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
});

router.use('/auth', require('./authRoutes').router);
router.use('/notifications', require('./notificationRoutes').router);
router.use('/portal', require('./portalRoutes').router);
router.use('/dashboard', require('./dashboardRoutes').router);
router.use('/plans', require('./planRoutes').router);
router.use('/customers', require('./customerRoutes').router);
router.use('/subscriptions', require('./subscriptionRoutes').router);
router.use('/subscription-requests', require('./requestRoutes').router);
router.use('/renewals', require('./renewalRoutes').router);
router.use('/payments', require('./paymentRoutes').router);
router.use('/invoices', require('./invoiceRoutes').router);
router.use('/coupons', require('./couponRoutes').router);
router.use('/reports', require('./reportRoutes').router);
router.use('/users', require('./userRoutes').router);
router.use('/roles', require('./roleRoutes').router);
router.use('/settings', require('./settingsRoutes').router);
router.use('/audit-logs', require('./auditRoutes').router);

module.exports = router;
