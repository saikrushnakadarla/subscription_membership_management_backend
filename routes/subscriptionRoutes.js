const router = require('express').Router();
const { pool, exec, execOne, withTransaction } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  validate,
  authenticate,
  requirePermission,
  requireAnyPermission,
  getActor,
  buildUpdate,
  likeTerm,
  nextDocumentNumber,
  round2,
  toNumber,
  formatINR,
  todayStr,
  nowMysql,
  addDays,
  calculateExpiry,
  diffDays,
  requestTypeLabel,
} = require('../config/core');
const { getRules } = require('./settingsRoutes');
const { findPlanById, findActivePlan } = require('./planRoutes');
const {
  lockCouponByCode,
  incrementUsage: incrementCouponUsage,
  addRedemption: addCouponRedemption,
  computeDiscount,
  normalizeCode,
} = require('./couponRoutes');
const { notify, notifyStaff } = require('./notificationRoutes');
const { record: recordAudit } = require('./auditRoutes');
const {
  listInvoicesBySubscription,
  createInvoiceRow,
  updateInvoiceRow,
} = require('./invoiceRoutes');
const v = require('../validations/subscriptionValidation');
const { idParam } = require('../validations/common');

const EPSILON = 0.004;

/* ------------------------------------------------------------------ */
/* Subscription data access                                            */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT s.id, s.subscription_code, s.user_id, s.plan_id, s.status, s.payment_status,
         s.start_date, s.expiry_date, s.activated_at, s.cancelled_at, s.cancellation_reason,
         s.approved_by, s.approved_at, s.coupon_id, s.total_amount, s.amount_paid, s.balance_amount,
         s.notes, s.created_by, s.created_at, s.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone, u.status AS customer_status,
         p.name AS plan_name, p.price AS plan_price, p.duration_value AS plan_duration_value,
         p.duration_unit AS plan_duration_unit, p.status AS plan_status, p.description AS plan_description,
         ap.name AS approved_by_name
  FROM subscriptions s
  JOIN users u ON u.id = s.user_id
  JOIN membership_plans p ON p.id = s.plan_id
  LEFT JOIN users ap ON ap.id = s.approved_by`;

const PAYMENT_SELECT = `
  SELECT pay.id, pay.payment_code, pay.receipt_no, pay.subscription_id, pay.invoice_id, pay.customer_id,
         pay.amount, pay.method, pay.reference_no, pay.paid_at, pay.notes, pay.recorded_by,
         pay.idempotency_key, pay.created_at, pay.updated_at,
         u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
         s.subscription_code, s.plan_id, p.name AS plan_name, s.status AS subscription_status,
         i.invoice_no, i.invoice_type, i.status AS invoice_status,
         i.amount AS invoice_amount, i.amount_paid AS invoice_amount_paid,
         (i.amount - i.amount_paid) AS invoice_balance,
         rb.name AS recorded_by_name
  FROM payments pay
  JOIN users u ON u.id = pay.customer_id
  JOIN subscriptions s ON s.id = pay.subscription_id
  JOIN membership_plans p ON p.id = s.plan_id
  JOIN invoices i ON i.id = pay.invoice_id
  LEFT JOIN users rb ON rb.id = pay.recorded_by`;

const REQUEST_SELECT = `
  SELECT r.id, r.subscription_id, r.customer_id, r.request_type, r.requested_plan_id, r.status, r.reason,
         r.admin_remarks, r.reviewed_by, r.reviewed_at, r.created_at, r.updated_at,
         u.name AS customer_name, u.email AS customer_email,
         s.subscription_code, s.status AS subscription_status, s.plan_id AS current_plan_id,
         s.expiry_date AS current_expiry_date, s.payment_status,
         cp.name AS current_plan_name, cp.price AS current_plan_price,
         rp.name AS requested_plan_name, rp.price AS requested_plan_price,
         rp.duration_value AS requested_plan_duration_value, rp.duration_unit AS requested_plan_duration_unit,
         rv.name AS reviewed_by_name
  FROM subscription_requests r
  JOIN users u ON u.id = r.customer_id
  JOIN subscriptions s ON s.id = r.subscription_id
  JOIN membership_plans cp ON cp.id = s.plan_id
  LEFT JOIN membership_plans rp ON rp.id = r.requested_plan_id
  LEFT JOIN users rv ON rv.id = r.reviewed_by`;

async function findSubscriptionById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE s.id = ? LIMIT 1`, [id]);
}

/** Row-lock the subscription for the duration of a transaction. */
async function lockSubscriptionById(executor, id) {
  return execOne(executor, 'SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [id]);
}

async function createSubscriptionRow(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO subscriptions (subscription_code, user_id, plan_id, status, payment_status, coupon_id,
                                total_amount, amount_paid, balance_amount, notes, created_by)
     VALUES (?, ?, ?, 'pending', 'unpaid', ?, ?, 0, ?, ?, ?)`,
    [
      data.subscription_code,
      data.user_id,
      data.plan_id,
      data.coupon_id || null,
      data.total_amount ?? 0,
      data.total_amount ?? 0,
      data.notes || null,
      data.created_by || null,
    ]
  );
  return result.insertId;
}

async function updateSubscriptionRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE subscriptions SET ${clause} WHERE id = ?`, [...values, id]);
}

