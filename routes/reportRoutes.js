const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const { reportQuery } = require('../validations/miscValidation');

router.use(authenticate);

/**
 * @openapi
 * /reports:
 *   get:
 *     tags: [Reports]
 *     summary: Reports and analytics for a date range (reports.view)
 *     description: Defaults to the last six months when `from`/`to` are omitted. Maximum range is two years.
 *     parameters:
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *     responses:
 *       200:
 *         description: Consolidated report
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     range: { type: object, properties: { from: { type: string }, to: { type: string } } }
 *                     summary: { type: object }
 *                     revenue_by_method: { type: array, items: { type: object } }
 *                     revenue_trend: { type: array, items: { type: object } }
 *                     subscription_status: { type: object }
 *                     plan_performance: { type: array, items: { type: object } }
 *                     top_customers: { type: array, items: { type: object } }
 *                     coupon_performance: { type: array, items: { type: object } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('reports.view'), validate({ query: reportQuery }), ctrl.report);

module.exports = router;
