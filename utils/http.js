/** Wrap async route handlers so rejected promises reach the error middleware. */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/** Standard success envelope. */
function sendSuccess(res, data, message = undefined, status = 200, meta = undefined) {
  const payload = { success: true, data };
  if (message) payload.message = message;
  if (meta) payload.meta = meta;
  return res.status(status).json(payload);
}

/** Parse pagination query values with sensible bounds. */
function getPagination(query, defaultLimit = 10, maxLimit = 100) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

function buildMeta(total, page, limit) {
  return {
    total: Number(total) || 0,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil((Number(total) || 0) / limit)),
  };
}

/** Extract the acting user info used by audit logging. */
function getActor(req) {
  return {
    id: req.user ? req.user.id : null,
    name: req.user ? req.user.name : 'System',
    role: req.user ? req.user.role : 'system',
    ip: req.ip || null,
  };
}

module.exports = { asyncHandler, sendSuccess, getPagination, buildMeta, getActor };
