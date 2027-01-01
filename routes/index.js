const router = require('express').Router();

const health = require('../controllers/healthController');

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
router.get('/health', health.check);

router.use('/auth', require('./authRoutes'));
router.use('/notifications', require('./notificationRoutes'));
router.use('/portal', require('./portalRoutes'));
router.use('/dashboard', require('./dashboardRoutes'));
router.use('/plans', require('./planRoutes'));
router.use('/customers', require('./customerRoutes'));
router.use('/subscriptions', require('./subscriptionRoutes'));
router.use('/subscription-requests', require('./requestRoutes'));
router.use('/renewals', require('./renewalRoutes'));
router.use('/payments', require('./paymentRoutes'));
router.use('/invoices', require('./invoiceRoutes'));
router.use('/coupons', require('./couponRoutes'));
router.use('/reports', require('./reportRoutes'));
router.use('/users', require('./userRoutes'));
router.use('/roles', require('./roleRoutes'));
router.use('/settings', require('./settingsRoutes'));
router.use('/audit-logs', require('./auditRoutes'));

module.exports = router;
