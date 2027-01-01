const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');

const env = require('./config/env');
const swaggerSpec = require('./config/swagger');
const apiRoutes = require('./routes');
const { notFoundHandler, errorHandler } = require('./middleware/error');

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
