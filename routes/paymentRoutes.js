const router = require('express').Router();
const { pool, exec, execOne, withTransaction } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  validate,
  authenticate,
  requirePermission,
  getActor,
  likeTerm,
  nextDocumentNumber,
  round2,
  toNumber,
  formatINR,
  todayStr,
  nowMysql,
  toMysqlDateTime,
  PAYMENT_METHODS,
} = require('../config/core');
const { getRules, getSettings } = require('./settingsRoutes');
const {
  lockSubscriptionById,
  syncFinancials,
  addHistory,
  activateInternal,
} = require('./subscriptionRoutes');
const {
  lockInvoiceById,
  findOldestOpenInvoice,
  updateInvoiceRow,
} = require('./invoiceRoutes');
const { notify } = require('./notificationRoutes');
const { record: recordAudit } = require('./auditRoutes');
const { generateReceiptPdf } = require('../config/pdf');
const v = require('../validations/paymentValidation');
const { idParam } = require('../validations/common');

const EPSILON = 0.004;

/* ------------------------------------------------------------------ */
/* Payment data access                                                 */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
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

async function listPaymentRows(executor, filters) {
  const { search, method, customer_id, subscription_id, from, to, offset, limit } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push(
      '(pay.payment_code LIKE ? OR pay.receipt_no LIKE ? OR pay.reference_no LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR s.subscription_code LIKE ? OR i.invoice_no LIKE ?)'
    );
    const term = likeTerm(search);
    params.push(term, term, term, term, term, term, term);
  }
  if (method) {
    where.push('pay.method = ?');
    params.push(method);
  }
  if (customer_id) {
    where.push('pay.customer_id = ?');
    params.push(customer_id);
  }
  if (subscription_id) {
    where.push('pay.subscription_id = ?');
    params.push(subscription_id);
  }
  if (from) {
    where.push('pay.paid_at >= ?');
    params.push(`${from} 00:00:00`);
  }
  if (to) {
    where.push('pay.paid_at <= ?');
    params.push(`${to} 23:59:59`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM payments pay
     JOIN users u ON u.id = pay.customer_id
     JOIN subscriptions s ON s.id = pay.subscription_id
     JOIN invoices i ON i.id = pay.invoice_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY pay.paid_at DESC, pay.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findPaymentById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE pay.id = ? LIMIT 1`, [id]);
}

async function listPaymentsBySubscription(executor, subscriptionId) {
  return exec(executor, `${BASE_SELECT} WHERE pay.subscription_id = ? ORDER BY pay.paid_at DESC, pay.id DESC`, [
    subscriptionId,
  ]);
}

async function listPaymentsByCustomer(executor, customerId) {
  return exec(executor, `${BASE_SELECT} WHERE pay.customer_id = ? ORDER BY pay.paid_at DESC, pay.id DESC`, [customerId]);
}

async function findByIdempotencyKey(executor, key) {
  if (!key) return null;
  const row = await execOne(executor, 'SELECT id, payment_code, receipt_no, invoice_id FROM payments WHERE idempotency_key = ? LIMIT 1', [key]);
  return row ? findPaymentById(executor, row.id) : null;
}

async function findByMethodReference(executor, method, referenceNo) {
  if (!referenceNo) return null;
  const row = await execOne(executor, 'SELECT id FROM payments WHERE method = ? AND reference_no = ? LIMIT 1', [
    method,
    referenceNo,
  ]);
  return row || null;
}

async function createPaymentRow(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO payments (payment_code, receipt_no, subscription_id, invoice_id, customer_id, amount, method,
                           reference_no, paid_at, notes, recorded_by, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.payment_code,
      data.receipt_no,
      data.subscription_id,
      data.invoice_id,
      data.customer_id,
      data.amount,
      data.method,
      data.reference_no || null,
      data.paid_at,
      data.notes || null,
      data.recorded_by || null,
      data.idempotency_key || null,
    ]
  );
  return result.insertId;
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

/**
 * Record a manual payment (Cash / UPI / Bank Transfer / Card - accounting
 * record only; no payment gateway is involved).
 *
 * Duplicate protection:
 *  - `idempotencyKey` makes retries return the original payment.
 *  - UNIQUE(method, reference_no) rejects re-using a transaction reference.
 *  - The invoice row is locked FOR UPDATE and overpayment is rejected.
 */
async function recordPayment(data, actor, idempotencyKey = null) {
  const key = idempotencyKey ? String(idempotencyKey).trim().slice(0, 100) : null;
  if (key) {
    const existing = await findByIdempotencyKey(pool, key);
    if (existing) return { payment: existing, idempotent: true };
  }

  try {
    return await withTransaction(async (conn) => {
      if (key) {
        const existing = await findByIdempotencyKey(conn, key);
        if (existing) return { payment: existing, idempotent: true };
      }

      const sub = await lockSubscriptionById(conn, Number(data.subscription_id));
      if (!sub) throw new AppError(404, 'Subscription not found.');
      if (sub.status === 'cancelled') {
        throw new AppError(409, 'Payments cannot be recorded against a cancelled membership.');
      }

      let invoice;
      if (data.invoice_id) {
        invoice = await lockInvoiceById(conn, Number(data.invoice_id));
        if (!invoice || invoice.subscription_id !== sub.id) {
          throw new AppError(422, 'The selected invoice does not belong to this subscription.');
        }
        if (invoice.status === 'cancelled') throw new AppError(409, 'This invoice has been cancelled and cannot accept payments.');
        if (invoice.status === 'paid') throw new AppError(409, 'This invoice is already fully paid.');
      } else {
        const open = await findOldestOpenInvoice(conn, sub.id);
        if (!open) throw new AppError(409, 'There is no outstanding invoice for this subscription.');
        invoice = await lockInvoiceById(conn, open.id);
      }

      const balance = round2(toNumber(invoice.amount) - toNumber(invoice.amount_paid));
      const amount = round2(data.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new AppError(422, 'Payment amount must be greater than zero.');
      if (amount > balance + EPSILON) {
        throw new AppError(422, `Payment amount exceeds the outstanding invoice balance of ₹${formatINR(balance)}.`, {
          code: 'OVERPAYMENT',
        });
      }

      const method = data.method;
      if (!PAYMENT_METHODS[method]) throw new AppError(422, 'Invalid payment method.');
      const referenceNo = data.reference_no ? String(data.reference_no).trim() : null;
      if (method !== 'cash' && !referenceNo) {
        throw new AppError(422, `A transaction reference is required for ${PAYMENT_METHODS[method]} payments.`);
      }
      if (referenceNo && referenceNo.length > 100) throw new AppError(422, 'Reference number is too long.');

      const paidAt = toMysqlDateTime(data.paid_at || new Date());
      if (paidAt.slice(0, 10) > todayStr()) {
        throw new AppError(422, 'Payment date cannot be in the future.');
      }

      if (referenceNo) {
        const duplicate = await findByMethodReference(conn, method, referenceNo);
        if (duplicate) {
          throw new AppError(
            409,
            `A ${PAYMENT_METHODS[method]} payment with reference "${referenceNo}" has already been recorded.`,
            { code: 'DUPLICATE_REFERENCE' }
          );
        }
      }

      const rules = await getRules(conn);
      const paymentCode = await nextDocumentNumber(conn, { name: 'payment', prefix: rules.payment_prefix });
      const receiptNo = await nextDocumentNumber(conn, { name: 'receipt', prefix: rules.receipt_prefix });

      const paymentId = await createPaymentRow(conn, {
        payment_code: paymentCode,
        receipt_no: receiptNo,
        subscription_id: sub.id,
        invoice_id: invoice.id,
        customer_id: sub.user_id,
        amount,
        method,
        reference_no: referenceNo,
        paid_at: paidAt,
        notes: data.notes || null,
        recorded_by: actor.id || null,
        idempotency_key: key,
      });

      const newPaid = round2(toNumber(invoice.amount_paid) + amount);
      const fullyPaid = newPaid >= toNumber(invoice.amount) - EPSILON;
      await updateInvoiceRow(conn, invoice.id, {
        amount_paid: newPaid,
        status: fullyPaid ? 'paid' : 'partially_paid',
        paid_at: fullyPaid ? nowMysql() : null,
      });

      const finance = await syncFinancials(conn, sub.id);

      await addHistory(conn, {
        subscription_id: sub.id,
        action: 'payment_recorded',
        from_status: sub.status,
        to_status: sub.status,
        notes: `Payment of ₹${formatINR(amount)} recorded via ${PAYMENT_METHODS[method]} (${receiptNo}) against ${invoice.invoice_no}`,
        performed_by: actor.id || null,
      });
      await notify(conn, sub.user_id, {
        title: 'Payment received',
        message: `We received ₹${formatINR(amount)} via ${PAYMENT_METHODS[method]} for invoice ${invoice.invoice_no}. Receipt ${receiptNo} is available in your payment history.`,
        type: 'success',
        link: '/portal/payments',
      });

      let activated = false;
      if (
        sub.status === 'pending' &&
        sub.approved_at &&
        rules.activation_mode === 'on_full_payment' &&
        finance.payment_status === 'paid'
      ) {
        await activateInternal(
          conn,
          { ...sub, payment_status: finance.payment_status },
          actor,
          'Auto-activated after full payment'
        );
        activated = true;
      }

      await recordAudit(conn, actor, {
        action: 'payment.recorded',
        entityType: 'payment',
        entityId: paymentId,
        description: `Payment ${paymentCode} of ₹${formatINR(amount)} recorded for ${sub.subscription_code} via ${PAYMENT_METHODS[method]}`,
        newValues: {
          invoice_no: invoice.invoice_no,
          amount,
          method,
          reference_no: referenceNo,
          receipt_no: receiptNo,
        },
      });

      return {
        payment: await findPaymentById(conn, paymentId),
        idempotent: false,
        activated,
        invoice: {
          id: invoice.id,
          invoice_no: invoice.invoice_no,
          amount: toNumber(invoice.amount),
          amount_paid: newPaid,
          balance_amount: round2(toNumber(invoice.amount) - newPaid),
          status: fullyPaid ? 'paid' : 'partially_paid',
        },
        subscription: {
          id: sub.id,
          status: activated ? 'active' : sub.status,
          payment_status: finance.payment_status,
          total_amount: finance.total,
          amount_paid: finance.paid,
          balance_amount: finance.balance,
        },
      };
    });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      if (key) {
        const existing = await findByIdempotencyKey(pool, key);
        if (existing) return { payment: existing, idempotent: true };
      }
      if (/reference/i.test(err.message || '')) {
        throw new AppError(
          409,
          'A payment with this method and reference number has already been recorded.',
          { code: 'DUPLICATE_REFERENCE' }
        );
      }
      throw new AppError(409, 'This payment appears to be a duplicate and was not recorded.');
    }
    throw err;
  }
}

async function listPayments(query, executor = pool, { customerId = null } = {}) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listPaymentRows(executor, {
    search: query.search,
    method: query.method,
    customer_id: customerId || query.customer_id,
    subscription_id: query.subscription_id,
    from: query.from,
    to: query.to,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getPaymentDetail(id, executor = pool, { customerId = null } = {}) {
  const payment = await findPaymentById(executor, Number(id));
  if (!payment || (customerId && payment.customer_id !== Number(customerId))) {
    throw new AppError(404, 'Payment not found.');
  }
  return payment;
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listPaymentsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listPayments(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getPaymentHandler = asyncHandler(async (req, res) =>
  sendSuccess(res, await getPaymentDetail(req.params.id))
);

const recordPaymentHandler = asyncHandler(async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'] || null;
  const result = await recordPayment(req.body, getActor(req), idempotencyKey);
  if (result.idempotent) {
    return sendSuccess(res, result, 'This payment was already recorded. Showing the original receipt.', 200);
  }
  return sendSuccess(res, result, 'Payment recorded successfully.', 201);
});

const downloadReceiptPdf = asyncHandler(async (req, res) => {
  const opts = req.user.role === 'customer' ? { customerId: req.user.id } : {};
  const payment = await getPaymentDetail(req.params.id, pool, opts);
  const { settings } = await getSettings();
  const buffer = await generateReceiptPdf(payment, settings);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${payment.receipt_no}.pdf"`);
  res.setHeader('Content-Length', buffer.length);
  return res.send(buffer);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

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
router.get('/', requirePermission('payments.view'), validate({ query: v.listPaymentsQuery }), listPaymentsHandler);
router.post('/', requirePermission('payments.manage'), validate({ body: v.createPaymentSchema }), recordPaymentHandler);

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
router.get('/:id', requirePermission('payments.view'), validate({ params: idParam }), getPaymentHandler);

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
router.get('/:id/receipt', requirePermission('payments.view'), validate({ params: idParam }), downloadReceiptPdf);

module.exports = {
  router,
  EPSILON,
  listPaymentRows,
  findPaymentById,
  listPaymentsBySubscription,
  listPaymentsByCustomer,
  findByIdempotencyKey,
  findByMethodReference,
  createPaymentRow,
  recordPayment,
  listPayments,
  getPaymentDetail,
  listPaymentsHandler,
  getPaymentHandler,
  recordPaymentHandler,
  downloadReceiptPdf,
};
