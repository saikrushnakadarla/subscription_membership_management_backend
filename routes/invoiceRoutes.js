const router = require('express').Router();
const ctrl = require('../controllers/invoiceController');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/authorize');
const { validate } = require('../middleware/validate');
const v = require('../validations/paymentValidation');
const { idParam } = require('../validations/common');

router.use(authenticate);

/**
 * @openapi
 * /invoices:
 *   get:
 *     tags: [Invoices]
 *     summary: List invoices with filters (invoices.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [unpaid, partially_paid, paid, cancelled] } }
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *       - { name: subscription_id, in: query, schema: { type: integer } }
 *       - { name: customer_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated invoices, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Invoice' } }, meta: { type: object } } } } } }
 */
router.get('/', requirePermission('invoices.view'), validate({ query: v.listInvoicesQuery }), ctrl.list);

/**
 * @openapi
 * /invoices/{id}:
 *   get:
 *     tags: [Invoices]
 *     summary: Invoice detail with payments recorded on the subscription (invoices.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Invoice detail }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id', requirePermission('invoices.view'), validate({ params: idParam }), ctrl.get);

/**
 * @openapi
 * /invoices/{id}/pdf:
 *   get:
 *     tags: [Invoices]
 *     summary: Download an invoice as PDF (invoices.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: PDF file, content: { application/pdf: { schema: { type: string, format: binary } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id/pdf', requirePermission('invoices.view'), validate({ params: idParam }), ctrl.downloadPdf);

module.exports = router;
