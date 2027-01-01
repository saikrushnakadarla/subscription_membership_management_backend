const authService = require('../services/authService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');

exports.register = asyncHandler(async (req, res) => {
  const data = await authService.register(req.body, { ip: req.ip });
  return sendSuccess(res, data, 'Account created successfully.', 201);
});

exports.login = asyncHandler(async (req, res) => {
  const data = await authService.login(req.body, { ip: req.ip });
  return sendSuccess(res, data, 'Signed in successfully.');
});

exports.me = asyncHandler(async (req, res) => sendSuccess(res, await authService.getMe(req.user.id)));

exports.updateProfile = asyncHandler(async (req, res) => {
  const data = await authService.updateProfile(req.user.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Profile updated successfully.');
});

exports.changePassword = asyncHandler(async (req, res) => {
  const data = await authService.changePassword(req.user.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Password changed successfully.');
});
