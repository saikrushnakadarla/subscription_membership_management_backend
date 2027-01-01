const router = require('express').Router();
const { pool, exec, withTransaction } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  validate,
  authenticate,
  requirePermission,
  getActor,
} = require('../config/core');
const { record: recordAudit, listAuditLogs } = require('./auditRoutes');
const { settingsUpdateSchema, auditLogsQuery, emptyQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Settings data access                                                */
/* ------------------------------------------------------------------ */

const DEFAULTS = {
  company_name: 'MemberHub',
  company_email: 'billing@memberhub.local',
  company_phone: '',
  company_address: '',
  currency_code: 'INR',
  invoice_due_days: '7',
  renewal_reminder_days: '7',
  activation_mode: 'on_full_payment',
  invoice_prefix: 'INV',
  receipt_prefix: 'RCPT',
  payment_prefix: 'PAY',
  subscription_prefix: 'SUB',
};

const EDITABLE_KEYS = Object.keys(DEFAULTS);
const ACTIVATION_MODES = ['on_approval', 'on_full_payment', 'manual'];

async function setMany(executor, entries, userId = null) {
  for (const [key, value] of Object.entries(entries)) {
    // eslint-disable-next-line no-await-in-loop
    await executor.execute(
      'INSERT INTO settings (`key`, `value`, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), updated_by = VALUES(updated_by)',
      [key, value === null || value === undefined ? null : String(value), userId]
    );
  }
}

async function getRaw(executor = pool) {
  const rows = await exec(executor, 'SELECT `key`, `value`, updated_at FROM settings ORDER BY `key`');
  const stored = rows.reduce((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
  return { ...DEFAULTS, ...stored };
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

/** Typed configuration used by business logic. */
function parseRules(map) {
  return {
    activation_mode: ACTIVATION_MODES.includes(map.activation_mode) ? map.activation_mode : DEFAULTS.activation_mode,
    invoice_due_days: Math.max(0, parseInt(map.invoice_due_days, 10) || 7),
    renewal_reminder_days: Math.max(1, parseInt(map.renewal_reminder_days, 10) || 7),
    invoice_prefix: map.invoice_prefix || 'INV',
    receipt_prefix: map.receipt_prefix || 'RCPT',
    payment_prefix: map.payment_prefix || 'PAY',
    subscription_prefix: map.subscription_prefix || 'SUB',
    currency_code: map.currency_code || 'INR',
  };
}

async function getRules(executor = pool) {
  return parseRules(await getRaw(executor));
}

async function getSettings() {
  const map = await getRaw(pool);
  return { settings: map, rules: parseRules(map) };
}

async function updateSettings(data, actor) {
  const entries = {};
  for (const key of EDITABLE_KEYS) {
    if (data[key] !== undefined) entries[key] = data[key] === null ? '' : String(data[key]).trim();
  }
  if (!Object.keys(entries).length) throw new AppError(422, 'No settings were provided to update.');
  if (entries.activation_mode && !ACTIVATION_MODES.includes(entries.activation_mode)) {
    throw new AppError(422, 'Invalid activation mode.');
  }
  if (entries.currency_code && entries.currency_code !== 'INR') {
    throw new AppError(422, 'Only INR currency is supported.');
  }
  for (const key of ['invoice_due_days', 'renewal_reminder_days']) {
    if (entries[key] !== undefined) {
      const n = Number(entries[key]);
      if (!Number.isInteger(n) || n < 0 || n > 90) throw new AppError(422, 'Days must be a whole number between 0 and 90.');
      entries[key] = String(key === 'renewal_reminder_days' ? Math.max(1, n) : n);
    }
  }
  for (const key of ['invoice_prefix', 'receipt_prefix', 'payment_prefix', 'subscription_prefix']) {
    if (entries[key] !== undefined) {
      const value = entries[key].toUpperCase();
      if (!/^[A-Z0-9]{2,6}$/.test(value)) throw new AppError(422, 'Document prefixes must be 2-6 letters or digits.');
      entries[key] = value;
    }
  }
  if (entries.company_name !== undefined && !entries.company_name) throw new AppError(422, 'Company name is required.');
  if (entries.company_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entries.company_email)) {
    throw new AppError(422, 'Company email is invalid.');
  }

  await withTransaction(async (conn) => {
    await setMany(conn, entries, actor.id || null);
    await recordAudit(conn, actor, {
      action: 'settings.updated',
      entityType: 'settings',
      description: 'Business settings updated',
      newValues: entries,
    });
  });
  return getSettings();
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const getSettingsHandler = asyncHandler(async (req, res) => sendSuccess(res, await getSettings()));

const updateSettingsHandler = asyncHandler(async (req, res) => {
  const data = await updateSettings(req.body, getActor(req));
  return sendSuccess(res, data, 'Settings saved successfully.');
});

const auditLogsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listAuditLogs(req.query, pool);
  return sendSuccess(res, rows, undefined, 200, meta);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /settings:
 *   get:
 *     tags: [Settings]
 *     summary: Get business rules and company profile (settings.view)
 *     responses:
 *       200:
 *         description: Settings map and parsed rules
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     settings: { type: object, additionalProperties: { type: string } }
 *                     rules: { type: object }
 *   put:
 *     tags: [Settings]
 *     summary: Update business rules and company profile (settings.manage)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               company_name: { type: string }
 *               company_email: { type: string }
 *               company_phone: { type: string }
 *               company_address: { type: string }
 *               activation_mode: { type: string, enum: [on_approval, on_full_payment, manual], description: Business rule controlling when approved memberships activate }
 *               invoice_due_days: { type: integer, minimum: 0, maximum: 90 }
 *               renewal_reminder_days: { type: integer, minimum: 1, maximum: 90 }
 *               invoice_prefix: { type: string }
 *               receipt_prefix: { type: string }
 *               payment_prefix: { type: string }
 *               subscription_prefix: { type: string }
 *     responses:
 *       200: { description: Settings saved }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('settings.view'), validate({ query: emptyQuery }), getSettingsHandler);
router.put('/', requirePermission('settings.manage'), validate({ body: settingsUpdateSchema }), updateSettingsHandler);

/**
 * @openapi
 * /audit-logs:
 *   get:
 *     tags: [Audit]
 *     summary: List administrative audit log entries (audit.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: action, in: query, schema: { type: string }, description: Action prefix, e.g. "payment." }
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *     responses:
 *       200: { description: Paginated audit entries }
 */
router.get('/audit-logs', requirePermission('audit.view'), validate({ query: auditLogsQuery }), auditLogsHandler);

module.exports = {
  router,
  DEFAULTS,
  EDITABLE_KEYS,
  ACTIVATION_MODES,
  getRaw,
  getRules,
  getSettings,
  updateSettings,
  parseRules,
};
