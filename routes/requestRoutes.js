const router = require('express').Router();
const ctrl = require('../controllers/subscriptionController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/subscriptionValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /subscription-requests:
 *   get:
 *     tags: [Requests]
 *     summary: List renewal, upgrade, downgrade and cancellation requests (subscriptions.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [pending, approved, rejected] } }
 *       - { name: request_type, in: query, schema: { type: string, enum: [renewal, upgrade, downgrade, cancellation] } }
 *       - { name: subscription_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated requests, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Request' } }, meta: { type: object } } } } } }
 */
router.get('/', requirePermission('subscriptions.view'), validate({ query: v.listRequestsQuery }), ctrl.listRequests);

/**
 * @openapi
 * /subscription-requests/{id}/approve:
 *   post:
 *     tags: [Requests]
 *     summary: Approve a pending request and apply it to the subscription (subscriptions.manage)
 *     description: Renewal extends validity and raises a renewal invoice; plan change applies immediately (upgrade invoices the price difference); cancellation cancels the membership and voids unpaid invoices.
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { admin_remarks: { type: string } } } } } }
 *     responses:
 *       200: { description: Reviewed request }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   /subscription-requests/{id}/reject:
 *     post:
 *       tags: [Requests]
 *       summary: Decline a pending request (subscriptions.manage)
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { content: { application/json: { schema: { type: object, properties: { admin_remarks: { type: string } } } } } }
 *       responses:
 *         200: { description: Reviewed request }
 */
router.post('/:id/approve', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.reviewRequestSchema }), ctrl.approveRequest);
router.post('/:id/reject', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.reviewRequestSchema }), ctrl.rejectRequest);

module.exports = router;
