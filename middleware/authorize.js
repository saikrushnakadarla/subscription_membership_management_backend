const AppError = require('../utils/AppError');

/** Require the authenticated user to hold every listed permission. */
const requirePermission = (...required) => (req, res, next) => {
  if (!req.user) return next(new AppError(401, 'Authentication required.'));
  const missing = required.filter((permission) => !req.user.permissions.includes(permission));
  if (missing.length) {
    return next(new AppError(403, 'You do not have permission to perform this action.', { code: 'FORBIDDEN' }));
  }
  return next();
};

/** Require the authenticated user to hold at least one of the listed permissions. */
const requireAnyPermission = (...anyOf) => (req, res, next) => {
  if (!req.user) return next(new AppError(401, 'Authentication required.'));
  const allowed = anyOf.some((permission) => req.user.permissions.includes(permission));
  if (!allowed) {
    return next(new AppError(403, 'You do not have permission to perform this action.', { code: 'FORBIDDEN' }));
  }
  return next();
};

/** Require a specific system role (e.g. "customer" for portal endpoints). */
const requireRole = (roleName) => (req, res, next) => {
  if (!req.user) return next(new AppError(401, 'Authentication required.'));
  if (req.user.role !== roleName) {
    return next(new AppError(403, 'This area is not available for your account type.', { code: 'FORBIDDEN' }));
  }
  return next();
};

module.exports = { requirePermission, requireAnyPermission, requireRole };
