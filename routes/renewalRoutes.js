const router = require('express').Router();
const ctrl = require('../controllers/subscriptionController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/subscriptionValidation');
const { emptyQuery } = require('../validations/miscValidation');

router.use(authenticate);

/**
 * @openapi
 * /renewals:
 *   get:
 *     tags: [Renewals]
 *     summary: Renewal tracking - upcoming renewals or expired memberships (renewals.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: scope, in: query, schema: { type: string, enum: [upcoming, expired], default: upcoming } }
 *       - { name: days, in: query, schema: { type: integer, minimum: 1, maximum: 90 }, description: Window for upcoming renewals (defaults to the configured reminder window) }
 *     responses:
 *       200:
 *         description: Tracking rows with days_left / days_overdue
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/Subscription' } }
 *                 meta: { type: object, properties: { total: { type: integer }, page: { type: integer }, limit: { type: integer }, totalPages: { type: integer }, window_days: { type: integer }, scope: { type: string } } }
 */
router.get('/', requirePermission('renewals.view'), validate({ query: v.renewalTrackingQuery }), ctrl.renewalTracking);

/**
 * @openapi
 * /renewals/summary:
 *   get:
 *     tags: [Renewals]
 *     summary: Counts of upcoming renewals, expired memberships and pending renewal requests (renewals.view)
 *     responses:
 *       200: { description: Summary counts }
 */
router.get('/summary', requirePermission('renewals.view'), validate({ query: emptyQuery }), ctrl.renewalSummary);

/**
 * @openapi
 * /renewals/run-expiry:
 *   post:
 *     tags: [Renewals]
 *     summary: Run the expiry sweep immediately, marking lapsed active memberships as expired (subscriptions.manage)
 *     responses:
 *       200: { description: Number of memberships expired }
 */
router.post('/run-expiry', requirePermission('subscriptions.manage'), ctrl.expireOverdue);

module.exports = router;
