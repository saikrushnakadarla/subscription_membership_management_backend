const { z, paginationFields, optionalText, optionalNumber, nullableNumber, emptyToUndefined, dateTimeField } = require('./common');

const codeField = z
  .string({ required_error: 'Coupon code is required' })
  .trim()
  .min(3, 'Coupon code must be at least 3 characters')
  .max(40, 'Coupon code must be at most 40 characters')
  .regex(/^[A-Za-z0-9_-]+$/, 'Coupon code can contain only letters, numbers, hyphens and underscores');

const couponShape = {
  code: codeField,
  description: optionalText(255, 'Description'),
  discount_type: z.enum(['percent', 'fixed'], { errorMap: () => ({ message: 'Discount type must be percent or fixed' }) }),
  discount_value: z.coerce.number({ invalid_type_error: 'Discount value must be a number' }).positive('Discount value must be greater than zero').max(99999999, 'Discount value is too large'),
  max_discount_amount: nullableNumber(z.coerce.number().positive('Maximum discount must be greater than zero').max(99999999)),
  min_order_amount: z.coerce.number().min(0, 'Minimum order amount cannot be negative').max(99999999).optional().default(0),
  valid_from: dateTimeField('Valid from'),
  valid_until: dateTimeField('Valid until'),
  usage_limit: nullableNumber(z.coerce.number().int('Usage limit must be a whole number').positive('Usage limit must be at least 1').max(1000000)),
  status: z.enum(['active', 'inactive']).optional().default('active'),
};

function refineCoupon(schema) {
  return schema
    .refine((data) => data.discount_type !== 'percent' || data.discount_value <= 100, {
      message: 'Percentage discount cannot exceed 100',
      path: ['discount_value'],
    })
    .refine(
      (data) =>
        !data.valid_from ||
        !data.valid_until ||
        new Date(String(data.valid_until).replace(' ', 'T')) > new Date(String(data.valid_from).replace(' ', 'T')),
      { message: 'Valid until must be after valid from', path: ['valid_until'] }
    );
}

const createCouponSchema = refineCoupon(z.object(couponShape));

const updateCouponSchema = refineCoupon(
  z.object({
    code: codeField.optional(),
    description: optionalText(255, 'Description'),
    discount_type: couponShape.discount_type.optional(),
    discount_value: couponShape.discount_value.optional(),
    max_discount_amount: couponShape.max_discount_amount,
    min_order_amount: z.coerce.number().min(0, 'Minimum order amount cannot be negative').max(99999999).optional(),
    valid_from: dateTimeField('Valid from').optional(),
    valid_until: dateTimeField('Valid until').optional(),
    usage_limit: couponShape.usage_limit,
    status: z.enum(['active', 'inactive']).optional(),
  })
);

const listCouponsQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.preprocess(emptyToUndefined, z.enum(['active', 'inactive']).optional()),
});

const validateCouponSchema = z.object({
  code: z.string({ required_error: 'Enter a coupon code' }).trim().min(1, 'Enter a coupon code').max(40),
  plan_id: z.coerce.number({ required_error: 'Plan is required' }).int().positive(),
});

const statusSchema = z.object({ status: z.enum(['active', 'inactive']) });

module.exports = { createCouponSchema, updateCouponSchema, listCouponsQuery, validateCouponSchema, statusSchema };
