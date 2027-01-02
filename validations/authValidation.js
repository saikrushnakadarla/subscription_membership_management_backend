const { z, emailField, passwordField, nameField, phoneField } = require('./common');

const registerSchema = z
  .object({
    name: nameField,
    email: emailField,
    phone: phoneField,
    password: passwordField,
    confirm_password: z.string().optional(),
  })
  .refine((data) => !data.confirm_password || data.confirm_password === data.password, {
    message: 'Passwords do not match',
    path: ['confirm_password'],
  });

const loginSchema = z.object({
  email: emailField,
  password: z.string({ required_error: 'Password is required' }).min(1, 'Password is required').max(72),
});

const updateProfileSchema = z.object({
  name: nameField,
  phone: phoneField,
});

const changePasswordSchema = z
  .object({
    current_password: z.string({ required_error: 'Current password is required' }).min(1, 'Current password is required').max(72),
    new_password: passwordField,
  })
  .refine((data) => data.current_password !== data.new_password, {
    message: 'The new password must be different from your current password',
    path: ['new_password'],
  });

module.exports = { registerSchema, loginSchema, updateProfileSchema, changePasswordSchema };
