const router = require('express').Router();
const { pool } = require('../config/db');
const {
  asyncHandler,
  sendSuccess,
  validate,
  authenticate,
  requireRole,
  getActor,
  todayStr,
  diffDays,
  round2,
  toNumber,
} = require('../config/core');
const {
  listSubscriptionsByUser,
  getSubscriptionDetail,
  createSubscriptionRequest,
} = require('./subscriptionRoutes');
const { listRequestRows, createRequest, listRequests } = require('./requestRoutes');
const { listInvoices, getInvoiceDetail, downloadInvoicePdf } = require('./invoiceRoutes');
const {
  listPayments,
  getPaymentDetail,
  downloadReceiptPdf,
  listPaymentsByCustomer,
} = require('./paymentRoutes');
const { listActivePlans, getPublicPlan } = require('./planRoutes');
const { validateForPlan } = require('./couponRoutes');
const {
  listNotifications,
  listMine,
  countMine,
  markMineRead,
  markAllMineRead,
} = require('./notificationRoutes');
const v = require('../validations/subscriptionValidation');
const { publicPlansQuery } = require('../validations/planValidation');
const { validateCouponSchema } = require('../validations/couponValidation');
const { listPaymentsQuery, listInvoicesQuery } = require('../validations/paymentValidation');
const { idParam, emptyQuery } = require('../validations/common');
const { notificationsQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Customer portal business logic                                      */
/* ------------------------------------------------------------------ */

async function listPortalSubscriptions(customerId, executor = pool) {
  return listSubscriptionsByUser(executor, customerId, { limit: 100 });
}

async function getPortalDashboard(customerId, executor = pool) {
  const today = todayStr();
  const [subscriptions, payments, pendingRequests, notifications] = await Promise.all([
    listSubscriptionsByUser(executor, customerId, { limit: 100 }),
    listPaymentsByCustomer(executor, customerId),
    listRequestRows(executor, { customer_id: customerId, status: 'pending', offset: 0, limit: 10 }),
    listNotifications(customerId, { limit: 5 }, executor),
  ]);

  const active = subscriptions.find((s) => s.status === 'active') || null;
  const pending = subscriptions.find((s) => s.status === 'pending') || null;
  const current = active || pending || subscriptions[0] || null;

  const countBy = (status) => subscriptions.filter((s) => s.status === status).length;
  const outstanding = round2(
    subscriptions
      .filter((s) => ['pending', 'active', 'expired'].includes(s.status))
      .reduce((sum, s) => sum + toNumber(s.balance_amount), 0)
  );
  const totalPaid = round2(payments.reduce((sum, p) => sum + toNumber(p.amount), 0));

  return {
    current_subscription: current,
    active_subscription: active,
    pending_subscription: pending,
    stats: {
      total_memberships: subscriptions.length,
      active: countBy('active'),
      pending: countBy('pending'),
      expired: countBy('expired'),
      cancelled: countBy('cancelled'),
      outstanding_balance: outstanding,
      total_paid: totalPaid,
      days_remaining: active && active.expiry_date ? Math.max(0, diffDays(today, active.expiry_date) || 0) : null,
      pending_requests: Number(pendingRequests.total),
    },
    recent_payments: payments.slice(0, 5),
    pending_requests: pendingRequests.rows,
    notifications: notifications.rows,
    subscriptions,
    today,
  };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const dashboard = asyncHandler(async (req, res) => sendSuccess(res, await getPortalDashboard(req.user.id)));

const plans = asyncHandler(async (req, res) => sendSuccess(res, await listActivePlans(req.query)));

const planDetail = asyncHandler(async (req, res) => sendSuccess(res, await getPublicPlan(req.params.id)));

const validateCoupon = asyncHandler(async (req, res) => {
  const data = await validateForPlan(req.body.code, req.body.plan_id, pool);
  return sendSuccess(res, data, 'Coupon applied successfully.');
});

const createSubscription = asyncHandler(async (req, res) => {
  const data = await createSubscriptionRequest(req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request submitted successfully.', 201);
});

const listPortalSubscriptionsHandler = asyncHandler(async (req, res) =>
  sendSuccess(res, await listPortalSubscriptions(req.user.id))
);

const getSubscription = asyncHandler(async (req, res) => {
  const data = await getSubscriptionDetail(req.params.id, pool, { customerId: req.user.id });
  return sendSuccess(res, data);
});

const renewalRequest = asyncHandler(async (req, res) => {
  const data = await createRequest(
    req.user.id,
    req.params.id,
    { type: 'renewal', reason: req.body.reason },
    getActor(req)
  );
  return sendSuccess(res, data, 'Renewal request submitted successfully.', 201);
});

const changePlanRequest = asyncHandler(async (req, res) => {
  const data = await createRequest(
    req.user.id,
    req.params.id,
    { type: 'change', requested_plan_id: req.body.requested_plan_id, reason: req.body.reason },
    getActor(req)
  );
  return sendSuccess(res, data, 'Plan change request submitted successfully.', 201);
});

const cancellationRequest = asyncHandler(async (req, res) => {
  const data = await createRequest(
    req.user.id,
    req.params.id,
    { type: 'cancellation', reason: req.body.reason },
    getActor(req)
  );
  return sendSuccess(res, data, 'Cancellation request submitted successfully.', 201);
});

const listRequestsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listRequests({ ...req.query, customer_id: req.user.id }, pool);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const listInvoicesHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listInvoices(req.query, pool, { customerId: req.user.id });
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getInvoice = asyncHandler(async (req, res) => {
  const data = await getInvoiceDetail(req.params.id, pool, { customerId: req.user.id });
  return sendSuccess(res, data);
});

const listPaymentsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listPayments(req.query, pool, { customerId: req.user.id });
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getPayment = asyncHandler(async (req, res) => {
  const data = await getPaymentDetail(req.params.id, pool, { customerId: req.user.id });
  return sendSuccess(res, data);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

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
router.get('/dashboard', validate({ query: emptyQuery }), dashboard);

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
router.get('/plans', validate({ query: publicPlansQuery }), plans);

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
router.get('/plans/:id', validate({ params: idParam, query: emptyQuery }), planDetail);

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
router.post('/coupons/validate', validate({ body: validateCouponSchema }), validateCoupon);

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
router.get('/subscriptions', validate({ query: emptyQuery }), listPortalSubscriptionsHandler);
router.post('/subscriptions', validate({ body: v.createSubscriptionSchema }), createSubscription);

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
router.get('/subscriptions/:id', validate({ params: idParam, query: emptyQuery }), getSubscription);
router.post('/subscriptions/:id/renewal-request', validate({ params: idParam, body: v.renewalRequestBody }), renewalRequest);
router.post('/subscriptions/:id/change-plan-request', validate({ params: idParam, body: v.planChangeRequestBody }), changePlanRequest);
router.post('/subscriptions/:id/cancellation-request', validate({ params: idParam, body: v.cancellationRequestBody }), cancellationRequest);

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
router.get('/requests', validate({ query: v.listRequestsQuery }), listRequestsHandler);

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
router.get('/invoices', validate({ query: listInvoicesQuery }), listInvoicesHandler);
router.get('/invoices/:id', validate({ params: idParam, query: emptyQuery }), getInvoice);
router.get('/invoices/:id/pdf', validate({ params: idParam, query: emptyQuery }), downloadInvoicePdf);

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
router.get('/payments', validate({ query: listPaymentsQuery }), listPaymentsHandler);
router.get('/payments/:id', validate({ params: idParam, query: emptyQuery }), getPayment);
router.get('/payments/:id/receipt', validate({ params: idParam, query: emptyQuery }), downloadReceiptPdf);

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
router.get('/notifications', validate({ query: notificationsQuery }), listMine);
router.get('/notifications/unread-count', validate({ query: emptyQuery }), countMine);
router.patch('/notifications/:id/read', validate({ params: idParam, query: emptyQuery }), markMineRead);
router.post('/notifications/read-all', validate({ query: emptyQuery }), markAllMineRead);

module.exports = {
  router,
  listPortalSubscriptions,
  getPortalDashboard,
  dashboard,
  plans,
  planDetail,
  validateCoupon,
  createSubscription,
  listPortalSubscriptionsHandler,
  getSubscription,
  renewalRequest,
  changePlanRequest,
  cancellationRequest,
  listRequestsHandler,
  listInvoicesHandler,
  getInvoice,
  listPaymentsHandler,
  getPayment,
};
