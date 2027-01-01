const router = require('express').Router();
const { pool, exec, execOne } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  validate,
  authenticate,
  requirePermission,
  todayStr,
  addDays,
  isValidDateStr,
  round2,
  toNumber,
  monthsBetween,
  PAYMENT_METHODS,
} = require('../config/core');
const { reportQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

function defaultRange() {
  const today = todayStr();
  const [y, m] = today.split('-').map(Number);
  const start = new Date(y, m - 6, 1);
  const pad = (n) => String(n).padStart(2, '0');
  const from = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-01`;
  return { from, to: today };
}

function normalizeRange(query) {
  const def = defaultRange();
  const from = query.from || def.from;
  const to = query.to || def.to;
  if (!isValidDateStr(from) || !isValidDateStr(to)) throw new AppError(422, 'Invalid date range. Use YYYY-MM-DD dates.');
  if (from > to) throw new AppError(422, 'The start date must be on or before the end date.');
  const days = Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000);
  if (days > 731) throw new AppError(422, 'The report range cannot exceed two years.');
  return { from, to };
}

/** Consolidated analytics for the Reports page. */
async function getReport(query, executor = pool) {
  const { from, to } = normalizeRange(query);
  const rangeStart = `${from} 00:00:00`;
  const rangeEnd = `${to} 23:59:59`;
  const today = todayStr();
  const months = monthsBetween(from, to);

  const [
    payRow,
    methodRows,
    trendRows,
    customerRow,
    subRow,
    activatedRow,
    expiredRow,
    cancelledRow,
    renewedRow,
    changedRow,
    outstandingRow,
    overdueRow,
    statusRows,
    planRows,
    topCustomerRows,
    couponRows,
  ] = await Promise.all([
    execOne(
      executor,
      `SELECT COUNT(*) AS payment_count, COALESCE(SUM(amount), 0) AS total_revenue, COALESCE(AVG(amount), 0) AS avg_payment
       FROM payments WHERE paid_at BETWEEN ? AND ?`,
      [rangeStart, rangeEnd]
    ),
    exec(
      executor,
      `SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total FROM payments
       WHERE paid_at BETWEEN ? AND ? GROUP BY method`,
      [rangeStart, rangeEnd]
    ),
    exec(
      executor,
      `SELECT DATE_FORMAT(paid_at, '%Y-%m') AS ym, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
       FROM payments WHERE paid_at BETWEEN ? AND ? GROUP BY DATE_FORMAT(paid_at, '%Y-%m')`,
      [rangeStart, rangeEnd]
    ),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.name = 'customer' AND u.created_at BETWEEN ? AND ?`,
      [rangeStart, rangeEnd]
    ),
    execOne(executor, `SELECT COUNT(*) AS total FROM subscriptions WHERE created_at BETWEEN ? AND ?`, [rangeStart, rangeEnd]),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM subscription_history WHERE action = 'activated' AND created_at BETWEEN ? AND ?`,
      [rangeStart, rangeEnd]
    ),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM subscription_history WHERE action = 'expired' AND created_at BETWEEN ? AND ?`,
      [rangeStart, rangeEnd]
    ),
    execOne(executor, `SELECT COUNT(*) AS total FROM subscriptions WHERE cancelled_at BETWEEN ? AND ?`, [rangeStart, rangeEnd]),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM subscription_history WHERE action = 'renewed' AND created_at BETWEEN ? AND ?`,
      [rangeStart, rangeEnd]
    ),
    execOne(
      executor,
      `SELECT COUNT(*) AS total FROM subscription_history WHERE action IN ('upgraded', 'downgraded') AND created_at BETWEEN ? AND ?`,
      [rangeStart, rangeEnd]
    ),
    execOne(
      executor,
      `SELECT COALESCE(SUM(balance_amount), 0) AS outstanding,
              COALESCE(SUM(CASE WHEN status = 'pending' THEN balance_amount ELSE 0 END), 0) AS pending_balance,
              COALESCE(SUM(CASE WHEN status = 'active' THEN balance_amount ELSE 0 END), 0) AS active_balance
       FROM subscriptions WHERE status IN ('pending', 'active', 'expired')`
    ),
    execOne(
      executor,
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount - amount_paid), 0) AS amount FROM invoices
       WHERE status IN ('unpaid', 'partially_paid') AND due_date < ?`,
      [today]
    ),
    exec(executor, `SELECT status, COUNT(*) AS total FROM subscriptions GROUP BY status`),
    exec(
      executor,
      `SELECT p.id, p.name, p.price,
              (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id) AS total_subscriptions,
              (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id AND s.status = 'active') AS active_subscriptions,
              (SELECT COUNT(*) FROM subscriptions s WHERE s.plan_id = p.id AND s.created_at BETWEEN ? AND ?) AS new_subscriptions,
              (SELECT COALESCE(SUM(pay.amount), 0) FROM payments pay JOIN subscriptions s2 ON s2.id = pay.subscription_id
                WHERE s2.plan_id = p.id AND pay.paid_at BETWEEN ? AND ?) AS revenue
       FROM membership_plans p
       ORDER BY revenue DESC, p.name ASC`,
      [rangeStart, rangeEnd, rangeStart, rangeEnd]
    ),
    exec(
      executor,
      `SELECT u.id, u.name, u.email, COUNT(pay.id) AS payment_count, COALESCE(SUM(pay.amount), 0) AS total_paid
       FROM payments pay JOIN users u ON u.id = pay.customer_id
       WHERE pay.paid_at BETWEEN ? AND ?
       GROUP BY u.id, u.name, u.email
       ORDER BY total_paid DESC, u.name ASC LIMIT 5`,
      [rangeStart, rangeEnd]
    ),
    exec(
      executor,
      `SELECT c.id, c.code, c.discount_type, c.discount_value, c.status,
              COUNT(cr.id) AS redemptions, COALESCE(SUM(cr.discount_amount), 0) AS total_discount
       FROM coupons c
       LEFT JOIN coupon_redemptions cr ON cr.coupon_id = c.id AND cr.redeemed_at BETWEEN ? AND ?
       GROUP BY c.id, c.code, c.discount_type, c.discount_value, c.status
       ORDER BY redemptions DESC, c.code ASC LIMIT 10`,
      [rangeStart, rangeEnd]
    ),
  ]);

  const methodMap = new Map(methodRows.map((row) => [row.method, row]));
  const revenueByMethod = Object.entries(PAYMENT_METHODS).map(([method, label]) => ({
    method,
    label,
    count: Number(methodMap.get(method)?.count || 0),
    total: round2(toNumber(methodMap.get(method)?.total)),
  }));

  const trendMap = new Map(trendRows.map((row) => [row.ym, row]));
  const revenueTrend = months.map((m) => ({
    month: m.key,
    label: m.label,
    revenue: round2(toNumber(trendMap.get(m.key)?.total)),
    payments: Number(trendMap.get(m.key)?.count || 0),
  }));

  const statusCounts = { pending: 0, active: 0, expired: 0, cancelled: 0 };
  for (const row of statusRows) statusCounts[row.status] = Number(row.total);

  return {
    range: { from, to },
    summary: {
      total_revenue: round2(toNumber(payRow.total_revenue)),
      payment_count: Number(payRow.payment_count),
      avg_payment: round2(toNumber(payRow.avg_payment)),
      new_customers: Number(customerRow.total),
      new_subscriptions: Number(subRow.total),
      activated: Number(activatedRow.total),
      expired: Number(expiredRow.total),
      cancelled_or_declined: Number(cancelledRow.total),
      renewals: Number(renewedRow.total),
      plan_changes: Number(changedRow.total),
      outstanding_balance: round2(toNumber(outstandingRow.outstanding)),
      pending_balance: round2(toNumber(outstandingRow.pending_balance)),
      active_balance: round2(toNumber(outstandingRow.active_balance)),
      overdue_invoices: Number(overdueRow.count),
      overdue_amount: round2(toNumber(overdueRow.amount)),
    },
    revenue_by_method: revenueByMethod,
    revenue_trend: revenueTrend,
    subscription_status: statusCounts,
    plan_performance: planRows.map((row) => ({
      id: row.id,
      name: row.name,
      price: toNumber(row.price),
      total_subscriptions: Number(row.total_subscriptions),
      active_subscriptions: Number(row.active_subscriptions),
      new_subscriptions: Number(row.new_subscriptions),
      revenue: round2(toNumber(row.revenue)),
    })),
    top_customers: topCustomerRows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      payment_count: Number(row.payment_count),
      total_paid: round2(toNumber(row.total_paid)),
    })),
    coupon_performance: couponRows.map((row) => ({
      id: row.id,
      code: row.code,
      discount_type: row.discount_type,
      discount_value: toNumber(row.discount_value),
      status: row.status,
      redemptions: Number(row.redemptions),
      total_discount: round2(toNumber(row.total_discount)),
    })),
    generated_at: `${todayStr()} ${new Date().toTimeString().slice(0, 8)}`,
    default_from: addDays(today, -180),
  };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const reportHandler = asyncHandler(async (req, res) => sendSuccess(res, await getReport(req.query)));

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /reports:
 *   get:
 *     tags: [Reports]
 *     summary: Reports and analytics for a date range (reports.view)
 *     description: Defaults to the last six months when `from`/`to` are omitted. Maximum range is two years.
 *     parameters:
 *       - $ref: '#/components/parameters/DateFrom'
 *       - $ref: '#/components/parameters/DateTo'
 *     responses:
 *       200:
 *         description: Consolidated report
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     range: { type: object, properties: { from: { type: string }, to: { type: string } } }
 *                     summary: { type: object }
 *                     revenue_by_method: { type: array, items: { type: object } }
 *                     revenue_trend: { type: array, items: { type: object } }
 *                     subscription_status: { type: object }
 *                     plan_performance: { type: array, items: { type: object } }
 *                     top_customers: { type: array, items: { type: object } }
 *                     coupon_performance: { type: array, items: { type: object } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('reports.view'), validate({ query: reportQuery }), reportHandler);

module.exports = {
  router,
  getReport,
  defaultRange,
  normalizeRange,
  reportHandler,
};
