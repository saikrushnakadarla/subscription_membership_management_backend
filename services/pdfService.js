const PDFDocument = require('pdfkit');
const { formatINR, round2 } = require('../utils/money');
const { paymentMethodLabel } = require('../utils/labels');

const COLORS = {
  ink: '#0F172A',
  muted: '#64748B',
  line: '#E2E8F0',
  primary: '#4F46E5',
  soft: '#F8FAFC',
  success: '#059669',
  warning: '#B45309',
  danger: '#B91C1C',
  slate: '#475569',
};

const STATUS_COLORS = {
  paid: COLORS.success,
  unpaid: COLORS.warning,
  partially_paid: '#1D4ED8',
  cancelled: COLORS.slate,
};

const STATUS_LABELS = {
  paid: 'PAID',
  unpaid: 'UNPAID',
  partially_paid: 'PARTIALLY PAID',
  cancelled: 'CANCELLED',
  active: 'ACTIVE',
  pending: 'PENDING',
  expired: 'EXPIRED',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDate(value) {
  if (!value) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) return String(value);
  return `${match[3]} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function formatDateTime(value) {
  if (!value) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(value));
  if (!match) return formatDate(value);
  const hours24 = Number(match[4]);
  const suffix = hours24 >= 12 ? 'PM' : 'AM';
  const hour12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${formatDate(value)}, ${hour12}:${match[5]} ${suffix}`;
}

function statusLabel(status) {
  return STATUS_LABELS[status] || String(status || '').toUpperCase().replace(/_/g, ' ');
}

