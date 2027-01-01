const subscriptionService = require('../services/subscriptionService');
const planService = require('../services/planService');
const couponService = require('../services/couponService');
const invoiceService = require('../services/invoiceService');
const paymentService = require('../services/paymentService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');

exports.dashboard = asyncHandler(async (req, res) => sendSuccess(res, await subscriptionService.getPortalDashboard(req.user.id)));

exports.plans = asyncHandler(async (req, res) => sendSuccess(res, await planService.listActivePlans(req.query)));

exports.planDetail = asyncHandler(async (req, res) => sendSuccess(res, await planService.getPublicPlan(req.params.id)));

exports.validateCoupon = asyncHandler(async (req, res) => {
  const data = await couponService.validateForPlan(req.body.code, req.body.plan_id);
  return sendSuccess(res, data, 'Coupon applied successfully.');
});

exports.createSubscription = asyncHandler(async (req, res) => {
  const data = await subscriptionService.createSubscriptionRequest(req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request submitted successfully.', 201);
});

exports.listSubscriptions = asyncHandler(async (req, res) => {
  return sendSuccess(res, await subscriptionService.listPortalSubscriptions(req.user.id));
});

exports.getSubscription = asyncHandler(async (req, res) => {
  const data = await subscriptionService.getSubscriptionDetail(req.params.id, undefined, { customerId: req.user.id });
  return sendSuccess(res, data);
});

exports.renewalRequest = asyncHandler(async (req, res) => {
  const data = await subscriptionService.createRequest(req.user.id, req.params.id, { type: 'renewal', reason: req.body.reason }, getActor(req));
  return sendSuccess(res, data, 'Renewal request submitted successfully.', 201);
});

exports.changePlanRequest = asyncHandler(async (req, res) => {
  const data = await subscriptionService.createRequest(
    req.user.id,
    req.params.id,
    { type: 'change', requested_plan_id: req.body.requested_plan_id, reason: req.body.reason },
    getActor(req)
  );
  return sendSuccess(res, data, 'Plan change request submitted successfully.', 201);
});

exports.cancellationRequest = asyncHandler(async (req, res) => {
  const data = await subscriptionService.createRequest(req.user.id, req.params.id, { type: 'cancellation', reason: req.body.reason }, getActor(req));
  return sendSuccess(res, data, 'Cancellation request submitted successfully.', 201);
});

exports.listRequests = asyncHandler(async (req, res) => {
  const { rows, meta } = await subscriptionService.listRequests({ ...req.query, customer_id: req.user.id });
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.listInvoices = asyncHandler(async (req, res) => {
  const { rows, meta } = await invoiceService.listInvoices(req.query, undefined, { customerId: req.user.id });
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.getInvoice = asyncHandler(async (req, res) => {
  const data = await invoiceService.getInvoiceDetail(req.params.id, undefined, { customerId: req.user.id });
  return sendSuccess(res, data);
});

exports.listPayments = asyncHandler(async (req, res) => {
  const { rows, meta } = await paymentService.listPayments(req.query, undefined, { customerId: req.user.id });
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.getPayment = asyncHandler(async (req, res) => {
  const data = await paymentService.getPaymentDetail(req.params.id, undefined, { customerId: req.user.id });
  return sendSuccess(res, data);
});
