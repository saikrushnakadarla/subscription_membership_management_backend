const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const { emptyQuery } = require('../validations/miscValidation');

router.use(authenticate);

/**
 * @openapi
 * /dashboard:
 *   get:
 *     tags: [Dashboard]
 *     summary: Admin dashboard statistics, charts and recent activity (dashboard.view)
 *     responses:
 *       200:
 *         description: Dashboard payload
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     stats:
 *                       type: object
 *                       properties:
 *                         total_members: { type: integer }
 *                         active_subscriptions: { type: integer }
 *                         expired_subscriptions: { type: integer }
 *                         upcoming_renewals: { type: integer }
 *                         total_revenue: { type: number }
 *                         month_revenue: { type: number }
 *                         outstanding_balance: { type: number }
 *                         pending_requests: { type: integer }
 *                     revenue_trend: { type: array, items: { type: object, properties: { month: { type: string }, label: { type: string }, revenue: { type: number }, payments: { type: integer } } } }
 *                     subscription_status: { type: object }
 *                     plan_distribution: { type: array, items: { type: object } }
 *                     recent_subscriptions: { type: array, items: { $ref: '#/components/schemas/Subscription' } }
 *                     recent_payments: { type: array, items: { $ref: '#/components/schemas/Payment' } }
 *                     upcoming_renewals: { type: array, items: { $ref: '#/components/schemas/Subscription' } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/', requirePermission('dashboard.view'), validate({ query: emptyQuery }), ctrl.dashboard);

module.exports = router;
