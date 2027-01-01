const router = require('express').Router();
const ctrl = require('../controllers/customerController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/customerValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /customers:
 *   get:
 *     tags: [Customers]
 *     summary: List customers with subscription and payment totals (customers.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *     responses:
 *       200: { description: Paginated customers }
 *   post:
 *     tags: [Customers]
 *     summary: Create a customer account (customers.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password]
 *             properties:
 *               name: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               password: { type: string, format: password }
 *               status: { type: string, enum: [active, inactive] }
 *     responses:
 *       201: { description: Customer created }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('customers.view'), validate({ query: v.listCustomersQuery }), ctrl.list);
router.post('/', requirePermission('customers.manage'), validate({ body: v.createCustomerSchema }), ctrl.create);

/**
 * @openapi
 * /customers/{id}:
 *   get:
 *     tags: [Customers]
 *     summary: Customer profile with subscriptions, payments and summary (customers.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Customer detail }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     tags: [Customers]
 *     summary: Update a customer; optional password resets the login password (customers.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       content: { application/json: { schema: { type: object, properties: { name: { type: string }, email: { type: string, format: email }, phone: { type: string, nullable: true }, status: { type: string, enum: [active, inactive] }, password: { type: string, format: password } } } } }
 *     responses:
 *       200: { description: Updated }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/:id', requirePermission('customers.view'), validate({ params: idParam }), ctrl.get);
router.put('/:id', requirePermission('customers.manage'), validate({ params: idParam, body: v.updateCustomerSchema }), ctrl.update);

/**
 * @openapi
 * /customers/{id}/status:
 *   patch:
 *     tags: [Customers]
 *     summary: Activate or deactivate a customer (customers.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } }
 *     responses:
 *       200: { description: Status updated }
 */
router.patch('/:id/status', requirePermission('customers.manage'), validate({ params: idParam, body: v.customerStatusSchema }), ctrl.setStatus);

module.exports = router;
