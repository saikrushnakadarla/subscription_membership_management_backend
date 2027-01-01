const { pool, withTransaction } = require('../config/db');
const paymentModel = require('../models/paymentModel');
const invoiceModel = require('../models/invoiceModel');
const subscriptionModel = require('../models/subscriptionModel');
const settingsService = require('./settingsService');
const subscriptionService = require('./subscriptionService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');
const { round2, toNumber, formatINR } = require('../utils/money');
const { todayStr, nowMysql, toMysqlDateTime } = require('../utils/dates');
const { nextDocumentNumber } = require('../utils/sequence');
const { PAYMENT_METHODS } = require('../utils/labels');

const EPSILON = 0.004;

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
    const existing = await paymentModel.findByIdempotencyKey(pool, key);
    if (existing) return { payment: existing, idempotent: true };
  }

  try {
    return await withTransaction(async (conn) => {
      if (key) {
        const existing = await paymentModel.findByIdempotencyKey(conn, key);
        if (existing) return { payment: existing, idempotent: true };
      }

      const sub = await subscriptionModel.lockById(conn, Number(data.subscription_id));
      if (!sub) throw new AppError(404, 'Subscription not found.');
      if (sub.status === 'cancelled') {
        throw new AppError(409, 'Payments cannot be recorded against a cancelled membership.');
      }

      let invoice;
      if (data.invoice_id) {
        invoice = await invoiceModel.lockById(conn, Number(data.invoice_id));
        if (!invoice || invoice.subscription_id !== sub.id) {
          throw new AppError(422, 'The selected invoice does not belong to this subscription.');
        }
        if (invoice.status === 'cancelled') throw new AppError(409, 'This invoice has been cancelled and cannot accept payments.');
        if (invoice.status === 'paid') throw new AppError(409, 'This invoice is already fully paid.');
      } else {
        const open = await invoiceModel.findOldestOpen(conn, sub.id);
        if (!open) throw new AppError(409, 'There is no outstanding invoice for this subscription.');
        invoice = await invoiceModel.lockById(conn, open.id);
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
        const duplicate = await paymentModel.findByMethodReference(conn, method, referenceNo);
        if (duplicate) {
          throw new AppError(
            409,
            `A ${PAYMENT_METHODS[method]} payment with reference "${referenceNo}" has already been recorded.`,
            { code: 'DUPLICATE_REFERENCE' }
          );
        }
      }

      const rules = await settingsService.getRules(conn);
      const paymentCode = await nextDocumentNumber(conn, { name: 'payment', prefix: rules.payment_prefix });
      const receiptNo = await nextDocumentNumber(conn, { name: 'receipt', prefix: rules.receipt_prefix });

      const paymentId = await paymentModel.create(conn, {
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
      await invoiceModel.update(conn, invoice.id, {
        amount_paid: newPaid,
        status: fullyPaid ? 'paid' : 'partially_paid',
        paid_at: fullyPaid ? nowMysql() : null,
      });

      const finance = await subscriptionService.syncFinancials(conn, sub.id);

      await subscriptionModel.addHistory(conn, {
        subscription_id: sub.id,
        action: 'payment_recorded',
        from_status: sub.status,
        to_status: sub.status,
        notes: `Payment of ₹${formatINR(amount)} recorded via ${PAYMENT_METHODS[method]} (${receiptNo}) against ${invoice.invoice_no}`,
        performed_by: actor.id || null,
      });
      await notificationService.notify(conn, sub.user_id, {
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
        await subscriptionService.activateInternal(
          conn,
          { ...sub, payment_status: finance.payment_status },
          actor,
          'Auto-activated after full payment'
        );
        activated = true;
      }

      await auditService.record(conn, actor, {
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
        payment: await paymentModel.findById(conn, paymentId),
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
        const existing = await paymentModel.findByIdempotencyKey(pool, key);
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
  const { rows, total } = await paymentModel.list(executor, {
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
  const payment = await paymentModel.findById(executor, Number(id));
  if (!payment || (customerId && payment.customer_id !== Number(customerId))) {
    throw new AppError(404, 'Payment not found.');
  }
  return payment;
}

module.exports = { recordPayment, listPayments, getPaymentDetail };
