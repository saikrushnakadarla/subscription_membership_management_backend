const { z, paginationFields, optionalText, optionalDateStr, emptyToUndefined } = require('./common');

const notificationsQuery = z.object({
  ...paginationFields,
  unread_only: z.preprocess(emptyToUndefined, z.enum(['true', 'false', '1', '0']).optional()),
});

const auditLogsQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  action: optionalText(80, 'Action'),
  from: optionalDateStr,
  to: optionalDateStr,
});

const reportQuery = z.object({
  from: optionalDateStr,
  to: optionalDateStr,
});

const settingsUpdateSchema = z.object({
  company_name: z.string().trim().min(2, 'Company name must be at least 2 characters').max(150).optional(),
  company_email: z.string().trim().max(190).optional(),
  company_phone: z.string().trim().max(30).optional(),
  company_address: z.string().trim().max(500).optional(),
  currency_code: z.string().trim().max(3).optional(),
  invoice_due_days: z.coerce.number().int().min(0).max(90).optional(),
  renewal_reminder_days: z.coerce.number().int().min(1).max(90).optional(),
  activation_mode: z.enum(['on_approval', 'on_full_payment', 'manual']).optional(),
  invoice_prefix: z.string().trim().max(6).optional(),
  receipt_prefix: z.string().trim().max(6).optional(),
  payment_prefix: z.string().trim().max(6).optional(),
  subscription_prefix: z.string().trim().max(6).optional(),
});

const emptyQuery = z.object({});

module.exports = { notificationsQuery, auditLogsQuery, reportQuery, settingsUpdateSchema, emptyQuery };
