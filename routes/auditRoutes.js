const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const { auditLogsQuery } = require('../validations/miscValidation');

router.use(authenticate);

/**
 * @openapi
 * /audit-logs:
 *   get:
 *     tags: [Audit]
 *     summary: List administrative audit log entries, newest first (audit.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: action, in: query, schema: { type: string }, description: Exact action key, e.g. payment.recorded }
 *       - { name: from, in: query, schema: { type: string, format: date } }
 *       - { name: to, in: query, schema: { type: string, format: date } }
 *     responses:
 *       200:
 *         description: Paginated audit log entries
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: integer }
 *                       user_id: { type: integer, nullable: true }
 *                       actor_name: { type: string, nullable: true }
 *                       actor_role: { type: string, nullable: true }
 *                       action: { type: string, example: payment.recorded }
 *                       entity_type: { type: string, nullable: true }
 *                       entity_id: { type: integer, nullable: true }
 *                       description: { type: string, nullable: true }
 *                       new_values: { type: object, nullable: true }
 *                       ip_address: { type: string, nullable: true }
 *                       created_at: { type: string }
 *                 meta: { type: object }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/', requirePermission('audit.view'), validate({ query: auditLogsQuery }), ctrl.auditLogs);

module.exports = router;
