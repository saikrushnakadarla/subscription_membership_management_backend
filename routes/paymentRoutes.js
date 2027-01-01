const router = require('express').Router();
const ctrl = require('../controllers/paymentController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/paymentValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /payments:
 *   get:
 *     tags: [Payments]
 *     summary: List manually recorded payments (payments.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: method, in: query, schema: { type: string, enum: [cash, upi, bank_transfer, card] } }
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *       - { name: subscription_id, in: query, schema: { type: integer } }
 *       - { name: customer_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated payments, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Payment' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Payments]
 *     summary: Record a manual payment - full or partial (payments.manage). No payment gateway is involved.
 *     description: |
 *       Provide an `Idempotency-Key` header to make retries safe. The amount must be greater than zero and cannot exceed the
 *       selected invoice balance. Non-cash methods require a unique `reference_no`. When the configured activation mode is
 *       `on_full_payment`, a fully paid, approved, pending subscription is activated automatically.
 *     parameters:
 *       - { name: Idempotency-Key, in: header, required: false, schema: { type: string, maxLength: 100 }, description: Unique key per payment attempt; replays return the original payment }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [subscription_id, amount, method]
 *             properties:
 *               subscription_id: { type: integer, example: 1 }
 *               invoice_id: { type: integer, description: Defaults to the oldest open invoice }
 *               amount: { type: number, example: 2500 }
 *               method: { type: string, enum: [cash, upi, bank_transfer, card] }
 *               reference_no: { type: string, description: Required for UPI, Bank Transfer and Card; unique per method }
 *               paid_at: { type: string, description: 'YYYY-MM-DD or ISO datetime (defaults to now, cannot be in the future)' }
 *               notes: { type: string }
 *     responses:
 *       201:
 *         description: Payment recorded
 *         content: { application/json: { schema: { type: object, properties: { data: { type: object, properties: { payment: { $ref: '#/components/schemas/Payment' }, invoice: { $ref: '#/components/schemas/Invoice' }, subscription: { $ref: '#/components/schemas/Subscription' }, activated: { type: boolean } } } } } } }
 *       200: { description: Idempotent replay - returns the original payment }
 *       409: { description: Duplicate reference or cancelled/paid invoice, content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } } }
 *       422: { description: Overpayment or validation error, content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } } }
 */
router.get('/', requirePermission('payments.view'), validate({ query: v.listPaymentsQuery }), ctrl.list);
router.post('/', requirePermission('payments.manage'), validate({ body: v.createPaymentSchema }), ctrl.record);

/**
 * @openapi
 * /payments/{id}:
 *   get:
 *     tags: [Payments]
 *     summary: Get a payment (payments.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Payment, content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Payment' } } } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id', requirePermission('payments.view'), validate({ params: idParam }), ctrl.get);

/**
 * @openapi
 * /payments/{id}/receipt:
 *   get:
 *     tags: [Payments]
 *     summary: Download the payment receipt as PDF (payments.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: PDF file, content: { application/pdf: { schema: { type: string, format: binary } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id/receipt', requirePermission('payments.view'), validate({ params: idParam }), ctrl.downloadReceipt);

module.exports = router;
