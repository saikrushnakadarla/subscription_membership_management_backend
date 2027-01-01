const { z, paginationFields, optionalText } = require('./common');

const planFields = {
  name: z.string({ required_error: 'Plan name is required' }).trim().min(2, 'Plan name must be at least 2 characters').max(120, 'Plan name must be at most 120 characters'),
  description: z.preprocess((value) => (value === '' ? null : value), z.string().trim().max(2000, 'Description must be at most 2000 characters').nullable().optional()),
  price: z.coerce.number({ invalid_type_error: 'Price must be a number' }).min(0, 'Price cannot be negative').max(99999999, 'Price is too large'),
  duration_value: z.coerce.number({ invalid_type_error: 'Duration must be a number' }).int('Duration must be a whole number').min(1, 'Duration must be at least 1').max(3650, 'Duration is too long'),
  duration_unit: z.enum(['days', 'months', 'years'], { errorMap: () => ({ message: 'Duration unit must be days, months or years' }) }),
  status: z.enum(['active', 'inactive']).optional(),
  features: z
    .array(z.string().trim().min(1, 'Feature cannot be empty').max(255, 'Feature must be at most 255 characters'))
    .max(30, 'A plan can have at most 30 features')
    .optional(),
};

const createPlanSchema = z.object({
  ...planFields,
  features: planFields.features.default([]),
});

const updatePlanSchema = z.object({
  name: planFields.name.optional(),
  description: planFields.description,
  price: planFields.price.optional(),
  duration_value: planFields.duration_value.optional(),
  duration_unit: planFields.duration_unit.optional(),
  status: planFields.status,
  features: planFields.features,
});

const listPlansQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.enum(['active', 'inactive']).optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc']).optional(),
});

const publicPlansQuery = z.object({ search: optionalText(100, 'Search') });

const statusSchema = z.object({ status: z.enum(['active', 'inactive']) });

module.exports = { createPlanSchema, updatePlanSchema, listPlansQuery, publicPlansQuery, statusSchema };