/** Convert an amount to Indian-numbering words, e.g. "Rupees Twelve Thousand Only". */
function amountInWords(value) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const twoDigits = (n) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`);
  const threeDigits = (n) => {
    const hundred = Math.floor(n / 100);
    const rest = n % 100;
    return `${hundred ? `${ones[hundred]} Hundred` : ''}${hundred && rest ? ' ' : ''}${rest ? twoDigits(rest) : ''}`.trim();
  };
  const amount = round2(Math.abs(Number(value) || 0));
  const rupees = Math.floor(amount);
  const paise = Math.round((amount - rupees) * 100);
  if (rupees === 0 && paise === 0) return 'Zero Rupees Only';

  const parts = [];
  const crore = Math.floor(rupees / 10000000);
  const lakh = Math.floor((rupees % 10000000) / 100000);
  const thousand = Math.floor((rupees % 100000) / 1000);
  const rest = rupees % 1000;
  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));
  let words = `${parts.join(' ')} Rupees`;
  if (paise) words += ` and ${twoDigits(paise)} Paise`;
  return `${words} Only`;
}

function createDocument(title) {
  const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true, info: { Title: title, Creator: 'MemberHub' } });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

function drawHeader(doc, settings, docType) {
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const top = doc.page.margins.top;

  doc.rect(left, top, 6, 34).fill(COLORS.primary);
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(19).text(settings.company_name || 'MemberHub', left + 16, top, { width: 300 });
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text('Subscription & Membership Management', left + 16, top + 23, { width: 300 });

  doc.fillColor(COLORS.primary).font('Helvetica-Bold').fontSize(24).text(docType, left, top, { width: right - left, align: 'right' });
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(11).text(settings.company_name || 'MemberHub', left, top + 58, { width: right - left, align: 'right' });
  let y = top + 72;
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5);
  const contact = [settings.company_email, settings.company_phone].filter(Boolean).join('  |  ');
  if (contact) {
    doc.text(contact, left, y, { width: right - left, align: 'right' });
    y += 11;
  }
  if (settings.company_address) {
    doc.text(settings.company_address, left, y, { width: right - left, align: 'right' });
    y += 11;
  }
  return Math.max(top + 105, y + 8);
}

function drawStatusPill(doc, status, x, y) {
  const color = STATUS_COLORS[status] || COLORS.slate;
  const label = statusLabel(status);
  doc.font('Helvetica-Bold').fontSize(9);
  const width = doc.widthOfString(label) + 18;
  doc.roundedRect(x - width, y, width, 20, 10).fill(color);
  doc.fillColor('#FFFFFF').text(label, x - width, y + 6, { width, align: 'center' });
  doc.fillColor(COLORS.ink);
  return width;
}

function drawSectionTitle(doc, text, x, y, width) {
  doc.fillColor(COLORS.muted).font('Helvetica-Bold').fontSize(8).text(text.toUpperCase(), x, y, { width, characterSpacing: 0.8 });
  return y + 14;
}

function drawInfoBlock(doc, x, y, width, rows) {
  let cy = y;
  for (const [label, value] of rows) {
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text(label, x, cy, { width: width * 0.42, lineBreak: false });
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(8.5).text(String(value ?? '—'), x + width * 0.42, cy, {
      width: width * 0.58,
      align: 'right',
    });
    cy += 15;
  }
  return cy;
}

function drawFooter(doc, settings) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const bottom = doc.page.height - 42;
    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    doc.moveTo(left, bottom - 10).lineTo(right, bottom - 10).strokeColor(COLORS.line).lineWidth(0.8).stroke();
    const line = `${settings.company_name || 'MemberHub'}  |  ${settings.company_email || ''}  |  This is a computer-generated document and does not require a signature.`;
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7.5).text(line, left, bottom, { width: right - left, align: 'center' });
  }
}

function ensureSpace(doc, needed, settings) {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom - 30) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
}

/**
 * Build an invoice PDF.
 * @param {object} invoice invoice detail (with joined customer, subscription and plan fields)
 * @param {object} settings company settings map
 * @param {Array} payments payments recorded against the invoice's subscription
 */
async function generateInvoicePdf(invoice, settings, payments = []) {
  const { doc, done } = createDocument(`Invoice ${invoice.invoice_no}`);
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const contentWidth = right - left;

  let y = drawHeader(doc, settings, 'INVOICE');
  drawStatusPill(doc, invoice.status, right, y - 2);
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(11).text(`Invoice ${invoice.invoice_no}`, left, y, { width: contentWidth - 110 });
  y += 26;

  const colWidth = (contentWidth - 24) / 2;
  const leftY = y;
  let ly = drawSectionTitle(doc, 'Billed To', left, y, colWidth);
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(10.5).text(invoice.customer_name || 'Customer', left, ly, { width: colWidth });
  ly += 16;
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(9);
  if (invoice.customer_email) {
    doc.text(invoice.customer_email, left, ly, { width: colWidth });
    ly += 12;
  }
  if (invoice.customer_phone) {
    doc.text(invoice.customer_phone, left, ly, { width: colWidth });
    ly += 12;
  }

  const rx = left + colWidth + 24;
  let ry = drawSectionTitle(doc, 'Invoice Details', rx, leftY, colWidth);
  ry = drawInfoBlock(doc, rx, ry, colWidth, [
    ['Issue Date', formatDate(invoice.issue_date)],
    ['Due Date', formatDate(invoice.due_date)],
    ['Subscription', invoice.subscription_code],
  ]);

  y = Math.max(ly, ry) + 14;

  // Items table
  const tableTop = y;
  doc.rect(left, tableTop, contentWidth, 24).fill(COLORS.primary);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5);
  doc.text('DESCRIPTION', left + 10, tableTop + 8, { width: contentWidth * 0.6 });
  doc.text('AMOUNT', left, tableTop + 8, { width: contentWidth - 10, align: 'right' });
  y = tableTop + 24;

  const items = [
    { title: invoice.description || `${invoice.plan_name || 'Membership'} plan`, sub: `Plan: ${invoice.plan_name || '—'}  |  Invoice type: ${statusLabel(invoice.invoice_type)}` },
  ];
  doc.font('Helvetica-Bold').fontSize(9.5);
  const titleHeight = Math.max(...items.map((item) => doc.heightOfString(item.title, { width: contentWidth * 0.62 })));
  const rowHeight = Math.max(38, titleHeight + 26);

  doc.rect(left, y, contentWidth, rowHeight).fill(COLORS.soft);
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(9.5).text(items[0].title, left + 10, y + 9, { width: contentWidth * 0.6 });
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8).text(items[0].sub, left + 10, y + 9 + titleHeight + 4, { width: contentWidth * 0.62 });
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(10).text(`Rs. ${formatINR(round2(invoice.amount + invoice.discount_amount))}`, left, y + 11, {
    width: contentWidth - 10,
    align: 'right',
  });
  y += rowHeight + 12;

  // Totals
  const totalsX = left + contentWidth * 0.56;
  const totalsW = contentWidth * 0.44;
  const subtotal = round2(invoice.amount + invoice.discount_amount);
  const totalRows = [];
  totalRows.push(['Subtotal', `Rs. ${formatINR(subtotal)}`, false]);
  if (invoice.discount_amount > 0) totalRows.push(['Discount', `- Rs. ${formatINR(invoice.discount_amount)}`, false]);
  totalRows.push(['Total Payable', `Rs. ${formatINR(invoice.amount)}`, true]);
  totalRows.push(['Amount Paid', `Rs. ${formatINR(invoice.amount_paid)}`, false]);
  totalRows.push(['Balance Due', `Rs. ${formatINR(Math.max(0, invoice.amount - invoice.amount_paid))}`, true]);

  for (const [label, value, strong] of totalRows) {
    if (strong) {
      doc.rect(totalsX, y, totalsW, 22).fill(COLORS.soft);
    }
    doc.fillColor(strong ? COLORS.ink : COLORS.muted).font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
    doc.text(label, totalsX + 8, y + 6, { width: totalsW * 0.5 });
    doc.fillColor(COLORS.ink).font('Helvetica-Bold').text(value, totalsX, y + 6, { width: totalsW - 8, align: 'right' });
    y += strong ? 27 : 18;
  }

  if (invoice.notes) {
    ensureSpace(doc, 50, settings);
    y = Math.max(y, doc.y) + 6;
    const notesY = drawSectionTitle(doc, 'Notes', left, Math.max(y, totalRows.length ? y - 4 : y), contentWidth * 0.5);
    doc.fillColor(COLORS.ink).font('Helvetica').fontSize(9).text(invoice.notes, left, notesY, { width: contentWidth * 0.5 });
  }

  // Payments against the subscription
  if (payments.length) {
    ensureSpace(doc, 90 + payments.length * 18, settings);
    const startY = Math.max(doc.y + 20, y + 14);
    doc.y = startY;
    let py = drawSectionTitle(doc, 'Payments Recorded', left, startY, contentWidth);
    doc.rect(left, py, contentWidth, 20).fill(COLORS.soft);
    doc.fillColor(COLORS.muted).font('Helvetica-Bold').fontSize(8);
    doc.text('RECEIPT NO', left + 8, py + 6, { width: contentWidth * 0.28 });
    doc.text('DATE', left + contentWidth * 0.3, py + 6, { width: contentWidth * 0.22 });
    doc.text('METHOD / REFERENCE', left + contentWidth * 0.52, py + 6, { width: contentWidth * 0.28 });
    doc.text('AMOUNT', left, py + 6, { width: contentWidth - 8, align: 'right' });
    py += 20;
    for (const payment of payments) {
      if (py + 20 > doc.page.height - doc.page.margins.bottom - 40) {
        doc.addPage();
        py = doc.page.margins.top;
      }
      doc.fillColor(COLORS.ink).font('Helvetica').fontSize(8.5);
      doc.text(payment.receipt_no, left + 8, py + 5, { width: contentWidth * 0.28 });
      doc.text(formatDate(payment.paid_at), left + contentWidth * 0.3, py + 5, { width: contentWidth * 0.22 });
      doc.text(`${paymentMethodLabel(payment.method)}${payment.reference_no ? ` / ${payment.reference_no}` : ''}`, left + contentWidth * 0.52, py + 5, {
        width: contentWidth * 0.28,
        ellipsis: true,
      });
      doc.text(`Rs. ${formatINR(payment.amount)}`, left, py + 5, { width: contentWidth - 8, align: 'right' });
      py += 18;
      doc.moveTo(left, py).lineTo(right, py).strokeColor(COLORS.line).lineWidth(0.6).stroke();
    }
    doc.y = py + 8;
  }

  drawFooter(doc, settings);
  doc.end();
  return done;
}

/**
 * Build a payment receipt PDF for a single payment.
 */
async function generateReceiptPdf(payment, settings) {
  const { doc, done } = createDocument(`Receipt ${payment.receipt_no}`);
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const contentWidth = right - left;

  let y = drawHeader(doc, settings, 'RECEIPT');
  drawStatusPill(doc, 'paid', right, y - 2);
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(11).text(`Receipt ${payment.receipt_no}`, left, y, { width: contentWidth - 110 });
  y += 28;

  // Amount banner
  doc.roundedRect(left, y, contentWidth, 66, 6).fill(COLORS.soft);
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8.5).text('AMOUNT RECEIVED', left + 16, y + 13, { width: contentWidth - 32, characterSpacing: 0.6 });
  doc.fillColor(COLORS.ink).font('Helvetica-Bold').fontSize(24).text(`Rs. ${formatINR(payment.amount)}`, left + 16, y + 26, { width: contentWidth - 32 });
  doc.fillColor(COLORS.muted).font('Helvetica-Oblique').fontSize(8.5).text(amountInWords(payment.amount), left + 16, y + 53, { width: contentWidth - 32 });
  y += 84;

  const colWidth = (contentWidth - 24) / 2;
  const topY = y;
  let ly = drawSectionTitle(doc, 'Received From', left, topY, colWidth);
  ly = drawInfoBlock(doc, left, ly, colWidth, [
    ['Customer', payment.customer_name || 'Customer'],
    ['Email', payment.customer_email || '—'],
    ['Phone', payment.customer_phone || '—'],
  ]);

  let ry = drawSectionTitle(doc, 'Payment Details', left + colWidth + 24, topY, colWidth);
  ry = drawInfoBlock(doc, left + colWidth + 24, ry, colWidth, [
    ['Receipt No', payment.receipt_no],
    ['Payment Code', payment.payment_code],
    ['Received On', formatDateTime(payment.paid_at)],
    ['Payment Method', paymentMethodLabel(payment.method)],
    ['Reference No', payment.reference_no || '—'],
    ['Recorded By', payment.recorded_by_name || 'Administrator'],
  ]);
  y = Math.max(ly, ry) + 14;

  doc.moveTo(left, y).lineTo(right, y).strokeColor(COLORS.line).lineWidth(0.8).stroke();
  y += 14;

  let sy = drawSectionTitle(doc, 'Applied Against', left, y, contentWidth);
  sy = drawInfoBlock(doc, left, sy, contentWidth, [
    ['Invoice No', payment.invoice_no || '—'],
    ['Subscription', payment.subscription_code || '—'],
    ['Membership Plan', payment.plan_name || '—'],
    ['Invoice Status', statusLabel(payment.invoice_status)],
    ['Invoice Total', `Rs. ${formatINR(payment.invoice_amount ?? 0)}`],
    ['Invoice Amount Paid', `Rs. ${formatINR(payment.invoice_amount_paid ?? 0)}`],
    ['Invoice Balance', `Rs. ${formatINR(payment.invoice_balance ?? 0)}`],
  ]);
  y = sy + 8;

  if (payment.notes) {
    y = drawSectionTitle(doc, 'Notes', left, y, contentWidth);
    doc.fillColor(COLORS.ink).font('Helvetica').fontSize(9).text(payment.notes, left, y, { width: contentWidth });
  }

  drawFooter(doc, settings);
  doc.end();
  return done;
}

module.exports = { generateInvoicePdf, generateReceiptPdf, amountInWords, formatDate, formatDateTime };
