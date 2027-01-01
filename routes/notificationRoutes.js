const router = require('express').Router();
const { pool, exec, execOne } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  validate,
  authenticate,
} = require('../config/core');
const { notificationsQuery, emptyQuery } = require('../validations/miscValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Notification data access                                            */
/* ------------------------------------------------------------------ */

async function notify(executor, userId, { title, message, type = 'info', link = null }) {
  const [result] = await executor.execute(
    'INSERT INTO notifications (user_id, title, message, type, link) VALUES (?, ?, ?, ?, ?)',
    [userId, title, message, type, link]
  );
  return result.insertId;
}

/** Notify every active staff member whose role grants the given permission. */
async function notifyStaff(executor, permission, payload) {
  const staff = await exec(
    executor,
    `SELECT DISTINCT u.id, u.name, u.email
     FROM users u
     JOIN role_permissions rp ON rp.role_id = u.role_id
     JOIN permissions p ON p.id = rp.permission_id
     JOIN roles r ON r.id = u.role_id
     WHERE p.name = ? AND u.status = 'active' AND r.name <> 'customer'`,
    [permission]
  );
  for (const member of staff) {
    // eslint-disable-next-line no-await-in-loop
    await notify(executor, member.id, payload);
  }
}

async function listNotifications(userId, query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10, 50);
  const unreadOnly = query.unread_only === 'true' || query.unread_only === true || query.unread_only === '1';
  const where = ['user_id = ?'];
  const params = [userId];
  if (unreadOnly) where.push('is_read = 0');
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(executor, `SELECT COUNT(*) AS total FROM notifications ${whereSql}`, params);
  const rows = await exec(
    executor,
    `SELECT id, title, message, type, link, is_read, read_at, created_at FROM notifications ${whereSql}
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return {
    rows: rows.map((row) => ({ ...row, is_read: Boolean(row.is_read) })),
    meta: buildMeta(Number(totalRow.total), page, limit),
  };
}

async function getUnreadCount(userId, executor = pool) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND is_read = 0', [
    userId,
  ]);
  return { count: Number(row.total) };
}

async function markRead(userId, id, executor = pool) {
  const [result] = await executor.execute(
    'UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, NOW()) WHERE id = ? AND user_id = ?',
    [id, userId]
  );
  return result.affectedRows > 0;
}

async function markAllRead(userId, executor = pool) {
  const [result] = await executor.execute(
    'UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, NOW()) WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  return { updated: result.affectedRows };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listMine = asyncHandler(async (req, res) => {
  const { rows, meta } = await listNotifications(req.user.id, req.query, pool);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const countMine = asyncHandler(async (req, res) => {
  return sendSuccess(res, await getUnreadCount(req.user.id, pool));
});

const markMineRead = asyncHandler(async (req, res) => {
  const updated = await markRead(req.user.id, req.params.id, pool);
  if (!updated) throw new AppError(404, 'Notification not found.');
  return sendSuccess(res, { id: Number(req.params.id), is_read: true }, 'Notification marked as read.');
});

const markAllMineRead = asyncHandler(async (req, res) => {
  const data = await markAllRead(req.user.id, pool);
  return sendSuccess(res, data, 'All notifications marked as read.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /notifications:
 *   get:
 *     tags: [Notifications]
 *     summary: List the signed-in user's notifications
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - { name: unread_only, in: query, schema: { type: string, enum: ['true', 'false'] } }
 *     responses:
 *       200: { description: Paginated notifications, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Notification' } }, meta: { type: object } } } } } }
 *   /notifications/unread-count:
 *     get:
 *       tags: [Notifications]
 *       summary: Unread notification count
 *       responses:
 *         200: { description: '{ count }' }
 *   /notifications/{id}/read:
 *     patch:
 *       tags: [Notifications]
 *       summary: Mark one notification as read
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       responses:
 *         200: { description: Marked as read }
 *         404: { $ref: '#/components/responses/NotFound' }
 *   /notifications/read-all:
 *     post:
 *       tags: [Notifications]
 *       summary: Mark all own notifications as read
 *       responses:
 *         200: { description: Number updated }
 */
router.get('/', validate({ query: notificationsQuery }), listMine);
router.get('/unread-count', validate({ query: emptyQuery }), countMine);
router.patch('/:id/read', validate({ params: idParam, query: emptyQuery }), markMineRead);
router.post('/read-all', validate({ query: emptyQuery }), markAllMineRead);

module.exports = {
  router,
  notify,
  notifyStaff,
  listNotifications,
  getUnreadCount,
  markRead,
  markAllRead,
  listMine,
  countMine,
  markMineRead,
  markAllMineRead,
};
