const customerService = require('../services/customerService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');

exports.list = asyncHandler(async (req, res) => {
  const { rows, meta } = await customerService.listCustomers(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.get = asyncHandler(async (req, res) => sendSuccess(res, await customerService.getCustomerDetail(req.params.id)));

exports.create = asyncHandler(async (req, res) => {
  const customer = await customerService.createCustomer(req.body, getActor(req));
  return sendSuccess(res, customer, 'Customer created successfully.', 201);
});

exports.update = asyncHandler(async (req, res) => {
  const customer = await customerService.updateCustomer(req.params.id, req.body, getActor(req));
  return sendSuccess(res, customer, 'Customer updated successfully.');
});

exports.setStatus = asyncHandler(async (req, res) => {
  const customer = await customerService.setCustomerStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, customer, `Customer ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});
