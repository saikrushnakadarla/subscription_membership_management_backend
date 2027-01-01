/**
 * Shared core helpers for the route-centric backend.
 *
 * Everything here is cross-cutting infrastructure: errors, HTTP envelopes,
 * request validation, JWT authentication/RBAC, date & money helpers, labels,
 * small SQL builders and sequential document numbers.
 */
const jwt = require('jsonwebtoken');
const { ZodError } = require('zod');
const env = require('./env');
const { pool, exec, execOne } = require('./db');

/* ------------------------------------------------------------------ */
/* Errors & HTTP helpers                                               */
/* ------------------------------------------------------------------ */

class AppError extends Error {
  /**
   * @param {number} statusCode HTTP status code
   * @param {string} message user-facing message
   * @param {object} [options] { code, errors }
   */
  constructor(statusCode, message, options = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code || null;
    this.errors = options.errors || null;
    this.isOperational = true;
  }
}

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

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ */
/* Authentication & authorization                                      */
/* ------------------------------------------------------------------ */

/**
 * Verify the Bearer JWT, reload the user, role and permissions from the
 * database (so role/status changes take effect immediately) and attach
 * `req.user`.
 */
const authenticate = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    throw new AppError(401, 'Authentication required. Please sign in to continue.');
  }
  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret);
  } catch (err) {
    throw new AppError(401, err.name === 'TokenExpiredError' ? 'Your session has expired. Please sign in again.' : 'Invalid authentication token.');
  }
  const user = await execOne(
    pool,
    `SELECT u.id, u.role_id, r.name AS role, u.name, u.email, u.phone, u.status
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.id = ? LIMIT 1`,
    [payload.sub]
  );
  if (!user) throw new AppError(401, 'Your account no longer exists.');
  if (user.status !== 'active') throw new AppError(403, 'Your account has been deactivated. Please contact an administrator.');
  const permRows = await exec(
    pool,
    `SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? ORDER BY p.name`,
    [user.role_id]
  );
  const permissions = permRows.map((r) => r.name);
  req.user = {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role_id: user.role_id,
    role: user.role,
    permissions,
  };
  next();
});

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

/* ------------------------------------------------------------------ */
/* SQL helpers                                                         */
/* ------------------------------------------------------------------ */

/** Build a parameterised SET clause from a whitelisted object of columns. */
function buildUpdate(fields) {
  const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
  return {
    clause: keys.map((k) => `\`${k}\` = ?`).join(', '),
    values: keys.map((k) => fields[k]),
  };
}

/** Escape LIKE wildcards in user supplied search terms. */
function likeTerm(term) {
  return `%${String(term || '').replace(/[\\%_]/g, '\\$&').trim()}%`;
}

/**
 * Generate the next sequential document number, e.g. INV-2026-00001.
 * Uses a row-level UPSERT with LAST_INSERT_ID(expr) so concurrent requests
 * within the same transaction can never receive the same number.
 */
async function nextDocumentNumber(conn, { name, prefix, width = 5, date = new Date() }) {
  const year = date.getFullYear();
  const seqName = `${name}:${year}`;
  await conn.execute(
    `INSERT INTO document_sequences (name, next_value) VALUES (?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE next_value = LAST_INSERT_ID(next_value + 1)`,
    [seqName]
  );
  const [rows] = await conn.query('SELECT LAST_INSERT_ID() AS value');
  const value = Number(rows[0].value);
  return `${prefix}-${year}-${String(value).padStart(width, '0')}`;
}

/* ------------------------------------------------------------------ */
/* Date helpers                                                        */
/* ------------------------------------------------------------------ */

/**
 * Date helpers work with calendar dates as 'YYYY-MM-DD' strings to avoid
 * timezone drift between Node, MySQL and the browser. Membership periods are
 * inclusive: a 1-month plan starting 2026-01-01 expires on 2026-01-31.
 */
const pad = (n) => String(n).padStart(2, '0');

