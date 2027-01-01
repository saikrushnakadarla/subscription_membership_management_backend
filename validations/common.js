const { z } = require('zod');

const idParam = z.object({ id: z.coerce.number().int().positive('Invalid identifier') });

const paginationFields = {
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
};

/** Treat empty strings / nulls as "not provided" for optional inputs. */
const emptyToUndefined = (value) => (value === '' || value === null ? undefined : value);

const optionalText = (max, label = 'Value') =>
  z.preprocess(emptyToUndefined, z.string().trim().max(max, `${label} must be at most ${max} characters`).optional());

const optionalNumber = (schema) =>
  z.preprocess((value) => (value === '' || value === null || value === undefined ? undefined : value), schema.optional());

const nullableNumber = (schema) =>
  z.preprocess((value) => (value === '' || value === undefined ? null : value), schema.nullable());

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format');
const optionalDateStr = z.preprocess(emptyToUndefined, dateStr.optional());

const emailField = z
  .string({ required_error: 'Email is required' })
  .trim()
  .toLowerCase()
  .min(1, 'Email is required')
  .max(190, 'Email is too long')
  .email('Enter a valid email address');

const passwordField = z
  .string({ required_error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')
  .regex(/[A-Za-z]/, 'Password must contain at least one letter')
  .regex(/\d/, 'Password must contain at least one number');

const nameField = z
  .string({ required_error: 'Name is required' })
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(120, 'Name must be at most 120 characters');

const phoneField = z.preprocess(
  (value) => (value === '' ? null : value),
  z
    .string()
    .trim()
    .regex(/^[0-9+\-\s()]{7,20}$/, 'Enter a valid phone number (7-20 digits)')
    .nullable()
    .optional()
);

/** Validate a date / datetime string input and return it unchanged. */
const dateTimeField = (label = 'Date') =>
  z
    .string({ required_error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(40)
    .refine((value) => !Number.isNaN(new Date(value.replace(' ', 'T')).getTime()), `${label} is not a valid date`);

const statusToggle = z.object({ status: z.enum(['active', 'inactive']) });

module.exports = {
  z,
  idParam,
  paginationFields,
  emptyToUndefined,
  optionalText,
  optionalNumber,
  nullableNumber,
  dateStr,
  optionalDateStr,
  emailField,
  passwordField,
  nameField,
  phoneField,
  dateTimeField,
  statusToggle,
};
