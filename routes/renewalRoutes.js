const router = require('express').Router();
const { pool, execOne } = require('../config/db');
const {
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  validate,
  authenticate,
  requirePermission,
  getActor,
  todayStr,
  addDays,
  diffDays,
} = require('../config/core');
const { getRules } = require('./settingsRoutes');
const {
  upcomingRenewals,
  expiredList,
  expireOverdueSubscriptions,
} = require('./subscriptionRoutes');
const v = require('../validations/subscriptionValidation');
const { emptyQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Renewal tracking                                                    */
/* ------------------------------------------------------------------ */

async function listRenewalTracking(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const rules = await getRules(executor);
  const today = todayStr();
  const windowDays = Math.min(90, Math.max(1, parseInt(query.days, 10) || rules.renewal_reminder_days));

  if (query.scope === 'expired') {
    const { rows, total } = await expiredList(executor, {
      search: query.search,
      offset,
      limit,
    });
    return {
      rows: rows.map((row) => ({ ...row, days_overdue: Math.max(0, diffDays(row.expiry_date, today) || 0) })),
      meta: buildMeta(total, page, limit),
      window_days: windowDays,
      scope: 'expired',
    };
  }

  const until = addDays(today, windowDays);
  const { rows, total } = await upcomingRenewals(executor, {
    today,
    until,
    search: query.search,
    offset,
    limit,
  });
  return {
    rows: rows.map((row) => ({ ...row, days_left: Math.max(0, diffDays(today, row.expiry_date) || 0) })),
    meta: buildMeta(total, page, limit),
    window_days: windowDays,
    scope: 'upcoming',
  };
}

/** Counts used by the renewal tracking page. */
async function getRenewalSummary(executor = pool) {
  const rules = await getRules(executor);
  const today = todayStr();
  const until = addDays(today, rules.renewal_reminder_days);
  const [upcoming, expired, pending] = await Promise.all([
    execOne(executor, `SELECT COUNT(*) AS total FROM subscriptions WHERE status = 'active' AND expiry_date >= ? AND expiry_date <= ?`, [today, until]),
    execOne(executor, `SELECT COUNT(*) AS total FROM subscriptions WHERE status = 'expired'`),
    execOne(executor, `SELECT COUNT(*) AS total FROM subscription_requests WHERE status = 'pending' AND request_type = 'renewal'`),
  ]);
  return {
    upcoming: Number(upcoming.total),
    expired: Number(expired.total),
    pending_requests: Number(pending.total),
    window_days: rules.renewal_reminder_days,
    today,
  };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const renewalTrackingHandler = asyncHandler(async (req, res) => {
  const data = await listRenewalTracking(req.query);
  return sendSuccess(res, data.rows, undefined, 200, { ...data.meta, window_days: data.window_days, scope: data.scope });
});

const renewalSummaryHandler = asyncHandler(async (req, res) => {
  const data = await getRenewalSummary();
  return sendSuccess(res, data);
});

const expireOverdueHandler = asyncHandler(async (req, res) => {
  const data = await expireOverdueSubscriptions(getActor(req));
  return sendSuccess(res, data, `${data.expired} overdue membership(s) marked as expired.`);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /renewals:
 *   get:
 *     tags: [Renewals]
 *     summary: Renewal tracking - upcoming renewals or expired memberships (renewals.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: scope, in: query, schema: { type: string, enum: [upcoming, expired], default: upcoming } }
 *       - { name: days, in: query, schema: { type: integer, minimum: 1, maximum: 90 }, description: Window for upcoming renewals (defaults to the configured reminder window) }
 *     responses:
 *       200:
 *         description: Tracking rows with days_left / days_overdue
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: array, items: { $ref: '#/components/schemas/Subscription' } }
 *                 meta: { type: object, properties: { total: { type: integer }, page: { type: integer }, limit: { type: integer }, totalPages: { type: integer }, window_days: { type: integer }, scope: { type: string } } }
 */
router.get('/', requirePermission('renewals.view'), validate({ query: v.renewalTrackingQuery }), renewalTrackingHandler);

/**
 * @openapi
 * /renewals/summary:
 *   get:
 *     tags: [Renewals]
 *     summary: Counts of upcoming renewals, expired memberships and pending renewal requests (renewals.view)
 *     responses:
 *       200: { description: Summary counts }
 */
router.get('/summary', requirePermission('renewals.view'), validate({ query: emptyQuery }), renewalSummaryHandler);

/**
 * @openapi
 * /renewals/run-expiry:
 *   post:
 *     tags: [Renewals]
 *     summary: Run the expiry sweep immediately, marking lapsed active memberships as expired (subscriptions.manage)
 *     responses:
 *       200: { description: Number of memberships expired }
 */
router.post('/run-expiry', requirePermission('subscriptions.manage'), expireOverdueHandler);

module.exports = {
  router,
  listRenewalTracking,
  getRenewalSummary,
  expireOverdueSubscriptions,
  renewalTrackingHandler,
  renewalSummaryHandler,
  expireOverdueHandler,
};
