const router = require('express').Router();
const ctrl = require('../controllers/subscriptionController');
const { authenticate } = require('../middleware/auth');
const { requirePermission, requireAnyPermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/subscriptionValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /subscriptions:
 *   get:
 *     tags: [Subscriptions]
 *     summary: List subscriptions with filters (subscriptions.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [pending, active, expired, cancelled] } }
 *       - { name: payment_status, in: query, schema: { type: string, enum: [unpaid, partially_paid, paid] } }
 *       - { name: plan_id, in: query, schema: { type: integer } }
 *       - { name: user_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated subscriptions, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Subscription' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Subscriptions]
 *     summary: Create a pending membership request for a customer (subscriptions.manage)
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [user_id, plan_id], properties: { user_id: { type: integer }, plan_id: { type: integer }, coupon_code: { type: string }, notes: { type: string } } } } }
 *     responses:
 *       201: { description: Pending subscription with invoice, content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Subscription' } } } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('subscriptions.view'), validate({ query: v.listSubscriptionsQuery }), ctrl.list);
router.post('/', requirePermission('subscriptions.manage'), validate({ body: v.createSubscriptionSchema }), ctrl.create);

/**
 * @openapi
 * /subscriptions/{id}:
 *   get:
 *     tags: [Subscriptions]
 *     summary: Subscription detail with invoices, payments, history and requests (subscriptions.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Subscription detail }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id', requirePermission('subscriptions.view'), validate({ params: idParam }), ctrl.get);

/**
 * @openapi
 * /subscriptions/{id}/approve:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Approve a pending membership request (subscriptions.manage). Activation follows the configured activation mode.
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { note: { type: string } } } } } }
 *     responses:
 *       200: { description: Approved subscription detail }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/approve', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.noteSchema }), ctrl.approve);

/**
 * @openapi
 * /subscriptions/{id}/reject:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Decline a pending unpaid membership request (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [reason], properties: { reason: { type: string } } } } } }
 *     responses:
 *       200: { description: Request declined and voided }
 *       409: { description: Payments already recorded or not pending }
 */
router.post('/:id/reject', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.rejectSchema }), ctrl.reject);

/**
 * @openapi
 * /subscriptions/{id}/activate:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Manually activate an approved pending membership (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { note: { type: string } } } } } }
 *     responses:
 *       200: { description: Activated subscription }
 *       409: { description: Not approved / already active }
 */
router.post('/:id/activate', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.noteSchema }), ctrl.activate);

/**
 * @openapi
 * /subscriptions/{id}/renew:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Manually renew an active or expired membership (subscriptions.manage or renewals.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { note: { type: string } } } } } }
 *     responses:
 *       200: { description: Renewed subscription with renewal invoice }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/renew', requireAnyPermission('subscriptions.manage', 'renewals.manage'), validate({ params: idParam, body: v.noteSchema }), ctrl.renew);

/**
 * @openapi
 * /subscriptions/{id}/change-plan:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Immediately upgrade or downgrade an active membership (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [plan_id], properties: { plan_id: { type: integer }, note: { type: string } } } } } }
 *     responses:
 *       200: { description: Subscription with the new plan }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/change-plan', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.changePlanSchema }), ctrl.changePlan);

/**
 * @openapi
 * /subscriptions/{id}/cancel:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Cancel a membership and void open invoices (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [reason], properties: { reason: { type: string } } } } } }
 *     responses:
 *       200: { description: Cancelled subscription }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/cancel', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.cancelSchema }), ctrl.cancel);

module.exports = router;
