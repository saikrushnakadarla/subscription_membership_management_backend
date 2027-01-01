const router = require('express').Router();
const ctrl = require('../controllers/couponController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/couponValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /coupons:
 *   get:
 *     tags: [Coupons]
 *     summary: List coupons (coupons.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *     responses:
 *       200: { description: Paginated coupons, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Coupon' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Coupons]
 *     summary: Create a coupon (coupons.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, discount_type, discount_value, valid_from, valid_until]
 *             properties:
 *               code: { type: string, example: WELCOME10 }
 *               description: { type: string }
 *               discount_type: { type: string, enum: [percent, fixed] }
 *               discount_value: { type: number, example: 10 }
 *               max_discount_amount: { type: number, nullable: true }
 *               min_order_amount: { type: number, default: 0 }
 *               valid_from: { type: string, example: '2026-01-01' }
 *               valid_until: { type: string, example: '2026-12-31' }
 *               usage_limit: { type: integer, nullable: true }
 *               status: { type: string, enum: [active, inactive] }
 *     responses:
 *       201: { description: Coupon created }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('coupons.view'), validate({ query: v.listCouponsQuery }), ctrl.list);
router.post('/', requirePermission('coupons.manage'), validate({ body: v.createCouponSchema }), ctrl.create);

/**
 * @openapi
 * /coupons/{id}:
 *   get:
 *     tags: [Coupons]
 *     summary: Coupon detail with redemption history (coupons.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Coupon with redemptions }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     tags: [Coupons]
 *     summary: Update a coupon (coupons.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object } } } }
 *     responses:
 *       200: { description: Updated coupon }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   delete:
 *     tags: [Coupons]
 *     summary: Delete an unused coupon (coupons.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: Coupon has redemptions }
 */
router.get('/:id', requirePermission('coupons.view'), validate({ params: idParam }), ctrl.get);
router.put('/:id', requirePermission('coupons.manage'), validate({ params: idParam, body: v.updateCouponSchema }), ctrl.update);
router.delete('/:id', requirePermission('coupons.manage'), validate({ params: idParam }), ctrl.remove);

/**
 * @openapi
 * /coupons/{id}/status:
 *   patch:
 *     tags: [Coupons]
 *     summary: Activate or deactivate a coupon (coupons.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } } }
 *     responses:
 *       200: { description: Status updated }
 */
router.patch('/:id/status', requirePermission('coupons.manage'), validate({ params: idParam, body: v.statusSchema }), ctrl.setStatus);

module.exports = router;
