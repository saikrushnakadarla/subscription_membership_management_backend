const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/userValidation');
const { idParam } = require('../validations/common');
const { emptyQuery } = require('../validations/miscValidation');

router.use(authenticate);

/**
 * @openapi
 * /roles:
 *   get:
 *     tags: [Roles]
 *     summary: List roles with their permission ids plus the permission catalogue (users.view)
 *     responses:
 *       200:
 *         description: Roles and permissions catalogue
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     roles:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id: { type: integer }
 *                           name: { type: string }
 *                           description: { type: string, nullable: true }
 *                           is_system: { type: boolean }
 *                           permission_ids: { type: array, items: { type: integer } }
 *                           user_count: { type: integer }
 *                           created_at: { type: string }
 *                     permissions:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id: { type: integer }
 *                           name: { type: string, example: plans.manage }
 *                           module: { type: string, example: plans }
 *                           description: { type: string, nullable: true }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: [Roles]
 *     summary: Create a custom role with permissions (users.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: Membership Operator }
 *               description: { type: string }
 *               permission_ids: { type: array, items: { type: integer } }
 *     responses:
 *       201: { description: Role created }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('users.view'), validate({ query: emptyQuery }), ctrl.rolesMeta);
router.post('/', requirePermission('users.manage'), validate({ body: v.createRoleSchema }), ctrl.createRole);

/**
 * @openapi
 * /roles/{id}:
 *   put:
 *     tags: [Roles]
 *     summary: Update a custom role or the staff role permissions (users.manage). Admin and customer roles are locked.
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               description: { type: string }
 *               permission_ids: { type: array, items: { type: integer } }
 *     responses:
 *       200: { description: Role updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { description: Validation error or built-in role locked }
 *   delete:
 *     tags: [Roles]
 *     summary: Delete a custom role that has no users (users.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Role deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { description: Role is assigned to users or is a built-in role }
 */
router.put('/:id', requirePermission('users.manage'), validate({ params: idParam, body: v.updateRoleSchema }), ctrl.updateRole);
router.delete('/:id', requirePermission('users.manage'), validate({ params: idParam }), ctrl.deleteRole);

module.exports = router;
