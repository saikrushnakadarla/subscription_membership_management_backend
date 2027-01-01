const PAYMENT_METHODS = {
  cash: 'Cash',
  upi: 'UPI',
  bank_transfer: 'Bank Transfer',
  card: 'Card',
};

const REQUEST_TYPES = {
  renewal: 'Renewal',
  upgrade: 'Upgrade',
  downgrade: 'Downgrade',
  cancellation: 'Cancellation',
};

const SUBSCRIPTION_STATUSES = ['pending', 'active', 'expired', 'cancelled'];
const PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid'];
const INVOICE_STATUSES = ['unpaid', 'partially_paid', 'paid', 'cancelled'];

const paymentMethodLabel = (method) => PAYMENT_METHODS[method] || method;
const requestTypeLabel = (type) => REQUEST_TYPES[type] || type;

function statusLabel(status) {
  return String(status || '')
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

module.exports = {
  PAYMENT_METHODS,
  REQUEST_TYPES,
  SUBSCRIPTION_STATUSES,
  PAYMENT_STATUSES,
  INVOICE_STATUSES,
  paymentMethodLabel,
  requestTypeLabel,
  statusLabel,
};