async function listSubscriptionRows(executor, filters) {
  const { search, status, payment_status, plan_id, user_id, offset, limit, expiry_from, expiry_to } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(s.subscription_code LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR p.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  if (status) {
    where.push('s.status = ?');
    params.push(status);
  }
  if (payment_status) {
    where.push('s.payment_status = ?');
    params.push(payment_status);
  }
  if (plan_id) {
    where.push('s.plan_id = ?');
    params.push(plan_id);
  }
  if (user_id) {
    where.push('s.user_id = ?');
    params.push(user_id);
  }
  if (expiry_from) {
    where.push('s.expiry_date >= ?');
    params.push(expiry_from);
  }
  if (expiry_to) {
    where.push('s.expiry_date <= ?');
    params.push(expiry_to);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscriptions s
     JOIN users u ON u.id = s.user_id JOIN membership_plans p ON p.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql}
     ORDER BY FIELD(s.status, 'pending', 'active', 'expired', 'cancelled'), s.created_at DESC, s.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function addHistory(executor, entry) {
  const [result] = await executor.execute(
    `INSERT INTO subscription_history (subscription_id, action, from_status, to_status, from_plan_id, to_plan_id, notes, performed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.subscription_id,
      entry.action,
      entry.from_status || null,
      entry.to_status || null,
      entry.from_plan_id || null,
      entry.to_plan_id || null,
      entry.notes || null,
      entry.performed_by || null,
    ]
  );
  return result.insertId;
}

async function getHistory(executor, subscriptionId) {
  return exec(
    executor,
    `SELECT h.id, h.action, h.from_status, h.to_status, h.from_plan_id, h.to_plan_id, h.notes,
            h.performed_by, h.created_at, fp.name AS from_plan_name, tp.name AS to_plan_name, u.name AS performed_by_name
     FROM subscription_history h
     LEFT JOIN membership_plans fp ON fp.id = h.from_plan_id
     LEFT JOIN membership_plans tp ON tp.id = h.to_plan_id
     LEFT JOIN users u ON u.id = h.performed_by
     WHERE h.subscription_id = ?
     ORDER BY h.id DESC`,
    [subscriptionId]
  );
}

async function upcomingRenewals(executor, { today, until, search, offset, limit }) {
  const where = [`s.status = 'active'`, 's.expiry_date >= ?', 's.expiry_date <= ?'];
  const params = [today, until];
  if (search) {
    where.push('(s.subscription_code LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR p.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscriptions s JOIN users u ON u.id = s.user_id JOIN membership_plans p ON p.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY s.expiry_date ASC, s.id ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function expiredList(executor, { search, offset, limit }) {
  const where = [`s.status = 'expired'`];
  const params = [];
  if (search) {
    where.push('(s.subscription_code LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR p.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscriptions s JOIN users u ON u.id = s.user_id JOIN membership_plans p ON p.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY s.expiry_date DESC, s.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function listSubscriptionsByUser(executor, userId, { offset = 0, limit = 50 } = {}) {
  return exec(
    executor,
    `${BASE_SELECT} WHERE s.user_id = ? ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`,
    [userId, limit, offset]
  );
}

async function findLapsed(executor, today) {
  return exec(
    executor,
    `SELECT id, user_id, plan_id, status, subscription_code, expiry_date FROM subscriptions
     WHERE status = 'active' AND expiry_date < ?`,
    [today]
  );
}

/* ------------------------------------------------------------------ */
/* Internal lifecycle helpers (all accept a transaction connection)     */
/* ------------------------------------------------------------------ */

/**
 * Recompute the denormalised financial fields of a subscription from its
 * invoices. Cancelled invoices do not count towards the amount due, but any
 * money actually collected on them is still counted as paid.
 */
async function syncFinancials(conn, subscriptionId) {
  const [invRows] = await conn.execute(
    `SELECT COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN amount ELSE 0 END), 0) AS total,
            COALESCE(SUM(amount_paid), 0) AS paid
     FROM invoices WHERE subscription_id = ?`,
    [subscriptionId]
  );
  const [subRows] = await conn.execute('SELECT status FROM subscriptions WHERE id = ?', [subscriptionId]);
  const status = subRows[0] ? subRows[0].status : 'pending';
  const total = round2(invRows[0].total);
  const paid = round2(invRows[0].paid);
  const balance = round2(Math.max(0, total - paid));

  let paymentStatus;
  if (status === 'cancelled') {
    paymentStatus = paid <= EPSILON ? 'unpaid' : balance <= EPSILON && total > EPSILON ? 'paid' : 'partially_paid';
  } else if (total <= EPSILON) {
    paymentStatus = 'paid';
  } else if (paid <= EPSILON) {
    paymentStatus = 'unpaid';
  } else if (balance <= EPSILON) {
    paymentStatus = 'paid';
  } else {
    paymentStatus = 'partially_paid';
  }

  await updateSubscriptionRow(conn, subscriptionId, {
    total_amount: total,
    amount_paid: paid,
    balance_amount: balance,
    payment_status: paymentStatus,
  });
  return { total, paid, balance, payment_status: paymentStatus };
}

/** Issue an invoice for a subscription event. Returns the created invoice. */
async function issueInvoice(
  conn,
  { subscriptionId, customerId, amount, invoiceType, description, discountAmount = 0, notes = null, actorId = null, rules, issueDate = todayStr() }
) {
  const total = round2(amount);
  const invoiceNo = await nextDocumentNumber(conn, { name: 'invoice', prefix: rules.invoice_prefix });
  const dueDate = addDays(issueDate, rules.invoice_due_days);
  const id = await createInvoiceRow(conn, {
    invoice_no: invoiceNo,
    subscription_id: subscriptionId,
    customer_id: customerId,
    invoice_type: invoiceType,
    description,
    amount: total,
    discount_amount: round2(discountAmount),
    issue_date: issueDate,
    due_date: dueDate,
    notes,
    created_by: actorId,
  });
  if (total <= EPSILON) {
    await updateInvoiceRow(conn, id, { status: 'paid', paid_at: nowMysql() });
  }
  return { id, invoice_no: invoiceNo, amount: total, due_date: dueDate, status: total <= EPSILON ? 'paid' : 'unpaid' };
}

/** Move a pending subscription to active and compute its validity window. */
async function activateInternal(conn, sub, actor, note = '') {
  const plan = await findPlanById(conn, sub.plan_id);
  const today = todayStr();
  const expiry = calculateExpiry(today, plan.duration_value, plan.duration_unit);
  await updateSubscriptionRow(conn, sub.id, {
    status: 'active',
    start_date: today,
    expiry_date: expiry,
    activated_at: nowMysql(),
    cancelled_at: null,
    cancellation_reason: null,
  });
  await addHistory(conn, {
    subscription_id: sub.id,
    action: 'activated',
    from_status: sub.status,
    to_status: 'active',
    from_plan_id: sub.plan_id,
    to_plan_id: sub.plan_id,
    notes: `Active from ${today} to ${expiry}${note ? ` — ${note}` : ''}`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notify(conn, sub.user_id, {
    title: 'Membership activated',
    message: `Your ${plan.name} membership is active from ${today} to ${expiry}.`,
    type: 'success',
    link: '/portal/subscription',
  });
  await recordAudit(conn, actor, {
    action: 'subscription.activated',
    entityType: 'subscription',
    entityId: sub.id,
    description: `Subscription ${sub.subscription_code} activated (${plan.name}, ${today} to ${expiry})`,
    newValues: { status: 'active', start_date: today, expiry_date: expiry },
  });
  return { start_date: today, expiry_date: expiry, plan_name: plan.name };
}

/** Extend an active/expired subscription by one plan term and raise a renewal invoice. */
async function renewInternal(conn, sub, actor, { note = null } = {}) {
  if (sub.status !== 'active' && sub.status !== 'expired') {
    throw new AppError(409, 'Only active or expired memberships can be renewed.');
  }
  const plan = await findPlanById(conn, sub.plan_id);
  const rules = await getRules(conn);
  const today = todayStr();
  const periodStart = sub.expiry_date && sub.expiry_date >= today ? addDays(sub.expiry_date, 1) : today;
  const newExpiry = calculateExpiry(periodStart, plan.duration_value, plan.duration_unit);
  const previousStatus = sub.status;

  const updates = { expiry_date: newExpiry };
  if (sub.status === 'expired') {
    updates.status = 'active';
    updates.activated_at = nowMysql();
    updates.cancelled_at = null;
    updates.cancellation_reason = null;
  }
  await updateSubscriptionRow(conn, sub.id, updates);

  const invoice = await issueInvoice(conn, {
    subscriptionId: sub.id,
    customerId: sub.user_id,
    amount: toNumber(plan.price),
    invoiceType: 'renewal',
    description: `Renewal — ${plan.name} (${periodStart} to ${newExpiry})`,
    notes: note,
    actorId: actor && actor.id ? actor.id : null,
    rules,
    issueDate: today,
  });
  const finance = await syncFinancials(conn, sub.id);

  await addHistory(conn, {
    subscription_id: sub.id,
    action: 'renewed',
    from_status: previousStatus,
    to_status: 'active',
    from_plan_id: sub.plan_id,
    to_plan_id: sub.plan_id,
    notes: `Renewed ${plan.name} for ${periodStart} to ${newExpiry}${note ? ` — ${note}` : ''}`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notify(conn, sub.user_id, {
    title: 'Membership renewed',
    message: `Your ${plan.name} membership is now valid until ${newExpiry}. Invoice ${invoice.invoice_no} for ₹${formatINR(invoice.amount)} has been issued.`,
    type: 'success',
    link: '/portal/subscription',
  });
  await recordAudit(conn, actor, {
    action: 'subscription.renewed',
    entityType: 'subscription',
    entityId: sub.id,
    description: `Subscription ${sub.subscription_code} renewed (${plan.name}) until ${newExpiry}`,
    newValues: { expiry_date: newExpiry, invoice_no: invoice.invoice_no, amount: invoice.amount },
  });

  return {
    invoice_id: invoice.id,
    invoice_no: invoice.invoice_no,
    invoice_amount: invoice.amount,
    period_start: periodStart,
    expiry_date: newExpiry,
    previous_status: previousStatus,
    payment_status: finance.payment_status,
  };
}

/** Change the plan of an active subscription with immediate effect. */
async function changePlanInternal(conn, sub, newPlan, actor, { requestType = null, note = null, excludeRequestId = null } = {}) {
  if (sub.status !== 'active') {
    throw new AppError(409, 'Only active memberships can change plans.');
  }
  const oldPlan = await findPlanById(conn, sub.plan_id);
  if (oldPlan.id === newPlan.id) {
    throw new AppError(422, `The membership is already on the ${newPlan.name} plan.`);
  }
  const rules = await getRules(conn);
  const priceDiff = round2(toNumber(newPlan.price) - toNumber(oldPlan.price));
  const type = requestType || (priceDiff > 0 ? 'upgrade' : 'downgrade');
  const today = todayStr();
  const expiry = calculateExpiry(today, newPlan.duration_value, newPlan.duration_unit);
  const charge = type === 'upgrade' && priceDiff > 0 ? priceDiff : 0;

  await updateSubscriptionRow(conn, sub.id, { plan_id: newPlan.id, start_date: today, expiry_date: expiry });

  let invoice = null;
  if (charge > EPSILON) {
    invoice = await issueInvoice(conn, {
      subscriptionId: sub.id,
      customerId: sub.user_id,
      amount: charge,
      invoiceType: 'upgrade',
      description: `Plan upgrade: ${oldPlan.name} → ${newPlan.name}`,
      notes: note,
      actorId: actor && actor.id ? actor.id : null,
      rules,
      issueDate: today,
    });
  }

  // Any other pending plan-change requests are superseded by this change.
  const params = [actor && actor.id ? actor.id : null, sub.id];
  let excludeSql = '';
  if (excludeRequestId) {
    excludeSql = ' AND id <> ?';
    params.push(excludeRequestId);
  }
  await conn.execute(
    `UPDATE subscription_requests SET status = 'rejected', reviewed_by = ?, reviewed_at = NOW(),
            admin_remarks = 'Superseded by another plan change'
     WHERE subscription_id = ? AND status = 'pending' AND request_type IN ('upgrade', 'downgrade')${excludeSql}`,
    params
  );

  const finance = await syncFinancials(conn, sub.id);
  const verb = type === 'upgrade' ? 'Upgraded' : 'Downgraded';
  await addHistory(conn, {
    subscription_id: sub.id,
    action: type === 'upgrade' ? 'upgraded' : 'downgraded',
    from_status: 'active',
    to_status: 'active',
    from_plan_id: oldPlan.id,
    to_plan_id: newPlan.id,
    notes: `${verb} from ${oldPlan.name} to ${newPlan.name}; new term ${today} to ${expiry}; ${
      charge > 0 ? `upgrade charge ₹${formatINR(charge)}` : 'no additional charge'
    }${note ? ` — ${note}` : ''}`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notify(conn, sub.user_id, {
    title: `Plan ${type === 'upgrade' ? 'upgraded' : 'downgraded'}`,
    message: `Your membership has been changed from ${oldPlan.name} to ${newPlan.name}. It is now valid until ${expiry}.${
      charge > 0 ? ` An upgrade invoice of ₹${formatINR(charge)} has been issued.` : ''
    }`,
    type: 'success',
    link: '/portal/subscription',
  });
  await recordAudit(conn, actor, {
    action: 'subscription.plan_changed',
    entityType: 'subscription',
    entityId: sub.id,
    description: `Subscription ${sub.subscription_code} ${type === 'upgrade' ? 'upgraded' : 'downgraded'} from ${oldPlan.name} to ${newPlan.name}`,
    newValues: { from_plan: oldPlan.name, to_plan: newPlan.name, start_date: today, expiry_date: expiry, charge, invoice_no: invoice ? invoice.invoice_no : null },
  });

  return {
    from_plan: oldPlan.name,
    to_plan: newPlan.name,
    type,
    start_date: today,
    expiry_date: expiry,
    charge,
    invoice_id: invoice ? invoice.id : null,
    invoice_no: invoice ? invoice.invoice_no : null,
    payment_status: finance.payment_status,
  };
}

/** Cancel a subscription, void open invoices and reject pending requests. */
async function cancelInternal(conn, sub, { reason = null, excludeRequestId = null } = {}, actor) {
  if (sub.status === 'cancelled') throw new AppError(409, 'This membership is already cancelled.');
  const plan = await findPlanById(conn, sub.plan_id);
  const previousStatus = sub.status;

  await conn.execute(
    `UPDATE invoices SET status = 'cancelled', cancelled_at = NOW() WHERE subscription_id = ? AND status IN ('unpaid', 'partially_paid')`,
    [sub.id]
  );
  await updateSubscriptionRow(conn, sub.id, {
    status: 'cancelled',
    cancelled_at: nowMysql(),
    cancellation_reason: reason || null,
  });

  const params = [actor && actor.id ? actor.id : null, sub.id];
  let excludeSql = '';
  if (excludeRequestId) {
    excludeSql = ' AND id <> ?';
    params.push(excludeRequestId);
  }
  await conn.execute(
    `UPDATE subscription_requests SET status = 'rejected', reviewed_by = ?, reviewed_at = NOW(), admin_remarks = 'Membership cancelled'
     WHERE subscription_id = ? AND status = 'pending'${excludeSql}`,
    params
  );

  const finance = await syncFinancials(conn, sub.id);
  await addHistory(conn, {
    subscription_id: sub.id,
    action: 'cancelled',
    from_status: previousStatus,
    to_status: 'cancelled',
    from_plan_id: plan.id,
    to_plan_id: plan.id,
    notes: `Membership cancelled${reason ? ` — ${reason}` : ''}. Any unpaid invoices were voided.`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notify(conn, sub.user_id, {
    title: 'Membership cancelled',
    message: `Your ${plan.name} membership has been cancelled.${reason ? ` Reason: ${reason}` : ''}`,
    type: 'warning',
    link: '/portal/subscription',
  });
  await recordAudit(conn, actor, {
    action: 'subscription.cancelled',
    entityType: 'subscription',
    entityId: sub.id,
    description: `Subscription ${sub.subscription_code} cancelled${reason ? ` — ${reason}` : ''}`,
    newValues: { status: 'cancelled', reason },
  });

  return { plan_name: plan.name, payment_status: finance.payment_status, paid: finance.paid, balance: finance.balance };
}

/* ------------------------------------------------------------------ */
/* Subscription business API                                          */
/* ------------------------------------------------------------------ */

async function getSubscriptionDetail(id, executor = pool, { customerId = null } = {}) {
  const sub = await findSubscriptionById(executor, Number(id));
  if (!sub || (customerId && sub.user_id !== Number(customerId))) {
    throw new AppError(404, 'Subscription not found.');
  }
  const [invoices, payments, history, requests] = await Promise.all([
    listInvoicesBySubscription(executor, sub.id),
    exec(executor, `${PAYMENT_SELECT} WHERE pay.subscription_id = ? ORDER BY pay.paid_at DESC, pay.id DESC`, [sub.id]),
    getHistory(executor, sub.id),
    exec(
      executor,
      `${REQUEST_SELECT} WHERE r.subscription_id = ? ORDER BY FIELD(r.status, 'pending', 'approved', 'rejected'), r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`,
      [sub.id, 100, 0]
    ),
  ]);
  return { ...sub, invoices, payments, history, requests };
}

async function createSubscriptionRequest(data, actor) {
  return withTransaction(async (conn) => {
    const rules = await getRules(conn);
    const targetId = actor.role === 'customer' ? actor.id : Number(data.user_id);
    if (!targetId) throw new AppError(422, 'Please select a customer.');

    const customer = await execOne(
      conn,
      `SELECT u.id, u.role_id, r.name AS role, u.name, u.email, u.phone, u.status
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND r.name = 'customer' LIMIT 1`,
      [targetId]
    );
    if (!customer) throw new AppError(404, 'Customer not found.');
    if (customer.status !== 'active') throw new AppError(422, 'Memberships cannot be requested for an inactive customer.');

    const plan = await findActivePlan(conn, data.plan_id);
    if (!plan) throw new AppError(422, 'The selected membership plan is not available.');

    const price = toNumber(plan.price);
    let coupon = null;
    let discount = 0;
    if (data.coupon_code) {
      coupon = await lockCouponByCode(conn, normalizeCode(data.coupon_code));
      const computed = computeDiscount(coupon, price, new Date());
      discount = computed.discount;
      const consumed = await incrementCouponUsage(conn, coupon.id);
      if (!consumed) throw new AppError(422, 'This coupon has reached its usage limit.');
    }
    const total = round2(price - discount);

    const subscriptionCode = await nextDocumentNumber(conn, { name: 'subscription', prefix: rules.subscription_prefix });
    const subscriptionId = await createSubscriptionRow(conn, {
      subscription_code: subscriptionCode,
      user_id: targetId,
      plan_id: plan.id,
      coupon_id: coupon ? coupon.id : null,
      total_amount: total,
      notes: data.notes || null,
      created_by: actor.id || null,
    });

    const invoice = await issueInvoice(conn, {
      subscriptionId,
      customerId: targetId,
      amount: total,
      invoiceType: 'new_membership',
      description: `${plan.name} membership — ${plan.duration_value} ${plan.duration_unit}`,
      discountAmount: discount,
      notes: data.notes || null,
      actorId: actor.id || null,
      rules,
    });
    if (coupon) {
      await addCouponRedemption(conn, {
        coupon_id: coupon.id,
        user_id: targetId,
        subscription_id: subscriptionId,
        discount_amount: discount,
      });
    }
    await syncFinancials(conn, subscriptionId);

    await addHistory(conn, {
      subscription_id: subscriptionId,
      action: 'created',
      to_status: 'pending',
      to_plan_id: plan.id,
      notes: `Membership request created for ${plan.name}${
        coupon ? ` with coupon ${coupon.code} (discount ₹${formatINR(discount)})` : ''
      }`,
      performed_by: actor.id || null,
    });
    await notify(conn, targetId, {
      title: 'Membership request received',
      message: `Your request for ${plan.name} (${subscriptionCode}) has been received. Invoice ${invoice.invoice_no} for ₹${formatINR(total)} is now available.`,
      type: 'info',
      link: '/portal/subscription',
    });
    if (actor.role === 'customer') {
      await notifyStaff(conn, 'subscriptions.manage', {
        title: 'New membership request',
        message: `${customer.name} requested the ${plan.name} plan (${subscriptionCode}).`,
        type: 'info',
        link: `/admin/subscriptions/${subscriptionId}`,
      });
    }
    await recordAudit(conn, actor, {
      action: 'subscription.created',
      entityType: 'subscription',
      entityId: subscriptionId,
      description: `Membership request ${subscriptionCode} created for ${customer.name} — ${plan.name} (₹${formatINR(total)})`,
      newValues: { plan_id: plan.id, user_id: targetId, total, discount, coupon: coupon ? coupon.code : null },
    });

    return getSubscriptionDetail(subscriptionId, conn);
  });
}

async function approveSubscription(id, { note = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    if (sub.status !== 'pending') {
      throw new AppError(409, `Only pending membership requests can be approved. This subscription is ${sub.status}.`);
    }
    if (sub.approved_at) throw new AppError(409, 'This membership request has already been approved.');
    const plan = await findPlanById(conn, sub.plan_id);
    const rules = await getRules(conn);

    await updateSubscriptionRow(conn, sub.id, { approved_by: actor.id || null, approved_at: nowMysql() });
    await addHistory(conn, {
      subscription_id: sub.id,
      action: 'approved',
      from_status: 'pending',
      to_status: 'pending',
      from_plan_id: sub.plan_id,
      to_plan_id: sub.plan_id,
      notes: note || 'Membership request approved',
      performed_by: actor.id || null,
    });
    await recordAudit(conn, actor, {
      action: 'subscription.approved',
      entityType: 'subscription',
      entityId: sub.id,
      description: `Subscription ${sub.subscription_code} approved (${plan.name})`,
      newValues: { note, activation_mode: rules.activation_mode },
    });

    const finance = await syncFinancials(conn, sub.id);
    const shouldActivate =
      rules.activation_mode === 'on_approval' ||
      (rules.activation_mode === 'on_full_payment' && finance.payment_status === 'paid');

    if (shouldActivate) {
      const reason =
        rules.activation_mode === 'on_approval'
          ? 'Activated on approval'
          : 'Payment already settled — activated on approval';
      await activateInternal(conn, sub, actor, reason);
    } else {
      const message =
        rules.activation_mode === 'manual'
          ? `Your ${plan.name} membership request was approved. An administrator will activate it shortly.`
          : `Your ${plan.name} membership request was approved. Pay the outstanding balance of ₹${formatINR(
              finance.balance
            )} to activate it.`;
      await notify(conn, sub.user_id, {
        title: 'Membership request approved',
        message,
        type: 'info',
        link: '/portal/subscription',
      });
    }
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function rejectSubscription(id, { reason = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    if (sub.status !== 'pending') {
      throw new AppError(409, 'Only pending membership requests can be declined. Use cancel for approved memberships.');
    }
    if (toNumber(sub.amount_paid) > 0) {
      throw new AppError(409, 'Payments have already been recorded for this request. Cancel the membership instead.');
    }
    const plan = await findPlanById(conn, sub.plan_id);
    await conn.execute(
      `UPDATE invoices SET status = 'cancelled', cancelled_at = NOW() WHERE subscription_id = ? AND status IN ('unpaid', 'partially_paid')`,
      [sub.id]
    );
    await updateSubscriptionRow(conn, sub.id, {
      status: 'cancelled',
      cancelled_at: nowMysql(),
      cancellation_reason: reason || 'Membership request declined',
    });
    await syncFinancials(conn, sub.id);
    await addHistory(conn, {
      subscription_id: sub.id,
      action: 'rejected',
      from_status: 'pending',
      to_status: 'cancelled',
      from_plan_id: plan.id,
      to_plan_id: plan.id,
      notes: `Membership request declined${reason ? ` — ${reason}` : ''}`,
      performed_by: actor.id || null,
    });
    await notify(conn, sub.user_id, {
      title: 'Membership request declined',
      message: `Your ${plan.name} membership request was declined.${reason ? ` Reason: ${reason}` : ''}`,
      type: 'warning',
      link: '/portal/subscription',
    });
    await recordAudit(conn, actor, {
      action: 'subscription.rejected',
      entityType: 'subscription',
      entityId: sub.id,
      description: `Subscription request ${sub.subscription_code} declined${reason ? ` — ${reason}` : ''}`,
      newValues: { reason },
    });
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function activateSubscription(id, { note = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    if (sub.status === 'active') throw new AppError(409, 'This membership is already active.');
    if (sub.status !== 'pending') {
      throw new AppError(409, `Only pending memberships can be activated. This subscription is ${sub.status}.`);
    }
    if (!sub.approved_at) throw new AppError(409, 'Approve the membership request before activating it.');
    await activateInternal(conn, sub, actor, note || 'Manually activated by admin');
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function renewSubscription(id, { note = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    if (sub.status !== 'active' && sub.status !== 'expired') {
      throw new AppError(
        409,
        sub.status === 'pending'
          ? 'Pending memberships must be approved and activated before renewal.'
          : 'Cancelled memberships cannot be renewed.'
      );
    }
    await renewInternal(conn, sub, actor, { note });
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function changeSubscriptionPlan(id, { plan_id, note = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    const newPlan = await findActivePlan(conn, plan_id);
    if (!newPlan) throw new AppError(422, 'The selected plan is not available.');
    await changePlanInternal(conn, sub, newPlan, actor, { note });
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function cancelSubscription(id, { reason = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    await cancelInternal(conn, sub, { reason: reason || 'Cancelled by administrator' }, actor);
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function listSubscriptions(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listSubscriptionRows(executor, {
    search: query.search,
    status: query.status,
    payment_status: query.payment_status,
    plan_id: query.plan_id,
    user_id: query.user_id,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

/** Sweep active subscriptions whose expiry date has passed and mark them expired. */
async function expireOverdueSubscriptions(actor = { id: null, name: 'System', role: 'system', ip: null }) {
  return withTransaction(async (conn) => {
    const today = todayStr();
    const lapsed = await findLapsed(conn, today);
    let expired = 0;
    for (const candidate of lapsed) {
      // eslint-disable-next-line no-await-in-loop
      const sub = await lockSubscriptionById(conn, candidate.id);
      if (!sub || sub.status !== 'active' || sub.expiry_date >= today) continue;
      // eslint-disable-next-line no-await-in-loop
      await updateSubscriptionRow(conn, sub.id, { status: 'expired' });
      // eslint-disable-next-line no-await-in-loop
      await addHistory(conn, {
        subscription_id: sub.id,
        action: 'expired',
        from_status: 'active',
        to_status: 'expired',
        from_plan_id: sub.plan_id,
        to_plan_id: sub.plan_id,
        notes: `Membership expired on ${sub.expiry_date}`,
        performed_by: null,
      });
      // eslint-disable-next-line no-await-in-loop
      await notify(conn, sub.user_id, {
        title: 'Membership expired',
        message: `Your membership (${sub.subscription_code}) expired on ${sub.expiry_date}. Renew to continue enjoying member benefits.`,
        type: 'warning',
        link: '/portal/subscription',
      });
      // eslint-disable-next-line no-await-in-loop
      await recordAudit(conn, actor, {
        action: 'subscription.expired',
        entityType: 'subscription',
        entityId: sub.id,
        description: `Subscription ${sub.subscription_code} expired on ${sub.expiry_date}`,
      });
      expired += 1;
    }
    return { expired, checked_at: nowMysql() };
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listSubscriptionsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listSubscriptions(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getSubscriptionHandler = asyncHandler(async (req, res) =>
  sendSuccess(res, await getSubscriptionDetail(req.params.id))
);

const createSubscriptionHandler = asyncHandler(async (req, res) => {
  const data = await createSubscriptionRequest(req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request created successfully.', 201);
});

const approveSubscriptionHandler = asyncHandler(async (req, res) => {
  const data = await approveSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request approved.');
});

const rejectSubscriptionHandler = asyncHandler(async (req, res) => {
  const data = await rejectSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership request declined.');
});

const activateSubscriptionHandler = asyncHandler(async (req, res) => {
  const data = await activateSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership activated successfully.');
});

const renewSubscriptionHandler = asyncHandler(async (req, res) => {
  const data = await renewSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership renewed successfully.');
});

const changeSubscriptionPlanHandler = asyncHandler(async (req, res) => {
  const data = await changeSubscriptionPlan(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership plan changed successfully.');
});

const cancelSubscriptionHandler = asyncHandler(async (req, res) => {
  const data = await cancelSubscription(req.params.id, req.body, getActor(req));
  return sendSuccess(res, data, 'Membership cancelled.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /subscriptions:
 *   get:
 *     tags: [Subscriptions]
 *     summary: List subscriptions with filters (subscriptions.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [pending, active, expired, cancelled] } }
 *       - { name: payment_status, in: query, schema: { type: string, enum: [unpaid, partially_paid, paid] } }
 *       - { name: plan_id, in: query, schema: { type: integer } }
 *       - { name: user_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated subscriptions, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Subscription' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Subscriptions]
 *     summary: Create a pending membership request for a customer (subscriptions.manage)
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [user_id, plan_id], properties: { user_id: { type: integer }, plan_id: { type: integer }, coupon_code: { type: string }, notes: { type: string } } } } }
 *     responses:
 *       201: { description: Pending subscription with invoice, content: { application/json: { schema: { type: object, properties: { data: { $ref: '#/components/schemas/Subscription' } } } } } }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('subscriptions.view'), validate({ query: v.listSubscriptionsQuery }), listSubscriptionsHandler);
router.post('/', requirePermission('subscriptions.manage'), validate({ body: v.createSubscriptionSchema }), createSubscriptionHandler);

/**
 * @openapi
 * /subscriptions/{id}:
 *   get:
 *     tags: [Subscriptions]
 *     summary: Subscription detail with invoices, payments, history and requests (subscriptions.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Subscription detail }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id', requirePermission('subscriptions.view'), validate({ params: idParam }), getSubscriptionHandler);

/**
 * @openapi
 * /subscriptions/{id}/approve:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Approve a pending membership request (subscriptions.manage). Activation follows the configured activation mode.
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { note: { type: string } } } } } }
 *     responses:
 *       200: { description: Approved subscription detail }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/approve', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.noteSchema }), approveSubscriptionHandler);

/**
 * @openapi
 * /subscriptions/{id}/reject:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Decline a pending unpaid membership request (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [reason], properties: { reason: { type: string } } } } } }
 *     responses:
 *       200: { description: Request declined and voided }
 *       409: { description: Payments already recorded or not pending }
 */
router.post('/:id/reject', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.rejectSchema }), rejectSubscriptionHandler);

/**
 * @openapi
 * /subscriptions/{id}/activate:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Manually activate an approved pending membership (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { note: { type: string } } } } } }
 *     responses:
 *       200: { description: Activated subscription }
 *       409: { description: Not approved / already active }
 */
router.post('/:id/activate', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.noteSchema }), activateSubscriptionHandler);

/**
 * @openapi
 * /subscriptions/{id}/renew:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Manually renew an active or expired membership (subscriptions.manage or renewals.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { note: { type: string } } } } } }
 *     responses:
 *       200: { description: Renewed subscription with renewal invoice }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/renew', requireAnyPermission('subscriptions.manage', 'renewals.manage'), validate({ params: idParam, body: v.noteSchema }), renewSubscriptionHandler);

/**
 * @openapi
 * /subscriptions/{id}/change-plan:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Immediately upgrade or downgrade an active membership (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [plan_id], properties: { plan_id: { type: integer }, note: { type: string } } } } } }
 *     responses:
 *       200: { description: Subscription with the new plan }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/change-plan', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.changePlanSchema }), changeSubscriptionPlanHandler);

/**
 * @openapi
 * /subscriptions/{id}/cancel:
 *   post:
 *     tags: [Subscriptions]
 *     summary: Cancel a membership and void open invoices (subscriptions.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { required: true, content: { application/json: { schema: { type: object, required: [reason], properties: { reason: { type: string } } } } } }
 *     responses:
 *       200: { description: Cancelled subscription }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.post('/:id/cancel', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.cancelSchema }), cancelSubscriptionHandler);

module.exports = {
  router,
  EPSILON,
  // queries
  findSubscriptionById,
  lockSubscriptionById,
  createSubscriptionRow,
  updateSubscriptionRow,
  listSubscriptionRows,
  addHistory,
  getHistory,
  upcomingRenewals,
  expiredList,
  listSubscriptionsByUser,
  findLapsed,
  // lifecycle internals
  syncFinancials,
  issueInvoice,
  activateInternal,
  renewInternal,
  changePlanInternal,
  cancelInternal,
  // public API
  getSubscriptionDetail,
  createSubscriptionRequest,
  approveSubscription,
  rejectSubscription,
  activateSubscription,
  renewSubscription,
  changeSubscriptionPlan,
  cancelSubscription,
  listSubscriptions,
  expireOverdueSubscriptions,
  listSubscriptionsHandler,
  getSubscriptionHandler,
  createSubscriptionHandler,
  approveSubscriptionHandler,
  rejectSubscriptionHandler,
  activateSubscriptionHandler,
  renewSubscriptionHandler,
  changeSubscriptionPlanHandler,
  cancelSubscriptionHandler,
};
