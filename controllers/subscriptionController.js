const subscriptionService = require('../services/subscriptionService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');

exports.list = asyncHandler(async (req, res) => {
  const { rows, meta } = await subscriptionService.listSubscriptions(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.get = asyncHandler(async (req, res) => sendSuccess(res, await subscriptionService.getSubscriptionDetail(req.params.id)));

exports.create = asyncHandler(async (req, res) => {
  const data = await subscriptionService.createSubscriptionRequest(req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request created successfully.', 201);
});

exports.approve = asyncHandler(async (req, res) => {
  const data = await subscriptionService.approveSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request approved.');
});

exports.reject = asyncHandler(async (req, res) => {
  const data = await subscriptionService.rejectSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request declined.');
});

exports.activate = asyncHandler(async (req, res) => {
  const data = await subscriptionService.activateSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership activated successfully.');
});

exports.renew = asyncHandler(async (req, res) => {
  const data = await subscriptionService.renewSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership renewed successfully.');
});

exports.changePlan = asyncHandler(async (req, res) => {
  const data = await subscriptionService.changeSubscriptionPlan(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership plan changed successfully.');
});

exports.cancel = asyncHandler(async (req, res) => {
  const data = await subscriptionService.cancelSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership cancelled.');
});

exports.listRequests = asyncHandler(async (req, res) => {
  const { rows, meta } = await subscriptionService.listRequests(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.approveRequest = asyncHandler(async (req, res) => {
  const data = await subscriptionService.reviewRequest(req.params.id, { action: 'approve', admin_remarks: req.body.admin_remarks }, getActor(req));
  return sendSuccess(res, data, 'Request approved successfully.');
});

exports.rejectRequest = asyncHandler(async (req, res) => {
  const data = await subscriptionService.reviewRequest(req.params.id, { action: 'reject', admin_remarks: req.body.admin_remarks }, getActor(req));
  return sendSuccess(res, data, 'Request declined.');
});

exports.renewalTracking = asyncHandler(async (req, res) => {
  const data = await subscriptionService.listRenewalTracking(req.query);
  return sendSuccess(res, data.rows, undefined, 200, { ...data.meta, window_days: data.window_days, scope: data.scope });
});

exports.renewalSummary = asyncHandler(async (req, res) => {
  const data = await subscriptionService.getRenewalSummary();
  return sendSuccess(res, data);
});

exports.expireOverdue = asyncHandler(async (req, res) => {
  const data = await subscriptionService.expireOverdueSubscriptions(getActor(req));
  return sendSuccess(res, data, `${data.expired} overdue membership(s) marked as expired.`);
});