/** Today's calendar date in the server's local timezone. */
function todayStr(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Current local date-time as MySQL DATETIME string. */
function nowMysql(date = new Date()) {
  return `${todayStr(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function parseDateStr(value) {
  if (value instanceof Date) {
    return new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()));
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return null;
  const [, y, m, d] = match;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return dt;
}

function formatDateObj(dt) {
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function isValidDateStr(value) {
  return parseDateStr(value) !== null;
}

function addDays(dateStr, days) {
  const dt = parseDateStr(dateStr);
  if (!dt) throw new Error(`Invalid date: ${dateStr}`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDateObj(dt);
}

/** Add calendar months/years, clamping to the last day of the target month. */
function addMonths(dateStr, months) {
  const dt = parseDateStr(dateStr);
  if (!dt) throw new Error(`Invalid date: ${dateStr}`);
  const day = dt.getUTCDate();
  const target = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return formatDateObj(target);
}

function addDuration(dateStr, value, unit) {
  const n = Number(value);
  if (unit === 'days') return addDays(dateStr, n);
  if (unit === 'months') return addMonths(dateStr, n);
  if (unit === 'years') return addMonths(dateStr, n * 12);
  throw new Error(`Unsupported duration unit: ${unit}`);
}

/** Inclusive expiry date: start + duration - 1 day. */
function calculateExpiry(startDate, durationValue, durationUnit) {
  return addDays(addDuration(startDate, durationValue, durationUnit), -1);
}

/** Whole days from a to b (b - a). */
function diffDays(fromDateStr, toDateStr) {
  const a = parseDateStr(fromDateStr);
  const b = parseDateStr(toDateStr);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/** Convert an ISO datetime / date input into a MySQL DATETIME string (local). */
function toMysqlDateTime(input) {
  if (!input) return nowMysql();
  if (input instanceof Date) return nowMysql(input);
  const str = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return `${str} 00:00:00`;
  const dt = new Date(str);
  if (Number.isNaN(dt.getTime())) throw new Error(`Invalid datetime: ${input}`);
  return nowMysql(dt);
}

/* ------------------------------------------------------------------ */
/* Money helpers                                                       */
/* ------------------------------------------------------------------ */

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? round2(n) : 0;
};

/** Format an amount as Indian Rupees, e.g. 1234567.5 -> "12,34,567.50" */
function formatINR(value) {
  const amount = round2(Number(value) || 0);
  const negative = amount < 0;
  const [whole, fraction] = Math.abs(amount).toFixed(2).split('.');
  const lastThree = whole.slice(-3);
  const other = whole.slice(0, -3);
  const grouped = other ? other.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + lastThree : lastThree;
  return `${negative ? '-' : ''}${grouped}.${fraction}`;
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

const PAYMENT_METHODS = {
  cash: 'Cash',
  upi: 'UPI',
  bank_transfer: 'Bank Transfer',
  card: 'Card',
};

const REQUEST_TYPES = {
  renewal: 'Renewal',
  upgrade: 'Upgrade',
  downgrade: 'Downgrade',
  cancellation: 'Cancellation',
};

const SUBSCRIPTION_STATUSES = ['pending', 'active', 'expired', 'cancelled'];
const PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid'];
const INVOICE_STATUSES = ['unpaid', 'partially_paid', 'paid', 'cancelled'];

const paymentMethodLabel = (method) => PAYMENT_METHODS[method] || method;
const requestTypeLabel = (type) => REQUEST_TYPES[type] || type;

function statusLabel(status) {
  return String(status || '')
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/* ------------------------------------------------------------------ */
/* Month helpers                                                       */
/* ------------------------------------------------------------------ */

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function monthDescriptor(year, monthIndex) {
  const normalized = new Date(Date.UTC(year, monthIndex, 1));
  const y = normalized.getUTCFullYear();
  const m = normalized.getUTCMonth();
  return {
    key: `${y}-${pad(m + 1)}`,
    label: `${MONTH_LABELS[m]} ${y}`,
    start: `${y}-${pad(m + 1)}-01`,
    nextStart: m === 11 ? `${y + 1}-01-01` : `${y}-${pad(m + 2)}-01`,
  };
}

/** Last `count` months (including the current month), ascending. */
function lastMonths(count, endDate = new Date()) {
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    out.push(monthDescriptor(endDate.getFullYear(), endDate.getMonth() - i));
  }
  return out;
}

/** Every month from the month of `from` to the month of `to` (inclusive), ascending. */
function monthsBetween(fromStr, toStr) {
  const [fy, fm] = fromStr.split('-').map(Number);
  const [ty, tm] = toStr.split('-').map(Number);
  const out = [];
  let y = fy;
  let m = fm - 1;
  let guard = 0;
  while ((y < ty || (y === ty && m <= tm - 1)) && guard < 120) {
    out.push(monthDescriptor(y, m));
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
    guard += 1;
  }
  return out;
}

module.exports = {
  // errors & HTTP
  AppError,
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  getActor,
  // validation
  validate,
  // auth
  authenticate,
  requirePermission,
  requireAnyPermission,
  requireRole,
  // SQL
  buildUpdate,
  likeTerm,
  nextDocumentNumber,
  // dates
  todayStr,
  nowMysql,
  parseDateStr,
  isValidDateStr,
  addDays,
  addMonths,
  addDuration,
  calculateExpiry,
  diffDays,
  toMysqlDateTime,
  // money
  round2,
  toNumber,
  formatINR,
  // labels
  PAYMENT_METHODS,
  REQUEST_TYPES,
  SUBSCRIPTION_STATUSES,
  PAYMENT_STATUSES,
  INVOICE_STATUSES,
  paymentMethodLabel,
  requestTypeLabel,
  statusLabel,
  // months
  MONTH_LABELS,
  monthDescriptor,
  lastMonths,
  monthsBetween,
};
