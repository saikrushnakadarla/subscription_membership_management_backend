const router = require('express').Router();
const ctrl = require('../controllers/planController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/planValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /plans:
 *   get:
 *     tags: [Plans]
 *     summary: List membership plans (paginated, searchable)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *       - { name: sort, in: query, schema: { type: string, enum: [newest, price_asc, price_desc] } }
 *     responses:
 *       200:
 *         description: Plans with features
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/Plan' } }
 *                 meta: { type: object }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: [Plans]
 *     summary: Create a membership plan (plans.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, price, duration_value, duration_unit]
 *             properties:
 *               name: { type: string, example: Gold Annual }
 *               description: { type: string }
 *               price: { type: number, example: 4999 }
 *               duration_value: { type: integer, example: 12 }
 *               duration_unit: { type: string, enum: [days, months, years] }
 *               status: { type: string, enum: [active, inactive] }
 *               features: { type: array, items: { type: string } }
 *     responses:
 *       201:
 *         description: Created plan
 *         content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Plan' } } } } }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('plans.view'), validate({ query: v.listPlansQuery }), ctrl.list);
router.post('/', requirePermission('plans.manage'), validate({ body: v.createPlanSchema }), ctrl.create);

/**
 * @openapi
 * /plans/{id}:
 *   get:
 *     tags: [Plans]
 *     summary: Get a plan with features
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Plan, content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Plan' } } } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     tags: [Plans]
 *     summary: Update a plan (plans.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { name: { type: string }, description: { type: string }, price: { type: number }, duration_value: { type: integer }, duration_unit: { type: string, enum: [days, months, years] }, status: { type: string, enum: [active, inactive] }, features: { type: array, items: { type: string } } } }
 *     responses:
 *       200: { description: Updated plan }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   delete:
 *     tags: [Plans]
 *     summary: Delete a plan that has no subscriptions (plans.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: Plan has subscriptions - deactivate instead }
 */
router.get('/:id', requirePermission('plans.view'), validate({ params: idParam }), ctrl.get);
router.put('/:id', requirePermission('plans.manage'), validate({ params: idParam, body: v.updatePlanSchema }), ctrl.update);
router.delete('/:id', requirePermission('plans.manage'), validate({ params: idParam }), ctrl.remove);

/**
 * @openapi
 * /plans/{id}/status:
 *   patch:
 *     tags: [Plans]
 *     summary: Activate or deactivate a plan (plans.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } }
 *     responses:
 *       200: { description: Status updated }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.patch('/:id/status', requirePermission('plans.manage'), validate({ params: idParam, body: v.statusSchema }), ctrl.setStatus);

module.exports = router;
