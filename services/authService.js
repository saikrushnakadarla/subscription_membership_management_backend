const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { pool, withTransaction } = require('../config/db');
const userModel = require('../models/userModel');
const roleModel = require('../models/roleModel');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

async function buildAuthResponse(userId, executor = pool) {
  const user = await userModel.findById(executor, userId);
  if (!user) throw new AppError(401, 'Account no longer exists.');
  const permissions = await userModel.getPermissions(executor, user.role_id);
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
  if (await userModel.emailExists(pool, email)) {
    throw new AppError(409, 'An account with this email address already exists.');
  }
  const role = await roleModel.findByName(pool, 'customer');
  if (!role) throw new AppError(500, 'Customer role is not configured.');

  const passwordHash = await bcrypt.hash(data.password, env.bcryptRounds);
  const userId = await withTransaction(async (conn) => {
    const id = await userModel.create(conn, {
      role_id: role.id,
      name: String(data.name).trim(),
      email,
      phone: data.phone ? String(data.phone).trim() : null,
      password_hash: passwordHash,
      status: 'active',
    });
    await auditService.record(conn, { id, name: data.name, role: 'customer', ip: actorInfo.ip }, {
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
  const user = await userModel.findWithPasswordByEmail(pool, normalizeEmail(email));
  // Compare against a dummy hash when the user does not exist to reduce timing leaks.
  const hash = user ? user.password_hash : '$2b$10$CwTycUXWue0Thq9StjUM0uJ8DPLKXt1FYlwYpQW2G3cAxV0dY5f8u';
  const matches = await bcrypt.compare(String(password || ''), hash);
  if (!user || !matches) throw new AppError(401, 'Invalid email or password.');
  if (user.status !== 'active') throw new AppError(403, 'Your account has been deactivated. Please contact an administrator.');
  await userModel.touchLastLogin(pool, user.id);
  return buildAuthResponse(user.id);
}

async function getMe(userId) {
  return buildAuthResponse(userId);
}

async function updateProfile(userId, data, actor) {
  return withTransaction(async (conn) => {
    const user = await userModel.findById(conn, userId);
    if (!user) throw new AppError(404, 'Account not found.');
    const fields = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new AppError(422, 'Name is required.');
      fields.name = name;
    }
    if (data.phone !== undefined) fields.phone = data.phone ? String(data.phone).trim() : null;
    await userModel.update(conn, userId, fields);
    await auditService.record(conn, actor, {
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
    const user = await userModel.findWithPasswordById(conn, userId);
    if (!user) throw new AppError(404, 'Account not found.');
    const matches = await bcrypt.compare(String(current_password), user.password_hash);
    if (!matches) throw new AppError(422, 'Your current password is incorrect.');
    if (await bcrypt.compare(String(new_password), user.password_hash)) {
      throw new AppError(422, 'The new password must be different from your current password.');
    }
    const hash = await bcrypt.hash(new_password, env.bcryptRounds);
    await userModel.updatePassword(conn, userId, hash);
    await auditService.record(conn, actor, {
      action: 'profile.password_changed',
      entityType: 'user',
      entityId: userId,
      description: `${user.name} changed their password`,
    });
    return { changed: true };
  });
}

module.exports = { normalizeEmail, register, login, getMe, updateProfile, changePassword };
