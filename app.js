const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');

const env = require('./config/env');
const swaggerSpec = require('./config/swagger');
const apiRoutes = require('./routes');
const { AppError } = require('./config/core');

/* ------------------------------------------------------------------ */
/* Error handling                                                      */
/* ------------------------------------------------------------------ */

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

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
  })
);

const allowedOrigins = String(env.clientUrl)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

if (!env.isTest) {
  app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
}

// Rate limiting is disabled under tests so the suite is deterministic.
if (!env.isTest) {
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 1000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests. Please try again shortly.', code: 'RATE_LIMITED' },
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { success: false, message: 'Too many failed sign-in attempts. Please try again in a few minutes.', code: 'RATE_LIMITED' },
  });

  app.use('/api', apiLimiter);
  app.use('/api/auth/login', loginLimiter);
}

/* ---------------- API documentation (Swagger UI) ---------------- */
app.get('/api/docs.json', (req, res) => res.json(swaggerSpec));
app.use(
  '/api/docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customSiteTitle: 'MemberHub API Docs',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'none' },
  })
);

/* ---------------- API routes ---------------- */
app.use('/api', apiRoutes);

app.get('/', (req, res) => {
  res.json({
    success: true,
    data: {
      name: `${env.appName} API`,
      version: '1.0.0',
      docs: '/api/docs',
      health: '/api/health',
    },
  });
});

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
