const router = require('express').Router();
const ctrl = require('../controllers/portalController');
const invoiceCtrl = require('../controllers/invoiceController');
const paymentCtrl = require('../controllers/paymentController');
const { authenticate } = require('../middleware/auth');
const { requireRole } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/subscriptionValidation');
const { publicPlansQuery } = require('../validations/planValidation');
const { validateCouponSchema } = require('../validations/couponValidation');
const { listPaymentsQuery, listInvoicesQuery } = require('../validations/paymentValidation');
const { idParam, emptyQuery } = require('../validations/common');
const { notificationsQuery } = require('../validations/miscValidation');

// Every portal endpoint requires a customer account; ownership is enforced in services.
router.use(authenticate, requireRole('customer'));

/**
 * @openapi
 * /portal/dashboard:
 *   get:
 *     tags: [Portal]
 *     summary: Customer dashboard - current membership, balances, recent payments, pending requests
 *     responses:
 *       200: { description: Dashboard payload }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/dashboard', validate({ query: emptyQuery }), ctrl.dashboard);

/**
 * @openapi
 * /portal/plans:
 *   get:
 *     tags: [Portal]
 *     summary: Browse active membership plans with benefits
 *     parameters: [{ $ref: '#/components/parameters/Search' }]
 *     responses:
 *       200: { description: Active plans, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Plan' } } } } } } }
 */
router.get('/plans', validate({ query: publicPlansQuery }), ctrl.plans);

/**
 * @openapi
 * /portal/plans/{id}:
 *   get:
 *     tags: [Portal]
 *     summary: Plan details and benefits
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Plan, content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Plan' } } } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/plans/:id', validate({ params: idParam, query: emptyQuery }), ctrl.planDetail);

/**
 * @openapi
 * /portal/coupons/validate:
 *   post:
 *     tags: [Portal]
 *     summary: Validate a coupon code against a plan and preview the discount
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [code, plan_id], properties: { code: { type: string }, plan_id: { type: integer } } } } } }
 *     responses:
 *       200: { description: Discount preview }
 *       422: { description: Coupon invalid / expired / limit reached, content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } } }
 */
router.post('/coupons/validate', validate({ body: validateCouponSchema }), ctrl.validateCoupon);

/**
 * @openapi
 * /portal/subscriptions:
 *   get:
 *     tags: [Portal]
 *     summary: All of the customer's memberships
 *     responses:
 *       200: { description: Subscriptions }
 *   post:
 *     tags: [Portal]
 *     summary: Submit a membership purchase request (creates a pending subscription and invoice)
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [plan_id], properties: { plan_id: { type: integer }, coupon_code: { type: string }, notes: { type: string } } } } } }
 *     responses:
 *       201: { description: Pending subscription }
 *       422: { description: Plan unavailable or invalid coupon }
 */
router.get('/subscriptions', validate({ query: emptyQuery }), ctrl.listSubscriptions);
router.post('/subscriptions', validate({ body: v.createSubscriptionSchema }), ctrl.createSubscription);

/**
 * @openapi
 * /portal/subscriptions/{id}:
 *   get:
 *     tags: [Portal]
 *     summary: Own subscription detail with invoices, payments, history and requests
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Subscription detail }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   /portal/subscriptions/{id}/renewal-request:
 *     post:
 *       tags: [Portal]
 *       summary: Request a renewal of an active or expired membership
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { content: { application/json: { schema: { type: object, properties: { reason: { type: string } } } } } }
 *       responses:
 *         201: { description: Pending renewal request }
 *         409: { description: Duplicate or ineligible }
 *   /portal/subscriptions/{id}/change-plan-request:
 *     post:
 *       tags: [Portal]
 *       summary: Request an upgrade or downgrade (type is derived from plan prices)
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { required: true, content: { application/json: { schema: { type: object, required: [requested_plan_id], properties: { requested_plan_id: { type: integer }, reason: { type: string } } } } } }
 *       responses:
 *         201: { description: Pending upgrade/downgrade request }
 *         409: { description: Duplicate or ineligible }
 *   /portal/subscriptions/{id}/cancellation-request:
 *     post:
 *       tags: [Portal]
 *       summary: Request cancellation of a pending or active membership
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { required: true, content: { application/json: { schema: { type: object, required: [reason], properties: { reason: { type: string } } } } } }
 *       responses:
 *         201: { description: Pending cancellation request }
 *         409: { description: Duplicate or ineligible }
 */
