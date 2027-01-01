const cron = require('node-cron');

const app = require('./app');
const env = require('./config/env');
const { pool, closePool } = require('./config/db');
const subscriptionService = require('./services/subscriptionService');

let schedulerTask = null;
let server = null;

async function runExpirySweep(trigger) {
  try {
    const result = await subscriptionService.expireOverdueSubscriptions();
    if (result.expired > 0) {
      // eslint-disable-next-line no-console
      console.log(`[scheduler:${trigger}] Expired ${result.expired} subscription(s).`);
    }
    return result;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[scheduler:${trigger}] Expiry sweep failed:`, err.message);
    return null;
  }
}

function startScheduler() {
  if (!env.schedulerEnabled || schedulerTask) return;
  // Every hour on the hour — expires subscriptions whose expiry date has passed.
  schedulerTask = cron.schedule('0 * * * *', () => {
    runExpirySweep('cron');
  });
  // eslint-disable-next-line no-console
  console.log('[scheduler] Expiry scheduler started (hourly).');
}

async function start() {
  try {
    await pool.query('SELECT 1');
    // eslint-disable-next-line no-console
    console.log(`[db] Connected to MySQL database "${env.db.name}" at ${env.db.host}:${env.db.port}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[db] Unable to connect to MySQL at ${env.db.host}:${env.db.port} — ${err.message}`);
    // eslint-disable-next-line no-console
    console.error('[db] Make sure the database server is running, then run "npm run db:setup" if this is a fresh install.');
  }

  // Note: do NOT pass a callback to app.listen(). Express 5 treats that callback
  // as a listener for BOTH 'listening' and 'error', so it would run (logging
  // "listening" and starting the scheduler) even when the port is already in use.
  server = app.listen(env.port);

  server.on('listening', () => {
    // eslint-disable-next-line no-console
    console.log(`[server] ${env.appName} API listening on http://localhost:${env.port}`);
    // eslint-disable-next-line no-console
    console.log(`[server] Swagger docs: http://localhost:${env.port}/api/docs`);
    if (env.schedulerEnabled) {
      // Startup sweep catches anything that expired while the server was down.
      runExpirySweep('startup');
      startScheduler();
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      // eslint-disable-next-line no-console
      console.error(`[server] Port ${env.port} is already in use. Set PORT in .env to a free port.`);
    } else {
      // eslint-disable-next-line no-console
      console.error('[server] Failed to start:', err);
    }
    process.exit(1);
  });
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  // eslint-disable-next-line no-console
  console.log(`\n[server] ${signal} received, shutting down gracefully...`);
  if (schedulerTask) {
    try {
      schedulerTask.stop();
    } catch (err) {
      /* ignore */
    }
  }
  const finish = async () => {
    try {
      await closePool();
    } catch (err) {
      /* ignore */
    }
    process.exit(0);
  };
  if (server) {
    server.close(() => finish());
    // Force exit if connections linger.
    setTimeout(finish, 8000).unref();
  } else {
    await finish();
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
