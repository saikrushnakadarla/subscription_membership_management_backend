const { ZodError } = require('zod');
const AppError = require('../utils/AppError');

const SOURCES = ['params', 'query', 'body'];

/**
 * Validate and coerce request inputs with zod schemas.
 * Usage: validate({ params: idParam, body: createSchema, query: listQuery })
 */
const validate = (schemas) => (req, res, next) => {
  try {
    for (const source of SOURCES) {
      if (!schemas[source]) continue;
      const result = schemas[source].parse(req[source] === undefined ? {} : req[source]);
      Object.defineProperty(req, source, { value: result, writable: true, configurable: true, enumerable: true });
    }
    return next();
  } catch (err) {
    if (err instanceof ZodError) {
      const errors = err.issues.map((issue) => ({
        field: issue.path.join('.') || 'form',
        message: issue.message,
      }));
      return next(new AppError(422, errors[0]?.message || 'Please correct the highlighted fields.', { code: 'VALIDATION_ERROR', errors }));
    }
    return next(err);
  }
};

module.exports = { validate };
