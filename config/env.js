const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const isTest = nodeEnv === 'test';

const env = {
  nodeEnv,
  isTest,
  port: Number(process.env.PORT || 5000),
  appName: process.env.APP_NAME || 'MemberHub',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:3000',
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    // A single database (DB_NAME) is used for every environment, tests included.
    name: process.env.DB_NAME || 'subscription-membership-management',
  },
  jwtSecret: process.env.JWT_SECRET || 'change-me-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS || 10),
  seed: {
    adminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@memberhub.local',
    adminPassword: process.env.SEED_ADMIN_PASSWORD || 'Admin@12345',
    adminName: process.env.SEED_ADMIN_NAME || 'System Administrator',
  },
  schedulerEnabled: !isTest && process.env.DISABLE_SCHEDULER !== 'true',
};

if (!isTest && env.nodeEnv === 'production' && env.jwtSecret === 'change-me-in-production') {
  throw new Error('JWT_SECRET must be configured in production');
}

module.exports = env;
