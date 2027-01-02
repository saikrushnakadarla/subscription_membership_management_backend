const { z, paginationFields, optionalText, optionalNumber, emptyToUndefined, optionalDateStr } = require('./common');

const PAYMENT_METHOD_VALUES = ['cash', 'upi', 'bank_transfer', 'card'];

const createPaymentSchema = z.object({
  subscription_id: z.coerce.number({ required_error: 'Please select a subscription' }).int().positive('Please select a subscription'),
  invoice_id: optionalNumber(z.coerce.number().int().positive()),
  amount: z.coerce
    .number({ invalid_type_error: 'Amount must be a number' })
    .positive('Amount must be greater than zero')
    .max(99999999, 'Amount is too large')
    .refine((value) => Math.round(value * 100) === Number((value * 100).toFixed(6)), 'Amount can have at most two decimal places'),
  method: z.enum(PAYMENT_METHOD_VALUES, { errorMap: () => ({ message: 'Select a valid payment method' }) }),
  reference_no: optionalText(100, 'Reference number'),
  paid_at: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .max(40)
      .refine((value) => !Number.isNaN(new Date(value.length === 10 ? `${value}T00:00:00` : value).getTime()), 'Payment date is invalid')
      .optional()
  ),
  notes: optionalText(500, 'Notes'),
});

const listPaymentsQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  method: z.preprocess(emptyToUndefined, z.enum(PAYMENT_METHOD_VALUES).optional()),
  from: optionalDateStr,
  to: optionalDateStr,
  subscription_id: optionalNumber(z.coerce.number().int().positive()),
  customer_id: optionalNumber(z.coerce.number().int().positive()),
});

const listInvoicesQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.preprocess(emptyToUndefined, z.enum(['unpaid', 'partially_paid', 'paid', 'cancelled']).optional()),
  from: optionalDateStr,
  to: optionalDateStr,
  subscription_id: optionalNumber(z.coerce.number().int().positive()),
  customer_id: optionalNumber(z.coerce.number().int().positive()),
});

module.exports = { PAYMENT_METHOD_VALUES, createPaymentSchema, listPaymentsQuery, listInvoicesQuery };
