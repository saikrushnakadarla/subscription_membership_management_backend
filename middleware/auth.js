const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { pool } = require('../config/db');
const userModel = require('../models/userModel');
const AppError = require('../utils/AppError');
const { asyncHandler } = require('../utils/http');

/**
 * Verify the Bearer JWT, reload the user, role and permissions from the
 * database (so role/status changes take effect immediately) and attach
 * `req.user`.
 */
const authenticate = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    throw new AppError(401, 'Authentication required. Please sign in to continue.');
  }
  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret);
  } catch (err) {
    throw new AppError(401, err.name === 'TokenExpiredError' ? 'Your session has expired. Please sign in again.' : 'Invalid authentication token.');
  }
  const user = await userModel.findById(pool, payload.sub);
  if (!user) throw new AppError(401, 'Your account no longer exists.');
  if (user.status !== 'active') throw new AppError(403, 'Your account has been deactivated. Please contact an administrator.');
  const permissions = await userModel.getPermissions(pool, user.role_id);
  req.user = {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role_id: user.role_id,
    role: user.role,
    permissions,
  };
  next();
});

module.exports = { authenticate };
