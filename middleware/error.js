const env = require('../config/env');
const AppError = require('../utils/AppError');

function notFoundHandler(req, res, next) {
  next(new AppError(404, `Route ${req.method} ${req.originalUrl} was not found.`, { code: 'ROUTE_NOT_FOUND' }));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let status = err.statusCode || err.status || 500;
  let message = err.message || 'Something went wrong. Please try again.';
  let code = err.code && typeof err.code === 'string' && err.code === err.code.toUpperCase() ? err.code : null;
  let errors = err.errors || null;

  if (err.name === 'ZodError') {
    status = 422;
    message = 'Please correct the highlighted fields.';
    code = 'VALIDATION_ERROR';
    errors = (err.issues || []).map((issue) => ({ field: issue.path.join('.') || 'form', message: issue.message }));
  } else if (err.type === 'entity.parse.failed') {
    status = 400;
    message = 'Malformed JSON in request body.';
    code = 'INVALID_JSON';
  } else if (err.code === 'ER_DUP_ENTRY') {
    status = 409;
    code = 'DUPLICATE_ENTRY';
    message = 'A record with the same unique value already exists.';
  } else if (err.code === 'ER_NO_REFERENCED_ROW_2' || err.code === 'ER_ROW_IS_REFERENCED_2') {
    status = 409;
    code = 'REFERENCE_CONFLICT';
    message = 'This action conflicts with related records.';
  } else if (err.code === 'ER_DATA_TOO_LONG') {
    status = 422;
    code = 'VALIDATION_ERROR';
    message = 'One of the submitted values is too long.';
  } else if (err.code === 'ER_TRUNCATED_WRONG_VALUE' || err.code === 'ER_WRONG_VALUE' || err.code === 'WARN_DATA_TRUNCATED') {
    status = 422;
    code = 'VALIDATION_ERROR';
    message = 'One of the submitted values has an invalid format.';
  } else if (err.code === 'ECONNREFUSED' || err.code === 'PROTOCOL_CONNECTION_LOST') {
    status = 503;
    code = 'DATABASE_UNAVAILABLE';
    message = 'The database is temporarily unavailable. Please try again shortly.';
  }

  if (status >= 500) {
    // eslint-disable-next-line no-console
    console.error('[server-error]', err);
    if (env.nodeEnv === 'production') {
      message = 'An unexpected server error occurred. Please try again.';
      code = 'INTERNAL_ERROR';
      errors = null;
    }
  }

  const payload = { success: false, message };
  if (code) payload.code = code;
  if (errors) payload.errors = errors;
  return res.status(status).json(payload);
}

module.exports = { notFoundHandler, errorHandler };
