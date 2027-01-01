const couponService = require('../services/couponService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');
const { pool } = require('../config/db');

exports.list = asyncHandler(async (req, res) => {
  const { rows, meta } = await couponService.listCoupons(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.get = asyncHandler(async (req, res) => sendSuccess(res, await couponService.getCoupon(req.params.id)));

exports.create = asyncHandler(async (req, res) => {
  const coupon = await couponService.createCoupon(req.body, getActor(req));
  return sendSuccess(res, coupon, 'Coupon created successfully.', 201);
});

exports.update = asyncHandler(async (req, res) => {
  const coupon = await couponService.updateCoupon(req.params.id, req.body, getActor(req));
  return sendSuccess(res, coupon, 'Coupon updated successfully.');
});

exports.setStatus = asyncHandler(async (req, res) => {
  const coupon = await couponService.setCouponStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, coupon, `Coupon ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

exports.remove = asyncHandler(async (req, res) => {
  await couponService.deleteCoupon(req.params.id, getActor(req));
  return sendSuccess(res, null, 'Coupon deleted successfully.');
});

exports.validate = asyncHandler(async (req, res) => {
  const data = await couponService.validateForPlan(req.body.code, req.body.plan_id, pool);
  return sendSuccess(res, data, 'Coupon applied successfully.');
});
