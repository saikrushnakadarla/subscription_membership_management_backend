const router = require('express').Router();
const ctrl = require('../controllers/miscController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/userValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /users:
 *   get:
 *     tags: [Users]
 *     summary: List staff accounts - admins and non-customer roles (users.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *       - { name: role_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated staff users, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/User' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Users]
 *     summary: Create a staff account and assign a non-customer role (users.manage)
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [name, email, role_id, password], properties: { name: { type: string }, email: { type: string, format: email }, phone: { type: string }, role_id: { type: integer }, password: { type: string, format: password }, status: { type: string, enum: [active, inactive] } } } } }
 *     responses:
 *       201: { description: Staff user created }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('users.view'), validate({ query: v.listStaffQuery }), ctrl.listStaff);
router.post('/', requirePermission('users.manage'), validate({ body: v.createStaffSchema }), ctrl.createStaff);

/**
 * @openapi
 * /users/{id}:
 *   put:
 *     tags: [Users]
 *     summary: Update a staff account, role, status or password (users.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { name: { type: string }, email: { type: string, format: email }, phone: { type: string, nullable: true }, role_id: { type: integer }, password: { type: string, format: password }, status: { type: string, enum: [active, inactive] } } } } } }
 *     responses:
 *       200: { description: Updated }
 *       422: { description: Guard triggered (self-deactivation, last admin) }
 *   /users/{id}/status:
 *     patch:
 *       tags: [Users]
 *       summary: Activate or deactivate a staff account (users.manage)
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { required: true, content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } } }
 *       responses:
 *         200: { description: Status updated }
 *         422: { description: Guard triggered }
 */
router.put('/:id', requirePermission('users.manage'), validate({ params: idParam, body: v.updateStaffSchema }), ctrl.updateStaff);
router.patch('/:id/status', requirePermission('users.manage'), validate({ params: idParam, body: v.staffStatusSchema }), ctrl.setStaffStatus);

module.exports = router;
