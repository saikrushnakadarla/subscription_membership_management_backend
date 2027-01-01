const dashboardService = require('../services/dashboardService');
const reportService = require('../services/reportService');
const userService = require('../services/userService');
const roleService = require('../services/roleService');
const settingsService = require('../services/settingsService');
const notificationService = require('../services/notificationService');
const auditService = require('../services/auditService');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');
const { pool } = require('../config/db');
const AppError = require('../utils/AppError');

/* ---------------- Dashboard & reports ---------------- */
exports.dashboard = asyncHandler(async (req, res) => sendSuccess(res, await dashboardService.getDashboard()));
exports.report = asyncHandler(async (req, res) => sendSuccess(res, await reportService.getReport(req.query)));

/* ---------------- Staff users ---------------- */
exports.listStaff = asyncHandler(async (req, res) => {
  const { rows, meta } = await userService.listStaff(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.createStaff = asyncHandler(async (req, res) => {
  const user = await userService.createStaff(req.body, getActor(req));
  return sendSuccess(res, user, 'Staff user created successfully.', 201);
});

exports.updateStaff = asyncHandler(async (req, res) => {
  const user = await userService.updateStaff(req.params.id, req.body, getActor(req));
  return sendSuccess(res, user, 'Staff user updated successfully.');
});

exports.setStaffStatus = asyncHandler(async (req, res) => {
  const user = await userService.setStaffStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, user, `Staff user ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

/* ---------------- Roles & permissions ---------------- */
exports.rolesMeta = asyncHandler(async (req, res) => sendSuccess(res, await roleService.getMeta()));

exports.createRole = asyncHandler(async (req, res) => {
  const role = await roleService.createRole(req.body, getActor(req));
  return sendSuccess(res, role, 'Role created successfully.', 201);
});

exports.updateRole = asyncHandler(async (req, res) => {
  const role = await roleService.updateRole(req.params.id, req.body, getActor(req));
  return sendSuccess(res, role, 'Role updated successfully.');
});

exports.deleteRole = asyncHandler(async (req, res) => {
  await roleService.deleteRole(req.params.id, getActor(req));
  return sendSuccess(res, null, 'Role deleted successfully.');
});

/* ---------------- Settings ---------------- */
exports.getSettings = asyncHandler(async (req, res) => sendSuccess(res, await settingsService.getSettings()));

exports.updateSettings = asyncHandler(async (req, res) => {
  const data = await settingsService.updateSettings(req.body, getActor(req));
  return sendSuccess(res, data, 'Settings saved successfully.');
});

/* ---------------- Notifications ---------------- */
exports.listNotifications = asyncHandler(async (req, res) => {
  const { rows, meta } = await notificationService.listNotifications(req.user.id, req.query, pool);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.unreadCount = asyncHandler(async (req, res) => {
  return sendSuccess(res, await notificationService.getUnreadCount(req.user.id, pool));
});

exports.markNotificationRead = asyncHandler(async (req, res) => {
  const updated = await notificationService.markRead(req.user.id, req.params.id, pool);
  if (!updated) throw new AppError(404, 'Notification not found.');
  return sendSuccess(res, { id: Number(req.params.id), is_read: true }, 'Notification marked as read.');
});

exports.markAllNotificationsRead = asyncHandler(async (req, res) => {
  const data = await notificationService.markAllRead(req.user.id, pool);
  return sendSuccess(res, data, 'All notifications marked as read.');
});

/* ---------------- Audit logs ---------------- */
exports.auditLogs = asyncHandler(async (req, res) => {
  const { rows, meta } = await auditService.listLogs(req.query, pool);
  return sendSuccess(res, rows, undefined, 200, meta);
});
