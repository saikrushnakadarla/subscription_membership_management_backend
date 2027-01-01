const invoiceService = require('../services/invoiceService');
const settingsService = require('../services/settingsService');
const pdfService = require('../services/pdfService');
const { pool } = require('../config/db');
const { asyncHandler, sendSuccess } = require('../utils/http');

exports.list = asyncHandler(async (req, res) => {
  const { rows, meta } = await invoiceService.listInvoices(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

exports.get = asyncHandler(async (req, res) => sendSuccess(res, await invoiceService.getInvoiceDetail(req.params.id)));

exports.downloadPdf = asyncHandler(async (req, res) => {
  const opts = req.user.role === 'customer' ? { customerId: req.user.id } : {};
  const invoice = await invoiceService.getInvoiceDetail(req.params.id, pool, opts);
  const { settings } = await settingsService.getSettings();
  const buffer = await pdfService.generateInvoicePdf(invoice, settings, invoice.payments || []);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoice_no}.pdf"`);
  res.setHeader('Content-Length', buffer.length);
  return res.send(buffer);
});
