const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { pool, exec, execOne, withTransaction } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  validate,
  authenticate,
  getActor,
  buildUpdate,
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const { findRoleByName } = require('./roleRoutes');
const v = require('../validations/authValidation');

/* ------------------------------------------------------------------ */
/* Account data access                                                 */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT u.id, u.role_id, r.name AS role, u.name, u.email, u.phone, u.status,
         u.last_login_at, u.created_at, u.updated_at
  FROM users u
  JOIN roles r ON r.id = u.role_id`;

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

async function findUserById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE u.id = ? LIMIT 1`, [id]);
}

async function findWithPasswordByEmail(executor, email) {
  return execOne(
    executor,
    'SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = ? LIMIT 1',
    [email]
  );
}

async function findWithPasswordById(executor, id) {
  return execOne(executor, 'SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
}

async function getPermissions(executor, roleId) {
  const rows = await exec(
    executor,
    `SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? ORDER BY p.name`,
    [roleId]
  );
  return rows.map((r) => r.name);
}

async function createUserRow(executor, data) {
  const [result] = await executor.execute(
    'INSERT INTO users (role_id, name, email, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, ?)',
    [data.role_id, data.name, data.email, data.phone || null, data.password_hash, data.status || 'active']
  );
  return result.insertId;
}

async function updateUserRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE users SET ${clause} WHERE id = ?`, [...values, id]);
}

async function updatePassword(executor, id, passwordHash) {
  await executor.execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
}

async function touchLastLogin(executor, id) {
  await executor.execute('UPDATE users SET last_login_at = NOW() WHERE id = ?', [id]);
}

async function emailExists(executor, email) {
  const rows = await exec(executor, 'SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  return rows.length > 0;
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

async function buildAuthResponse(userId, executor = pool) {
  const user = await findUserById(executor, userId);
  if (!user) throw new AppError(401, 'Account no longer exists.');
  const permissions = await getPermissions(executor, user.role_id);
  const token = jwt.sign({ sub: user.id, role: user.role }, env.jwtSecret, { expiresIn: env.jwtExpiresIn });
  return {
    token,
    expires_in: env.jwtExpiresIn,
    user: { ...user, permissions },
  };
}

/** Customer self-registration (always creates a "customer" role account). */
async function register(data, actorInfo = {}) {
  const email = normalizeEmail(data.email);
  if (await emailExists(pool, email)) {
    throw new AppError(409, 'An account with this email address already exists.');
  }
  const role = await findRoleByName(pool, 'customer');
  if (!role) throw new AppError(500, 'Customer role is not configured.');

  const passwordHash = await bcrypt.hash(data.password, env.bcryptRounds);
  const userId = await withTransaction(async (conn) => {
    const id = await createUserRow(conn, {
      role_id: role.id,
      name: String(data.name).trim(),
      email,
      phone: data.phone ? String(data.phone).trim() : null,
      password_hash: passwordHash,
      status: 'active',
    });
    await recordAudit(conn, { id, name: data.name, role: 'customer', ip: actorInfo.ip }, {
      action: 'auth.registered',
      entityType: 'user',
      entityId: id,
      description: `Customer account registered for ${email}`,
    });
    return id;
  });
  return buildAuthResponse(userId);
}

async function login({ email, password }, actorInfo = {}) {
  const user = await findWithPasswordByEmail(pool, normalizeEmail(email));
  // Compare against a dummy hash when the user does not exist to reduce timing leaks.
  const hash = user ? user.password_hash : '$2b$10$CwTycUXWue0Thq9StjUM0uJ8DPLKXt1FYlwYpQW2G3cAxV0dY5f8u';
  const matches = await bcrypt.compare(String(password || ''), hash);
  if (!user || !matches) throw new AppError(401, 'Invalid email or password.');
  if (user.status !== 'active') throw new AppError(403, 'Your account has been deactivated. Please contact an administrator.');
  await touchLastLogin(pool, user.id);
  return buildAuthResponse(user.id);
}

async function getMe(userId) {
  return buildAuthResponse(userId);
}

async function updateProfile(userId, data, actor) {
  return withTransaction(async (conn) => {
    const user = await findUserById(conn, userId);
    if (!user) throw new AppError(404, 'Account not found.');
    const fields = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new AppError(422, 'Name is required.');
      fields.name = name;
    }
    if (data.phone !== undefined) fields.phone = data.phone ? String(data.phone).trim() : null;
    await updateUserRow(conn, userId, fields);
    await recordAudit(conn, actor, {
      action: 'profile.updated',
      entityType: 'user',
      entityId: userId,
      description: `${user.name} updated their profile`,
      newValues: fields,
    });
    return buildAuthResponse(userId, conn);
  });
}

async function changePassword(userId, { current_password, new_password }, actor) {
  return withTransaction(async (conn) => {
    const user = await findWithPasswordById(conn, userId);
    if (!user) throw new AppError(404, 'Account not found.');
    const matches = await bcrypt.compare(String(current_password), user.password_hash);
    if (!matches) throw new AppError(422, 'Your current password is incorrect.');
    if (await bcrypt.compare(String(new_password), user.password_hash)) {
      throw new AppError(422, 'The new password must be different from your current password.');
    }
    const hash = await bcrypt.hash(new_password, env.bcryptRounds);
    await updatePassword(conn, userId, hash);
    await recordAudit(conn, actor, {
      action: 'profile.password_changed',
      entityType: 'user',
      entityId: userId,
      description: `${user.name} changed their password`,
    });
    return { changed: true };
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const registerHandler = asyncHandler(async (req, res) => {
  const data = await register(req.body, { ip: req.ip });
  return sendSuccess(res, data, 'Account created successfully.', 201);
});

const loginHandler = asyncHandler(async (req, res) => {
  const data = await login(req.body, { ip: req.ip });
  return sendSuccess(res, data, 'Signed in successfully.');
});

const meHandler = asyncHandler(async (req, res) => sendSuccess(res, await getMe(req.user.id)));

const updateProfileHandler = asyncHandler(async (req, res) => {
  const data = await updateProfile(req.user.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Profile updated successfully.');
});

const changePasswordHandler = asyncHandler(async (req, res) => {
  const data = await changePassword(req.user.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Password changed successfully.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

/**
 * @openapi
 * /auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Register a customer account
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password]
 *             properties:
 *               name: { type: string, example: Priya Sharma }
 *               email: { type: string, format: email, example: priya@example.com }
 *               phone: { type: string, example: '+91 98765 43210' }
 *               password: { type: string, format: password, example: 'Secret@123' }
 *               confirm_password: { type: string, format: password }
 *     responses:
 *       201:
 *         description: Account created; returns JWT and user
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/AuthResponse' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.post('/register', validate({ body: v.registerSchema }), registerHandler);

/**
 * @openapi
 * /auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Sign in (admin, staff and customers use the same endpoint)
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string, format: email }
 *               password: { type: string, format: password }
 *     responses:
 *       200:
 *         description: Signed in
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { $ref: '#/components/schemas/AuthResponse' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.post('/login', validate({ body: v.loginSchema }), loginHandler);

/**
 * @openapi
 * /auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Get the signed-in user with role and permissions
 *     responses:
 *       200:
 *         description: Current user
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { $ref: '#/components/schemas/AuthResponse' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.get('/me', authenticate, meHandler);

/**
 * @openapi
 * /auth/profile:
 *   put:
 *     tags: [Auth]
 *     summary: Update own name and phone number
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string }
 *               phone: { type: string, nullable: true }
 *     responses:
 *       200:
 *         description: Updated profile and refreshed token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { $ref: '#/components/schemas/AuthResponse' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.put('/profile', authenticate, validate({ body: v.updateProfileSchema }), updateProfileHandler);

/**
 * @openapi
 * /auth/password:
 *   put:
 *     tags: [Auth]
 *     summary: Change own password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [current_password, new_password]
 *             properties:
 *               current_password: { type: string, format: password }
 *               new_password: { type: string, format: password, description: At least 8 characters with a letter and a number }
 *     responses:
 *       200: { description: Password changed }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.put('/password', authenticate, validate({ body: v.changePasswordSchema }), changePasswordHandler);

module.exports = { router, normalizeEmail, buildAuthResponse, register, login, getMe, updateProfile, changePassword };
