const { z, paginationFields, optionalText, emailField, passwordField, nameField, phoneField } = require('./common');

const listCustomersQuery = z.object({
  ...paginationFields,
  search: optionalText(100, 'Search'),
  status: z.enum(['active', 'inactive']).optional(),
});

const createCustomerSchema = z.object({
  name: nameField,
  email: emailField,
  phone: phoneField,
  password: passwordField,
  status: z.enum(['active', 'inactive']).optional().default('active'),
});

const updateCustomerSchema = z.object({
  name: nameField.optional(),
  email: emailField.optional(),
  phone: phoneField,
  status: z.enum(['active', 'inactive']).optional(),
  password: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? undefined : value),
    passwordField.optional()
  ),
});

const customerStatusSchema = z.object({ status: z.enum(['active', 'inactive']) });

module.exports = { listCustomersQuery, createCustomerSchema, updateCustomerSchema, customerStatusSchema };
