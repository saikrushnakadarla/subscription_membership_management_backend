const { z, paginationFields, optionalText, optionalNumber, emptyToUndefined, dateStr } = require('./common');

const listSubscriptionsQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.enum(['pending', 'active', 'expired', 'cancelled']).optional(),
  payment_status: z.enum(['unpaid', 'partially_paid', 'paid']).optional(),
  plan_id: optionalNumber(z.coerce.number().int().positive()),
  user_id: optionalNumber(z.coerce.number().int().positive()),
});

const createSubscriptionSchema = z.object({
  plan_id: z.coerce.number({ required_error: 'Please select a membership plan' }).int().positive('Please select a membership plan'),
  user_id: optionalNumber(z.coerce.number().int().positive()),
  coupon_code: optionalText(40, 'Coupon code'),
  notes: optionalText(500, 'Notes'),
});

const noteSchema = z.object({ note: optionalText(500, 'Note') });

const rejectSchema = z.object({
  reason: z.string({ required_error: 'Please provide a reason' }).trim().min(3, 'Please provide a reason (at least 3 characters)').max(500, 'Reason must be at most 500 characters'),
});

const changePlanSchema = z.object({
  plan_id: z.coerce.number({ required_error: 'Please select a plan' }).int().positive('Please select a plan'),
  note: optionalText(500, 'Note'),
});

const cancelSchema = z.object({
  reason: z.string({ required_error: 'Please provide a cancellation reason' }).trim().min(3, 'Please provide a reason (at least 3 characters)').max(500, 'Reason must be at most 500 characters'),
});

const renewalRequestBody = z.object({ reason: optionalText(500, 'Reason') });

const planChangeRequestBody = z.object({
  requested_plan_id: z.coerce.number({ required_error: 'Please select a plan' }).int().positive('Please select a plan'),
  reason: optionalText(500, 'Reason'),
});

const cancellationRequestBody = z.object({
  reason: z.string({ required_error: 'Please tell us why you want to cancel' }).trim().min(3, 'Please provide a reason (at least 3 characters)').max(500, 'Reason must be at most 500 characters'),
});

const listRequestsQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  request_type: z.enum(['renewal', 'upgrade', 'downgrade', 'cancellation']).optional(),
  customer_id: optionalNumber(z.coerce.number().int().positive()),
  subscription_id: optionalNumber(z.coerce.number().int().positive()),
});

const reviewRequestSchema = z.object({
  admin_remarks: optionalText(500, 'Remarks'),
});

const renewalTrackingQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  scope: z.preprocess(emptyToUndefined, z.enum(['upcoming', 'expired']).optional()),
  days: optionalNumber(z.coerce.number().int().min(1).max(90)),
});

module.exports = {
  listSubscriptionsQuery,
  createSubscriptionSchema,
  noteSchema,
  rejectSchema,
  changePlanSchema,
  cancelSchema,
  renewalRequestBody,
  planChangeRequestBody,
  cancellationRequestBody,
  listRequestsQuery,
  reviewRequestSchema,
  renewalTrackingQuery,
  dateStr,
};
