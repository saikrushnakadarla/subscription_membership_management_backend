const paymentService = require('../services/paymentService');
const invoiceService = require('../services/invoiceService');
const settingsService = require('../services/settingsService');
const pdfService = require('../services/pdfService');
const { pool } = require('../config/db');
const { asyncHandler, sendSuccess, getActor } = require('../utils/http');

exports.list = asyncHandler(async (req, res) => {
  const { rows, meta } = await paymentService.listPayments(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.get = asyncHandler(async (req, res) => sendSuccess(res, await paymentService.getPaymentDetail(req.params.id)));

exports.record = asyncHandler(async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'] || null;
  const result = await paymentService.recordPayment(req.body, getActor(req), idempotencyKey);
  if (result.idempotent) {
    return sendSuccess(res, result, 'This payment was already recorded. Showing the original receipt.', 200);
  }
  return sendSuccess(res, result, 'Payment recorded successfully.', 201);
});

exports.listInvoices = asyncHandler(async (req, res) => {
  const { rows, meta } = await invoiceService.listInvoices(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.getInvoice = asyncHandler(async (req, res) => sendSuccess(res, await invoiceService.getInvoiceDetail(req.params.id)));

exports.downloadReceipt = asyncHandler(async (req, res) => {
  const opts = req.user.role === 'customer' ? { customerId: req.user.id } : {};
  const payment = await paymentService.getPaymentDetail(req.params.id, pool, opts);
  const { settings } = await settingsService.getSettings();
  const buffer = await pdfService.generateReceiptPdf(payment, settings);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${payment.receipt_no}.pdf"`);
  res.setHeader('Content-Length', buffer.length);
  return res.send(buffer);
});