router.get('/subscriptions/:id', validate({ params: idParam, query: emptyQuery }), ctrl.getSubscription);
router.post('/subscriptions/:id/renewal-request', validate({ params: idParam, body: v.renewalRequestBody }), ctrl.renewalRequest);
router.post('/subscriptions/:id/change-plan-request', validate({ params: idParam, body: v.planChangeRequestBody }), ctrl.changePlanRequest);
router.post('/subscriptions/:id/cancellation-request', validate({ params: idParam, body: v.cancellationRequestBody }), ctrl.cancellationRequest);

/**
 * @openapi
 * /portal/requests:
 *   get:
 *     tags: [Portal]
 *     summary: Own renewal / upgrade / downgrade / cancellation requests
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - { name: status, in: query, schema: { type: string, enum: [pending, approved, rejected] } }
 *       - { name: request_type, in: query, schema: { type: string, enum: [renewal, upgrade, downgrade, cancellation] } }
 *     responses:
 *       200: { description: Paginated requests }
 */
router.get('/requests', validate({ query: v.listRequestsQuery }), ctrl.listRequests);

/**
 * @openapi
 * /portal/invoices:
 *   get:
 *     tags: [Portal]
 *     summary: Own invoices
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - { name: status, in: query, schema: { type: string, enum: [unpaid, partially_paid, paid, cancelled] } }
 *     responses:
 *       200: { description: Paginated invoices }
 *   /portal/invoices/{id}:
 *     get:
 *       tags: [Portal]
 *       summary: Own invoice detail
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       responses:
 *         200: { description: Invoice detail }
 *         404: { $ref: '#/components/responses/NotFound' }
 *   /portal/invoices/{id}/pdf:
 *     get:
 *       tags: [Portal]
 *       summary: Download own invoice as PDF
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       responses:
 *         200: { description: PDF file, content: { application/pdf: { schema: { type: string, format: binary } } } }
 */
router.get('/invoices', validate({ query: listInvoicesQuery }), ctrl.listInvoices);
router.get('/invoices/:id', validate({ params: idParam, query: emptyQuery }), ctrl.getInvoice);
router.get('/invoices/:id/pdf', validate({ params: idParam, query: emptyQuery }), invoiceCtrl.downloadPdf);

/**
 * @openapi
 * /portal/payments:
 *   get:
 *     tags: [Portal]
 *     summary: Own payment history
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - { name: method, in: query, schema: { type: string, enum: [cash, upi, bank_transfer, card] } }
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *     responses:
 *       200: { description: Paginated payments }
 *   /portal/payments/{id}:
 *     get:
 *       tags: [Portal]
 *       summary: Own payment detail
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       responses:
 *         200: { description: Payment }
 *   /portal/payments/{id}/receipt:
 *     get:
 *       tags: [Portal]
 *       summary: Download own payment receipt as PDF
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       responses:
 *         200: { description: PDF file, content: { application/pdf: { schema: { type: string, format: binary } } } }
 */
router.get('/payments', validate({ query: listPaymentsQuery }), ctrl.listPayments);
router.get('/payments/:id', validate({ params: idParam, query: emptyQuery }), ctrl.getPayment);
router.get('/payments/:id/receipt', validate({ params: idParam, query: emptyQuery }), paymentCtrl.downloadReceipt);

/**
 * @openapi
 * /portal/notifications:
 *   get:
 *     tags: [Portal]
 *     summary: Own notifications
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - { name: unread_only, in: query, schema: { type: string, enum: ['true', 'false'] } }
 *     responses:
 *       200: { description: Notifications }
 */
const notificationCtrl = require('../controllers/miscController');
router.get('/notifications', validate({ query: notificationsQuery }), notificationCtrl.listNotifications);
router.get('/notifications/unread-count', validate({ query: emptyQuery }), notificationCtrl.unreadCount);
router.patch('/notifications/:id/read', validate({ params: idParam, query: emptyQuery }), notificationCtrl.markNotificationRead);
router.post('/notifications/read-all', validate({ query: emptyQuery }), notificationCtrl.markAllNotificationsRead);

module.exports = router;
