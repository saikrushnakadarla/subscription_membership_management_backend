const { z, paginationFields, optionalText, optionalNumber, emailField, passwordField, nameField, phoneField, emptyToUndefined } = require('./common');

const listStaffQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.preprocess(emptyToUndefined, z.enum(['active', 'inactive']).optional()),
  role_id: optionalNumber(z.coerce.number().int().positive()),
});

const createStaffSchema = z.object({
  name: nameField,
  email: emailField,
  phone: phoneField,
  role_id: z.coerce.number({ required_error: 'Please select a role' }).int().positive('Please select a role'),
  password: passwordField,
  status: z.enum(['active', 'inactive']).optional().default('active'),
});

const updateStaffSchema = z.object({
  name: nameField.optional(),
  email: emailField.optional(),
  phone: phoneField,
  role_id: z.coerce.number().int().positive().optional(),
  password: z.preprocess((value) => (value === '' || value === null || value === undefined ? undefined : value), passwordField.optional()),
  status: z.enum(['active', 'inactive']).optional(),
});

const staffStatusSchema = z.object({ status: z.enum(['active', 'inactive']) });

const permissionIds = z.array(z.coerce.number().int().positive()).max(100).optional();

const createRoleSchema = z.object({
  name: z.string({ required_error: 'Role name is required' }).trim().min(2, 'Role name must be at least 2 characters').max(40, 'Role name must be at most 40 characters'),
  description: optionalText(255, 'Description'),
  permission_ids: permissionIds.default([]),
});

const updateRoleSchema = z.object({
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(40, 'Role name must be at most 40 characters').optional(),
  description: optionalText(255, 'Description'),
  permission_ids: permissionIds,
});

module.exports = { listStaffQuery, createStaffSchema, updateStaffSchema, staffStatusSchema, createRoleSchema, updateRoleSchema };
