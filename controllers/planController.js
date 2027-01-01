const planService = require('../services/planService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');

exports.list = asyncHandler(async (req, res) => {
  const { rows, meta } = await planService.listPlans(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.get = asyncHandler(async (req, res) => sendSuccess(res, await planService.getPlan(req.params.id)));

exports.create = asyncHandler(async (req, res) => {
  const plan = await planService.createPlan(req.body, getActor(req));
  return sendSuccess(res, plan, 'Membership plan created successfully.', 201);
});

exports.update = asyncHandler(async (req, res) => {
  const plan = await planService.updatePlan(req.params.id, req.body, getActor(req));
  return sendSuccess(res, plan, 'Membership plan updated successfully.');
});

exports.setStatus = asyncHandler(async (req, res) => {
  const plan = await planService.setPlanStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, plan, `Membership plan ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

exports.remove = asyncHandler(async (req, res) => {
  await planService.deletePlan(req.params.id, getActor(req));
  return sendSuccess(res, null, 'Membership plan deleted successfully.');
});
