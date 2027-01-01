const notificationModel = require('../models/notificationModel');
const userModel = require('../models/userModel');
const { getPagination, buildMeta } = require('../utils/http');

async function notify(executor, userId, { title, message, type = 'info', link = null }) {
  return notificationModel.create(executor, { user_id: userId, title, message, type, link });
}

/** Notify every active staff member whose role grants the given permission. */
async function notifyStaff(executor, permission, payload) {
  const staff = await userModel.findStaffWithPermission(executor, permission);
  for (const member of staff) {
    await notificationModel.create(executor, { ...payload, user_id: member.id });
  }
}

async function listNotifications(userId, query, executor) {
  const { page, limit, offset } = getPagination(query, 10, 50);
  const { rows, total } = await notificationModel.list(executor, userId, {
    unread_only: query.unread_only === 'true' || query.unread_only === true || query.unread_only === '1',
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getUnreadCount(userId, executor) {
  const count = await notificationModel.unreadCount(executor, userId);
  return { count };
}

async function markRead(userId, id, executor) {
  return notificationModel.markRead(executor, userId, id);
}

async function markAllRead(userId, executor) {
  const updated = await notificationModel.markAllRead(executor, userId);
  return { updated };
}

module.exports = { notify, notifyStaff, listNotifications, getUnreadCount, markRead, markAllRead };
