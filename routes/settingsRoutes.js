const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const { settingsUpdateSchema, auditLogsQuery, emptyQuery } = require('../validations/miscValidation');

router.use(authenticate);

/**
 * @openapi
 * /settings:
 *   get:
 *     tags: [Settings]
 *     summary: Get business rules and company profile (settings.view)
 *     responses:
 *       200:
 *         description: Settings map and parsed rules
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     settings: { type: object, additionalProperties: { type: string } }
 *                     rules: { type: object }
 *   put:
 *     tags: [Settings]
 *     summary: Update business rules and company profile (settings.manage)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               company_name: { type: string }
 *               company_email: { type: string }
 *               company_phone: { type: string }
 *               company_address: { type: string }
 *               activation_mode: { type: string, enum: [on_approval, on_full_payment, manual], description: Business rule controlling when approved memberships activate }
 *               invoice_due_days: { type: integer, minimum: 0, maximum: 90 }
 *               renewal_reminder_days: { type: integer, minimum: 1, maximum: 90 }
 *               invoice_prefix: { type: string }
 *               receipt_prefix: { type: string }
 *               payment_prefix: { type: string }
 *               subscription_prefix: { type: string }
 *     responses:
 *       200: { description: Settings saved }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('settings.view'), validate({ query: emptyQuery }), ctrl.getSettings);
router.put('/', requirePermission('settings.manage'), validate({ body: settingsUpdateSchema }), ctrl.updateSettings);

/**
 * @openapi
 * /audit-logs:
 *   get:
 *     tags: [Audit]
 *     summary: List administrative audit log entries (audit.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: action, in: query, schema: { type: string }, description: Action prefix, e.g. "payment." }
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *     responses:
 *       200: { description: Paginated audit entries }
 */
router.get('/audit-logs', requirePermission('audit.view'), validate({ query: auditLogsQuery }), ctrl.auditLogs);

module.exports = router;
