const settingModel = require('../models/settingModel');
const auditService = require('./auditService');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');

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

async function getRaw(executor = pool) {
  const stored = await settingModel.getAll(executor);
  return { ...DEFAULTS, ...stored };
}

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
    await settingModel.setMany(conn, entries, actor.id || null);
    await auditService.record(conn, actor, {
      action: 'settings.updated',
      entityType: 'settings',
      description: 'Business settings updated',
      newValues: entries,
    });
  });
  return getSettings();
}

module.exports = { DEFAULTS, EDITABLE_KEYS, ACTIVATION_MODES, getRaw, getRules, getSettings, updateSettings };
