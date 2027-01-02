const router = require('express').Router();
const { pool, exec, execOne } = require('../config/db');
const {
  asyncHandler,
  sendSuccess,
  validate,
  authenticate,
  requirePermission,
  todayStr,
  addDays,
  diffDays,
  round2,
  toNumber,
  lastMonths,
} = require('../config/core');
const { getRules } = require('./settingsRoutes');
const { listSubscriptionRows, upcomingRenewals } = require('./subscriptionRoutes');
const { listPaymentRows } = require('./paymentRoutes');
const { listRequestRows } = require('./requestRoutes');
const { emptyQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

/** Aggregated numbers + chart series for the admin dashboard. */
async function getDashboard(executor = pool) {
  const rules = await getRules(executor);
  const today = todayStr();
  const until = addDays(today, rules.renewal_reminder_days);
  const monthStart = `${today.slice(0, 7)}-01 00:00:00`;
  const months = lastMonths(6);
  const trendStart = `${months[0].key}-01 00:00:00`;
  const nextMonthStart = months[months.length - 1].nextStart + ' 00:00:00';

  const [
    memberRow,
    newMemberRow,
    statusRows,
    upcomingRow,
    revenueRow,
    monthRevenueRow,
    outstandingRow,
    invoiceRow,
    requestRow,
    trendRows,
    planRows,
    overdueRow,
  ] = await Promise.all([
    execOne(executor, `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'customer'`),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'customer' AND u.created_at >= ?`,
      [monthStart]
    ),
    exec(executor, `SELECT status, COUNT(*) AS total FROM subscriptions GROUP BY status`),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM subscriptions WHERE status = 'active' AND expiry_date >= ? AND expiry_date <= ?`,
      [today, until]
    ),
    execOne(executor, `SELECT COALESCE(SUM(amount), 0) AS total FROM payments`),
    execOne(executor, `SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE paid_at >= ? AND paid_at < ?`, [
      monthStart,
      nextMonthStart,
    ]),
    execOne(
      executor,
      `SELECT COALESCE(SUM(balance_amount), 0) AS total FROM subscriptions WHERE status IN ('pending', 'active', 'expired')`
    ),
    execOne(
      executor,
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount - amount_paid), 0) AS amount FROM invoices WHERE status IN ('unpaid', 'partially_paid')`
    ),
    execOne(executor, `SELECT COUNT(*) AS total FROM subscription_requests WHERE status = 'pending'`),
    exec(
      executor,
      `SELECT DATE_FORMAT(paid_at, '%Y-%m') AS ym, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
       FROM payments WHERE paid_at >= ? GROUP BY DATE_FORMAT(paid_at, '%Y-%m')`,
      [trendStart]
    ),
    exec(
      executor,
      `SELECT p.id, p.name, p.price, COUNT(s.id) AS active_subscriptions,
              COALESCE(SUM(s.balance_amount), 0) AS outstanding
       FROM membership_plans p
       LEFT JOIN subscriptions s ON s.plan_id = p.id AND s.status = 'active'
       GROUP BY p.id, p.name, p.price
       ORDER BY active_subscriptions DESC, p.name ASC`
    ),
    execOne(
      executor,
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount - amount_paid), 0) AS amount FROM invoices
       WHERE status IN ('unpaid', 'partially_paid') AND due_date < ?`,
      [today]
    ),
  ]);

  const [recentSubs, recentPayments, upcomingList, pendingRequests] = await Promise.all([
    listSubscriptionRows(executor, { offset: 0, limit: 5 }),
    listPaymentRows(executor, { offset: 0, limit: 5 }),
    upcomingRenewals(executor, { today, until, offset: 0, limit: 5 }),
    listRequestRows(executor, { status: 'pending', offset: 0, limit: 5 }),
  ]);

  const statusCounts = { pending: 0, active: 0, expired: 0, cancelled: 0 };
  for (const row of statusRows) statusCounts[row.status] = Number(row.total);

  const trendMap = new Map(trendRows.map((row) => [row.ym, row]));
  const revenueTrend = months.map((m) => ({
    month: m.key,
    label: m.label,
    revenue: round2(toNumber(trendMap.get(m.key)?.total)),
    payments: Number(trendMap.get(m.key)?.count || 0),
  }));

  const planDistribution = planRows.map((row) => ({
    id: row.id,
    name: row.name,
    price: toNumber(row.price),
    active_subscriptions: Number(row.active_subscriptions),
    outstanding: round2(toNumber(row.outstanding)),
  }));

  return {
    stats: {
      total_members: Number(memberRow.total),
      new_members_this_month: Number(newMemberRow.total),
      active_subscriptions: statusCounts.active,
      pending_subscriptions: statusCounts.pending,
      expired_subscriptions: statusCounts.expired,
      cancelled_subscriptions: statusCounts.cancelled,
      upcoming_renewals: Number(upcomingRow.total),
      total_revenue: round2(toNumber(revenueRow.total)),
      month_revenue: round2(toNumber(monthRevenueRow.total)),
      outstanding_balance: round2(toNumber(outstandingRow.total)),
      open_invoices: Number(invoiceRow.count),
      open_invoice_amount: round2(toNumber(invoiceRow.amount)),
      overdue_invoices: Number(overdueRow.count),
      overdue_amount: round2(toNumber(overdueRow.amount)),
      pending_requests: Number(requestRow.total),
      renewal_reminder_days: rules.renewal_reminder_days,
      activation_mode: rules.activation_mode,
    },
    revenue_trend: revenueTrend,
    subscription_status: statusCounts,
    plan_distribution: planDistribution,
    recent_subscriptions: recentSubs.rows,
    recent_payments: recentPayments.rows,
    upcoming_renewals: upcomingList.rows.map((row) => ({
      ...row,
      days_left: Math.max(0, diffDays(today, row.expiry_date) || 0),
    })),
    pending_requests: pendingRequests.rows,
    today,
  };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const dashboardHandler = asyncHandler(async (req, res) => sendSuccess(res, await getDashboard()));

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /dashboard:
 *   get:
 *     tags: [Dashboard]
 *     summary: Admin dashboard statistics, charts and recent activity (dashboard.view)
 *     responses:
 *       200:
 *         description: Dashboard payload
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     stats:
 *                       type: object
 *                       properties:
 *                         total_members: { type: integer }
 *                         active_subscriptions: { type: integer }
 *                         expired_subscriptions: { type: integer }
 *                         upcoming_renewals: { type: integer }
 *                         total_revenue: { type: number }
 *                         month_revenue: { type: number }
 *                         outstanding_balance: { type: number }
 *                         pending_requests: { type: integer }
 *                     revenue_trend: { type: array, items: { type: object, properties: { month: { type: string }, label: { type: string }, revenue: { type: number }, payments: { type: integer } } } }
 *                     subscription_status: { type: object }
 *                     plan_distribution: { type: array, items: { type: object } }
 *                     recent_subscriptions: { type: array, items: { $ref: '#/components/schemas/Subscription' } }
 *                     recent_payments: { type: array, items: { $ref: '#/components/schemas/Payment' } }
 *                     upcoming_renewals: { type: array, items: { $ref: '#/components/schemas/Subscription' } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/', requirePermission('dashboard.view'), validate({ query: emptyQuery }), dashboardHandler);

module.exports = {
  router,
  getDashboard,
  dashboardHandler,
};
