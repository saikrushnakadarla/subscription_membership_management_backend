const { pool } = require('../config/db');
const invoiceModel = require('../models/invoiceModel');
const paymentModel = require('../models/paymentModel');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');

async function listInvoices(query, executor = pool, { customerId = null } = {}) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await invoiceModel.list(executor, {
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
  const invoice = await invoiceModel.findById(executor, Number(id));
  if (!invoice || (customerId && invoice.customer_id !== Number(customerId))) {
    throw new AppError(404, 'Invoice not found.');
  }
  const payments = await paymentModel.listBySubscription(executor, invoice.subscription_id);
  return { ...invoice, payments };
}

module.exports = { listInvoices, getInvoiceDetail };
