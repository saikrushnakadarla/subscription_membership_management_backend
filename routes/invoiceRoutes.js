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
  requirePermission,
  buildUpdate,
  likeTerm,
} = require('../config/core');
const { getSettings } = require('./settingsRoutes');
const { generateInvoicePdf } = require('../config/pdf');
const v = require('../validations/paymentValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Invoice data access                                                 */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT i.id, i.invoice_no, i.subscription_id, i.customer_id, i.invoice_type, i.description,
         i.amount, i.discount_amount, i.amount_paid, (i.amount - i.amount_paid) AS balance_amount, i.status,
         i.issue_date, i.due_date, i.paid_at, i.cancelled_at, i.notes, i.created_by, i.created_at, i.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
         s.subscription_code, s.plan_id, s.status AS subscription_status, p.name AS plan_name,
         p.duration_value AS plan_duration_value, p.duration_unit AS plan_duration_unit
  FROM invoices i
  JOIN users u ON u.id = i.customer_id
  JOIN subscriptions s ON s.id = i.subscription_id
  JOIN membership_plans p ON p.id = s.plan_id`;

const PAYMENT_BASE_SELECT = `
  SELECT pay.id, pay.payment_code, pay.receipt_no, pay.subscription_id, pay.invoice_id, pay.customer_id,
         pay.amount, pay.method, pay.reference_no, pay.paid_at, pay.notes, pay.recorded_by,
         pay.idempotency_key, pay.created_at, pay.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
         s.subscription_code, s.plan_id, p.name AS plan_name, s.status AS subscription_status,
         i.invoice_no, i.invoice_type, i.status AS invoice_status,
         i.amount AS invoice_amount, i.amount_paid AS invoice_amount_paid,
         (i.amount - i.amount_paid) AS invoice_balance,
         rb.name AS recorded_by_name
  FROM payments pay
  JOIN users u ON u.id = pay.customer_id
  JOIN subscriptions s ON s.id = pay.subscription_id
  JOIN membership_plans p ON p.id = s.plan_id
  JOIN invoices i ON i.id = pay.invoice_id
  LEFT JOIN users rb ON rb.id = pay.recorded_by`;

async function listInvoiceRows(executor, filters) {
  const { search, status, customer_id, subscription_id, from, to, offset, limit } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(i.invoice_no LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR s.subscription_code LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  if (status) {
    where.push('i.status = ?');
    params.push(status);
  }
  if (customer_id) {
    where.push('i.customer_id = ?');
    params.push(customer_id);
  }
  if (subscription_id) {
    where.push('i.subscription_id = ?');
    params.push(subscription_id);
  }
  if (from) {
    where.push('i.issue_date >= ?');
    params.push(from);
  }
  if (to) {
    where.push('i.issue_date <= ?');
    params.push(to);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM invoices i
     JOIN users u ON u.id = i.customer_id
     JOIN subscriptions s ON s.id = i.subscription_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY i.created_at DESC, i.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findInvoiceById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE i.id = ? LIMIT 1`, [id]);
}

async function lockInvoiceById(executor, id) {
  return execOne(executor, 'SELECT * FROM invoices WHERE id = ? FOR UPDATE', [id]);
}

async function listInvoicesBySubscription(executor, subscriptionId) {
  return exec(executor, `${BASE_SELECT} WHERE i.subscription_id = ? ORDER BY i.id ASC`, [subscriptionId]);
}

async function listInvoicesByCustomer(executor, customerId) {
  return exec(executor, `${BASE_SELECT} WHERE i.customer_id = ? ORDER BY i.id DESC`, [customerId]);
}

async function createInvoiceRow(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO invoices (invoice_no, subscription_id, customer_id, invoice_type, description, amount, discount_amount,
                           amount_paid, status, issue_date, due_date, notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'unpaid', ?, ?, ?, ?)`,
    [
      data.invoice_no,
      data.subscription_id,
      data.customer_id,
      data.invoice_type,
      data.description || null,
      data.amount,
      data.discount_amount || 0,
      data.issue_date,
      data.due_date,
      data.notes || null,
      data.created_by || null,
    ]
  );
  return result.insertId;
}

async function updateInvoiceRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE invoices SET ${clause} WHERE id = ?`, [...values, id]);
}

/** Oldest open invoice for a subscription (unpaid or partially paid). */
async function findOldestOpenInvoice(executor, subscriptionId) {
  return execOne(
    executor,
    `SELECT * FROM invoices WHERE subscription_id = ? AND status IN ('unpaid','partially_paid')
     ORDER BY id ASC LIMIT 1`,
    [subscriptionId]
  );
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

async function listInvoices(query, executor = pool, { customerId = null } = {}) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listInvoiceRows(executor, {
    search: query.search,
    status: query.status,
    customer_id: customerId || query.customer_id,
    subscription_id: query.subscription_id,
    from: query.from,
    to: query.to,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getInvoiceDetail(id, executor = pool, { customerId = null } = {}) {
  const invoice = await findInvoiceById(executor, Number(id));
  if (!invoice || (customerId && invoice.customer_id !== Number(customerId))) {
    throw new AppError(404, 'Invoice not found.');
  }
  const payments = await exec(
    executor,
    `${PAYMENT_BASE_SELECT} WHERE pay.subscription_id = ? ORDER BY pay.paid_at DESC, pay.id DESC`,
    [invoice.subscription_id]
  );
  return { ...invoice, payments };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listInvoicesHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listInvoices(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getInvoiceHandler = asyncHandler(async (req, res) =>
  sendSuccess(res, await getInvoiceDetail(req.params.id))
);

const downloadInvoicePdf = asyncHandler(async (req, res) => {
  const opts = req.user.role === 'customer' ? { customerId: req.user.id } : {};
  const invoice = await getInvoiceDetail(req.params.id, pool, opts);
  const { settings } = await getSettings();
  const buffer = await generateInvoicePdf(invoice, settings, invoice.payments || []);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoice_no}.pdf"`);
  res.setHeader('Content-Length', buffer.length);
  return res.send(buffer);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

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
router.get('/', requirePermission('invoices.view'), validate({ query: v.listInvoicesQuery }), listInvoicesHandler);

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
router.get('/:id', requirePermission('invoices.view'), validate({ params: idParam }), getInvoiceHandler);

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
router.get('/:id/pdf', requirePermission('invoices.view'), validate({ params: idParam }), downloadInvoicePdf);

module.exports = {
  router,
  listInvoiceRows,
  findInvoiceById,
  lockInvoiceById,
  listInvoicesBySubscription,
  listInvoicesByCustomer,
  createInvoiceRow,
  updateInvoiceRow,
  findOldestOpenInvoice,
  listInvoices,
  getInvoiceDetail,
  listInvoicesHandler,
  getInvoiceHandler,
  downloadInvoicePdf,
};
