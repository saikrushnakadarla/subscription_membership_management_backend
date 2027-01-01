const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { notificationsQuery, emptyQuery } = require('../validations/miscValidation');
const { idParam } = require('../validations/common');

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
router.get('/', validate({ query: notificationsQuery }), ctrl.listNotifications);
router.get('/unread-count', validate({ query: emptyQuery }), ctrl.unreadCount);
router.patch('/:id/read', validate({ params: idParam, query: emptyQuery }), ctrl.markNotificationRead);
router.post('/read-all', validate({ query: emptyQuery }), ctrl.markAllNotificationsRead);

module.exports = router;
