const { pool, withTransaction, execOne } = require('../config/db');
const subscriptionModel = require('../models/subscriptionModel');
const planModel = require('../models/planModel');
const invoiceModel = require('../models/invoiceModel');
const paymentModel = require('../models/paymentModel');
const requestModel = require('../models/requestModel');
const couponModel = require('../models/couponModel');
const userModel = require('../models/userModel');
const notificationModel = require('../models/notificationModel');
const settingsService = require('./settingsService');
const couponService = require('./couponService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');
const { round2, toNumber, formatINR } = require('../utils/money');
const { todayStr, nowMysql, addDays, calculateExpiry, diffDays } = require('../utils/dates');
const { nextDocumentNumber } = require('../utils/sequence');
const { requestTypeLabel } = require('../utils/labels');

const EPSILON = 0.004;

/* ------------------------------------------------------------------ */
/* Internal helpers (all accept a transaction connection)               */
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

  await subscriptionModel.update(conn, subscriptionId, {
    total_amount: total,
    amount_paid: paid,
    balance_amount: balance,
    payment_status: paymentStatus,
  });
  return { total, paid, balance, payment_status: paymentStatus };
}

/** Issue an invoice for a subscription event. Returns the created invoice. */
async function issueInvoice(conn, { subscriptionId, customerId, amount, invoiceType, description, discountAmount = 0, notes = null, actorId = null, rules, issueDate = todayStr() }) {
  const total = round2(amount);
  const invoiceNo = await nextDocumentNumber(conn, { name: 'invoice', prefix: rules.invoice_prefix });
  const dueDate = addDays(issueDate, rules.invoice_due_days);
  const id = await invoiceModel.create(conn, {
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
    await invoiceModel.update(conn, id, { status: 'paid', paid_at: nowMysql() });
  }
  return { id, invoice_no: invoiceNo, amount: total, due_date: dueDate, status: total <= EPSILON ? 'paid' : 'unpaid' };
}

/** Move a pending subscription to active and compute its validity window. */
async function activateInternal(conn, sub, actor, note = '') {
  const plan = await planModel.findById(conn, sub.plan_id);
  const today = todayStr();
  const expiry = calculateExpiry(today, plan.duration_value, plan.duration_unit);
  await subscriptionModel.update(conn, sub.id, {
    status: 'active',
    start_date: today,
    expiry_date: expiry,
    activated_at: nowMysql(),
    cancelled_at: null,
    cancellation_reason: null,
  });
  await subscriptionModel.addHistory(conn, {
    subscription_id: sub.id,
    action: 'activated',
    from_status: sub.status,
    to_status: 'active',
    from_plan_id: sub.plan_id,
    to_plan_id: sub.plan_id,
    notes: `Active from ${today} to ${expiry}${note ? ` — ${note}` : ''}`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notificationService.notify(conn, sub.user_id, {
    title: 'Membership activated',
    message: `Your ${plan.name} membership is active from ${today} to ${expiry}.`,
    type: 'success',
    link: '/portal/subscription',
  });
  await auditService.record(conn, actor, {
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
  const plan = await planModel.findById(conn, sub.plan_id);
  const rules = await settingsService.getRules(conn);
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
  await subscriptionModel.update(conn, sub.id, updates);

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

  await subscriptionModel.addHistory(conn, {
    subscription_id: sub.id,
    action: 'renewed',
    from_status: previousStatus,
    to_status: 'active',
    from_plan_id: sub.plan_id,
    to_plan_id: sub.plan_id,
    notes: `Renewed ${plan.name} for ${periodStart} to ${newExpiry}${note ? ` — ${note}` : ''}`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notificationService.notify(conn, sub.user_id, {
    title: 'Membership renewed',
    message: `Your ${plan.name} membership is now valid until ${newExpiry}. Invoice ${invoice.invoice_no} for ₹${formatINR(invoice.amount)} has been issued.`,
    type: 'success',
    link: '/portal/subscription',
  });
  await auditService.record(conn, actor, {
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
  const oldPlan = await planModel.findById(conn, sub.plan_id);
  if (oldPlan.id === newPlan.id) {
    throw new AppError(422, `The membership is already on the ${newPlan.name} plan.`);
  }
  const rules = await settingsService.getRules(conn);
  const priceDiff = round2(toNumber(newPlan.price) - toNumber(oldPlan.price));
  const type = requestType || (priceDiff > 0 ? 'upgrade' : 'downgrade');
  const today = todayStr();
  const expiry = calculateExpiry(today, newPlan.duration_value, newPlan.duration_unit);
  const charge = type === 'upgrade' && priceDiff > 0 ? priceDiff : 0;

  await subscriptionModel.update(conn, sub.id, { plan_id: newPlan.id, start_date: today, expiry_date: expiry });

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
  await subscriptionModel.addHistory(conn, {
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
  await notificationService.notify(conn, sub.user_id, {
    title: `Plan ${type === 'upgrade' ? 'upgraded' : 'downgraded'}`,
    message: `Your membership has been changed from ${oldPlan.name} to ${newPlan.name}. It is now valid until ${expiry}.${
      charge > 0 ? ` An upgrade invoice of ₹${formatINR(charge)} has been issued.` : ''
    }`,
    type: 'success',
    link: '/portal/subscription',
  });
  await auditService.record(conn, actor, {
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
  const plan = await planModel.findById(conn, sub.plan_id);
  const previousStatus = sub.status;

  await conn.execute(
    `UPDATE invoices SET status = 'cancelled', cancelled_at = NOW() WHERE subscription_id = ? AND status IN ('unpaid', 'partially_paid')`,
    [sub.id]
  );
  await subscriptionModel.update(conn, sub.id, {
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
  await subscriptionModel.addHistory(conn, {
    subscription_id: sub.id,
    action: 'cancelled',
    from_status: previousStatus,
    to_status: 'cancelled',
    from_plan_id: plan.id,
    to_plan_id: plan.id,
    notes: `Membership cancelled${reason ? ` — ${reason}` : ''}. Any unpaid invoices were voided.`,
    performed_by: actor && actor.id ? actor.id : null,
  });
  await notificationService.notify(conn, sub.user_id, {
    title: 'Membership cancelled',
    message: `Your ${plan.name} membership has been cancelled.${reason ? ` Reason: ${reason}` : ''}`,
    type: 'warning',
    link: '/portal/subscription',
  });
  await auditService.record(conn, actor, {
    action: 'subscription.cancelled',
    entityType: 'subscription',
    entityId: sub.id,
    description: `Subscription ${sub.subscription_code} cancelled${reason ? ` — ${reason}` : ''}`,
    newValues: { status: 'cancelled', reason },
  });

  return { plan_name: plan.name, payment_status: finance.payment_status, paid: finance.paid, balance: finance.balance };
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

async function getSubscriptionDetail(id, executor = pool, { customerId = null } = {}) {
  const sub = await subscriptionModel.findById(executor, Number(id));
  if (!sub || (customerId && sub.user_id !== Number(customerId))) {
    throw new AppError(404, 'Subscription not found.');
  }
  const [invoices, payments, history, requests] = await Promise.all([
    invoiceModel.listBySubscription(executor, sub.id),
    paymentModel.listBySubscription(executor, sub.id),
    subscriptionModel.getHistory(executor, sub.id),
    requestModel.list(executor, { subscription_id: sub.id, offset: 0, limit: 100 }),
  ]);
  return { ...sub, invoices, payments, history, requests: requests.rows };
}

async function createSubscriptionRequest(data, actor) {
  return withTransaction(async (conn) => {
    const rules = await settingsService.getRules(conn);
    const targetId = actor.role === 'customer' ? actor.id : Number(data.user_id);
    if (!targetId) throw new AppError(422, 'Please select a customer.');

    const customer = await userModel.findCustomerById(conn, targetId);
    if (!customer) throw new AppError(404, 'Customer not found.');
    if (customer.status !== 'active') throw new AppError(422, 'Memberships cannot be requested for an inactive customer.');

    const plan = await planModel.findActive(conn, data.plan_id);
    if (!plan) throw new AppError(422, 'The selected membership plan is not available.');

    const price = toNumber(plan.price);
    let coupon = null;
    let discount = 0;
    if (data.coupon_code) {
      coupon = await couponModel.lockByCode(conn, couponService.normalizeCode(data.coupon_code));
      const computed = couponService.computeDiscount(coupon, price, new Date());
      discount = computed.discount;
      const consumed = await couponModel.incrementUsage(conn, coupon.id);
      if (!consumed) throw new AppError(422, 'This coupon has reached its usage limit.');
    }
    const total = round2(price - discount);

    const subscriptionCode = await nextDocumentNumber(conn, { name: 'subscription', prefix: rules.subscription_prefix });
    const subscriptionId = await subscriptionModel.create(conn, {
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
      await couponModel.addRedemption(conn, {
        coupon_id: coupon.id,
        user_id: targetId,
        subscription_id: subscriptionId,
        discount_amount: discount,
      });
    }
    await syncFinancials(conn, subscriptionId);

    await subscriptionModel.addHistory(conn, {
      subscription_id: subscriptionId,
      action: 'created',
      to_status: 'pending',
      to_plan_id: plan.id,
      notes: `Membership request created for ${plan.name}${
        coupon ? ` with coupon ${coupon.code} (discount ₹${formatINR(discount)})` : ''
      }`,
      performed_by: actor.id || null,
    });
    await notificationService.notify(conn, targetId, {
      title: 'Membership request received',
      message: `Your request for ${plan.name} (${subscriptionCode}) has been received. Invoice ${invoice.invoice_no} for ₹${formatINR(total)} is now available.`,
      type: 'info',
      link: '/portal/subscription',
    });
    if (actor.role === 'customer') {
      await notificationService.notifyStaff(conn, 'subscriptions.manage', {
        title: 'New membership request',
        message: `${customer.name} requested the ${plan.name} plan (${subscriptionCode}).`,
        type: 'info',
        link: `/admin/subscriptions/${subscriptionId}`,
      });
    }
    await auditService.record(conn, actor, {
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
    const sub = await subscriptionModel.lockById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    if (sub.status !== 'pending') {
      throw new AppError(409, `Only pending membership requests can be approved. This subscription is ${sub.status}.`);
    }
    if (sub.approved_at) throw new AppError(409, 'This membership request has already been approved.');
    const plan = await planModel.findById(conn, sub.plan_id);
    const rules = await settingsService.getRules(conn);

    await subscriptionModel.update(conn, sub.id, { approved_by: actor.id || null, approved_at: nowMysql() });
    await subscriptionModel.addHistory(conn, {
      subscription_id: sub.id,
      action: 'approved',
      from_status: 'pending',
      to_status: 'pending',
      from_plan_id: sub.plan_id,
      to_plan_id: sub.plan_id,
      notes: note || 'Membership request approved',
      performed_by: actor.id || null,
    });
    await auditService.record(conn, actor, {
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
      await notificationService.notify(conn, sub.user_id, {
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
    const sub = await subscriptionModel.lockById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    if (sub.status !== 'pending') {
      throw new AppError(409, 'Only pending membership requests can be declined. Use cancel for approved memberships.');
    }
    if (toNumber(sub.amount_paid) > 0) {
      throw new AppError(409, 'Payments have already been recorded for this request. Cancel the membership instead.');
    }
    const plan = await planModel.findById(conn, sub.plan_id);
    await conn.execute(
      `UPDATE invoices SET status = 'cancelled', cancelled_at = NOW() WHERE subscription_id = ? AND status IN ('unpaid', 'partially_paid')`,
      [sub.id]
    );
    await subscriptionModel.update(conn, sub.id, {
      status: 'cancelled',
      cancelled_at: nowMysql(),
      cancellation_reason: reason || 'Membership request declined',
    });
    await syncFinancials(conn, sub.id);
    await subscriptionModel.addHistory(conn, {
      subscription_id: sub.id,
      action: 'rejected',
      from_status: 'pending',
      to_status: 'cancelled',
      from_plan_id: plan.id,
      to_plan_id: plan.id,
      notes: `Membership request declined${reason ? ` — ${reason}` : ''}`,
      performed_by: actor.id || null,
    });
    await notificationService.notify(conn, sub.user_id, {
      title: 'Membership request declined',
      message: `Your ${plan.name} membership request was declined.${reason ? ` Reason: ${reason}` : ''}`,
      type: 'warning',
      link: '/portal/subscription',
    });
    await auditService.record(conn, actor, {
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
    const sub = await subscriptionModel.lockById(conn, Number(id));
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
    const sub = await subscriptionModel.lockById(conn, Number(id));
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
    const sub = await subscriptionModel.lockById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    const newPlan = await planModel.findActive(conn, plan_id);
    if (!newPlan) throw new AppError(422, 'The selected plan is not available.');
    await changePlanInternal(conn, sub, newPlan, actor, { note });
    return getSubscriptionDetail(sub.id, conn);
  });
}

async function cancelSubscription(id, { reason = null } = {}, actor) {
  return withTransaction(async (conn) => {
    const sub = await subscriptionModel.lockById(conn, Number(id));
    if (!sub) throw new AppError(404, 'Subscription not found.');
    await cancelInternal(conn, sub, { reason: reason || 'Cancelled by administrator' }, actor);
    return getSubscriptionDetail(sub.id, conn);
  });
}

/** Create a customer-initiated request: renewal | change (upgrade/downgrade) | cancellation. */
async function createRequest(customerId, subscriptionId, data, actor) {
  return withTransaction(async (conn) => {
    const sub = await subscriptionModel.lockById(conn, Number(subscriptionId));
    if (!sub || sub.user_id !== Number(customerId)) throw new AppError(404, 'Subscription not found.');
    const plan = await planModel.findById(conn, sub.plan_id);

    let requestType;
    let requestedPlanId = null;
    let historyAction;
    let staffPermission;
    let staffLink;
    let staffTitle;

    if (data.type === 'renewal') {
      if (sub.status !== 'active' && sub.status !== 'expired') {
        throw new AppError(
          409,
          sub.status === 'pending'
            ? 'Your membership must be activated before it can be renewed.'
            : 'Cancelled memberships cannot be renewed.'
        );
      }
      const dup = await requestModel.findPending(conn, sub.id, ['renewal']);
      if (dup) throw new AppError(409, 'A renewal request is already pending for this membership.');
      requestType = 'renewal';
      historyAction = 'renewal_requested';
      staffPermission = 'renewals.manage';
      staffLink = '/admin/renewals?tab=requests';
      staffTitle = 'Renewal request';
    } else if (data.type === 'change') {
      if (sub.status !== 'active') throw new AppError(409, 'Only active memberships can change plans.');
      const newPlan = await planModel.findActive(conn, data.requested_plan_id);
      if (!newPlan) throw new AppError(422, 'The selected plan is not available.');
      if (newPlan.id === sub.plan_id) throw new AppError(422, `You are already subscribed to the ${newPlan.name} plan.`);
      const dup = await requestModel.findPending(conn, sub.id, ['upgrade', 'downgrade']);
      if (dup) throw new AppError(409, 'A plan change request is already pending for this membership.');
      requestType = toNumber(newPlan.price) > toNumber(plan.price) ? 'upgrade' : 'downgrade';
      requestedPlanId = newPlan.id;
      historyAction = 'plan_change_requested';
      staffPermission = 'subscriptions.manage';
      staffLink = `/admin/subscriptions/${sub.id}?tab=requests`;
      staffTitle = `${requestType === 'upgrade' ? 'Upgrade' : 'Downgrade'} request`;
    } else if (data.type === 'cancellation') {
      if (sub.status !== 'pending' && sub.status !== 'active') {
        throw new AppError(409, 'Only pending or active memberships can be cancelled.');
      }
      const dup = await requestModel.findPending(conn, sub.id, ['cancellation']);
      if (dup) throw new AppError(409, 'A cancellation request is already pending for this membership.');
      requestType = 'cancellation';
      historyAction = 'cancellation_requested';
      staffPermission = 'subscriptions.manage';
      staffLink = `/admin/subscriptions/${sub.id}?tab=requests`;
      staffTitle = 'Cancellation request';
    } else {
      throw new AppError(422, 'Invalid request type.');
    }

    const requestId = await requestModel.create(conn, {
      subscription_id: sub.id,
      customer_id: customerId,
      request_type: requestType,
      requested_plan_id: requestedPlanId,
      reason: data.reason || null,
    });
    await subscriptionModel.addHistory(conn, {
      subscription_id: sub.id,
      action: historyAction,
      from_status: sub.status,
      to_status: sub.status,
      from_plan_id: sub.plan_id,
      to_plan_id: requestedPlanId || sub.plan_id,
      notes: `${staffTitle} submitted by customer${data.reason ? `: ${data.reason}` : ''}`,
      performed_by: actor.id || null,
    });
    await notificationService.notifyStaff(conn, staffPermission, {
      title: staffTitle,
      message: `${actor.name} submitted a ${requestType} request for ${sub.subscription_code}.`,
      type: 'warning',
      link: staffLink,
    });
    await auditService.record(conn, actor, {
      action: 'request.created',
      entityType: 'subscription_request',
      entityId: requestId,
      description: `${requestTypeLabel(requestType)} request created for ${sub.subscription_code}`,
      newValues: { request_type: requestType, subscription_id: sub.id, requested_plan_id: requestedPlanId },
    });
    return requestModel.findById(conn, requestId);
  });
}

async function reviewRequest(requestId, { action, admin_remarks = null }, actor) {
  return withTransaction(async (conn) => {
    const request = await requestModel.lockById(conn, Number(requestId));
    if (!request) throw new AppError(404, 'Request not found.');
    if (request.status !== 'pending') throw new AppError(409, 'This request has already been reviewed.');
    const sub = await subscriptionModel.lockById(conn, request.subscription_id);
    if (!sub) throw new AppError(404, 'Subscription not found.');
    const label = requestTypeLabel(request.request_type);

    if (action === 'reject') {
      await requestModel.update(conn, request.id, {
        status: 'rejected',
        reviewed_by: actor.id || null,
        reviewed_at: nowMysql(),
        admin_remarks: admin_remarks || null,
      });
      await subscriptionModel.addHistory(conn, {
        subscription_id: sub.id,
        action: 'request_rejected',
        from_status: sub.status,
        to_status: sub.status,
        notes: `${label} request declined${admin_remarks ? ` — ${admin_remarks}` : ''}`,
        performed_by: actor.id || null,
      });
      await notificationService.notify(conn, request.customer_id, {
        title: `${label} request declined`,
        message: `Your ${request.request_type} request for ${sub.subscription_code} was declined.${admin_remarks ? ` Remarks: ${admin_remarks}` : ''}`,
        type: 'warning',
        link: '/portal/subscription',
      });
      await auditService.record(conn, actor, {
        action: 'request.rejected',
        entityType: 'subscription_request',
        entityId: request.id,
        description: `${label} request rejected for ${sub.subscription_code}`,
        newValues: { admin_remarks },
      });
      return requestModel.findById(conn, request.id);
    }

    const reviewed = {
      status: 'approved',
      reviewed_by: actor.id || null,
      reviewed_at: nowMysql(),
      admin_remarks: admin_remarks || null,
    };
    let outcome;

    if (request.request_type === 'renewal') {
      outcome = await renewInternal(conn, sub, actor, { note: admin_remarks || null });
      await requestModel.update(conn, request.id, reviewed);
    } else if (request.request_type === 'upgrade' || request.request_type === 'downgrade') {
      if (!request.requested_plan_id) throw new AppError(422, 'The requested plan no longer exists.');
      const newPlan = await planModel.findById(conn, request.requested_plan_id);
      if (!newPlan) throw new AppError(422, 'The requested plan no longer exists.');
      if (newPlan.status !== 'active') throw new AppError(409, 'The requested plan is no longer active.');
      outcome = await changePlanInternal(conn, sub, newPlan, actor, {
        requestType: request.request_type,
        note: admin_remarks || null,
        excludeRequestId: request.id,
      });
      await requestModel.update(conn, request.id, reviewed);
    } else {
      // Cancellation: mark this request approved first so cancelInternal does
      // not reject it along with the other pending requests.
      await requestModel.update(conn, request.id, reviewed);
      const reason = admin_remarks
        ? `${request.reason || 'Cancelled on customer request'} — ${admin_remarks}`
        : request.reason || 'Cancelled on customer request';
      outcome = await cancelInternal(conn, sub, { reason, excludeRequestId: request.id }, actor);
    }

    await auditService.record(conn, actor, {
      action: 'request.approved',
      entityType: 'subscription_request',
      entityId: request.id,
      description: `${label} request approved for ${sub.subscription_code}`,
      newValues: { admin_remarks, outcome },
    });
    return requestModel.findById(conn, request.id);
  });
}

async function listRequests(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await requestModel.list(executor, {
    search: query.search,
    status: query.status,
    request_type: query.request_type,
    customer_id: query.customer_id,
    subscription_id: query.subscription_id,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function listSubscriptions(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await subscriptionModel.list(executor, {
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

async function listRenewalTracking(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const rules = await settingsService.getRules(executor);
  const today = todayStr();
  const windowDays = Math.min(90, Math.max(1, parseInt(query.days, 10) || rules.renewal_reminder_days));

  if (query.scope === 'expired') {
    const { rows, total } = await subscriptionModel.expiredList(executor, {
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
  const { rows, total } = await subscriptionModel.upcomingRenewals(executor, {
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
  const rules = await settingsService.getRules(executor);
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

/** Sweep active subscriptions whose expiry date has passed and mark them expired. */
async function expireOverdueSubscriptions(actor = { id: null, name: 'System', role: 'system', ip: null }) {
  return withTransaction(async (conn) => {
    const today = todayStr();
    const lapsed = await subscriptionModel.findLapsed(conn, today);
    let expired = 0;
    for (const candidate of lapsed) {
      // eslint-disable-next-line no-await-in-loop
      const sub = await subscriptionModel.lockById(conn, candidate.id);
      if (!sub || sub.status !== 'active' || sub.expiry_date >= today) continue;
      // eslint-disable-next-line no-await-in-loop
      await subscriptionModel.update(conn, sub.id, { status: 'expired' });
      // eslint-disable-next-line no-await-in-loop
      await subscriptionModel.addHistory(conn, {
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
      await notificationService.notify(conn, sub.user_id, {
        title: 'Membership expired',
        message: `Your membership (${sub.subscription_code}) expired on ${sub.expiry_date}. Renew to continue enjoying member benefits.`,
        type: 'warning',
        link: '/portal/subscription',
      });
      // eslint-disable-next-line no-await-in-loop
      await auditService.record(conn, actor, {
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
/* Customer portal helpers                                             */
/* ------------------------------------------------------------------ */

async function listPortalSubscriptions(customerId, executor = pool) {
  return subscriptionModel.listByUser(executor, customerId, { limit: 100 });
}

async function getPortalDashboard(customerId, executor = pool) {
  const today = todayStr();
  const [subscriptions, payments, pendingRequests, notifications] = await Promise.all([
    subscriptionModel.listByUser(executor, customerId, { limit: 100 }),
    paymentModel.listByCustomer(executor, customerId),
    requestModel.list(executor, { customer_id: customerId, status: 'pending', offset: 0, limit: 10 }),
    notificationModel.list(executor, customerId, { unread_only: false, offset: 0, limit: 5 }),
  ]);

  const active = subscriptions.find((s) => s.status === 'active') || null;
  const pending = subscriptions.find((s) => s.status === 'pending') || null;
  const current = active || pending || subscriptions[0] || null;

  const countBy = (status) => subscriptions.filter((s) => s.status === status).length;
  const outstanding = round2(
    subscriptions.filter((s) => ['pending', 'active', 'expired'].includes(s.status)).reduce((sum, s) => sum + toNumber(s.balance_amount), 0)
  );
  const totalPaid = round2(payments.reduce((sum, p) => sum + toNumber(p.amount), 0));

  return {
    current_subscription: current,
    active_subscription: active,
    pending_subscription: pending,
    stats: {
      total_memberships: subscriptions.length,
      active: countBy('active'),
      pending: countBy('pending'),
      expired: countBy('expired'),
      cancelled: countBy('cancelled'),
      outstanding_balance: outstanding,
      total_paid: totalPaid,
      days_remaining: active && active.expiry_date ? Math.max(0, diffDays(today, active.expiry_date) || 0) : null,
      pending_requests: Number(pendingRequests.total),
    },
    recent_payments: payments.slice(0, 5),
    pending_requests: pendingRequests.rows,
    notifications: notifications.rows,
    subscriptions,
    today,
  };
}

module.exports = {
  EPSILON,
  syncFinancials,
  issueInvoice,
  activateInternal,
  renewInternal,
  changePlanInternal,
  cancelInternal,
  getSubscriptionDetail,
  createSubscriptionRequest,
  approveSubscription,
  rejectSubscription,
  activateSubscription,
  renewSubscription,
  changeSubscriptionPlan,
  cancelSubscription,
  createRequest,
  reviewRequest,
  listRequests,
  listSubscriptions,
  listRenewalTracking,
  getRenewalSummary,
  expireOverdueSubscriptions,
  listPortalSubscriptions,
  getPortalDashboard,
};
