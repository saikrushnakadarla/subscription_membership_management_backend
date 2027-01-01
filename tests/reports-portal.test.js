const {
  api,
  auth,
  resetDatabase,
  loginAdmin,
  registerCustomer,
  createPlan,
  createCoupon,
  purchasePlan,
  approveSubscription,
  recordPayment,
  activeMembership,
  unique,
} = require('./helpers');
const { todayStr, addDays } = require('../utils/dates');

const binaryParser = (res, callback) => {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

const getPdf = (path, token) =>
  api().get(path).set(auth(token)).buffer(true).parse(binaryParser);

let admin;
let customerA;
let customerB;
let basic;
let premium;

/**
 * Scenario:
 *  - Customer A buys Basic (1000) with SAVE100 coupon → invoice 900; approve; pays 500 UPI + 400 cash → active, paid.
 *  - Customer B buys Premium (2000); approve; pays 1000 card → pending, partially paid, balance 1000.
 */
async function buildScenario() {
  await createCoupon(admin.token, { code: 'SAVE100', discount_type: 'fixed', discount_value: 100 });
  const subA = await purchasePlan(customerA.token, basic.id, { coupon_code: 'SAVE100' });
  await approveSubscription(admin.token, subA.id);
  const pay1 = await recordPayment(admin.token, { subscription_id: subA.id, amount: 500, method: 'upi', reference_no: unique('UPI') });
  const pay2 = await recordPayment(admin.token, { subscription_id: subA.id, amount: 400, method: 'cash' });
  if (pay1.status !== 201 || pay2.status !== 201) throw new Error('Scenario payments for A failed');

  const subB = await purchasePlan(customerB.token, premium.id);
  await approveSubscription(admin.token, subB.id);
  const pay3 = await recordPayment(admin.token, { subscription_id: subB.id, amount: 1000, method: 'card', reference_no: unique('CARD') });
  if (pay3.status !== 201) throw new Error('Scenario payment for B failed');

  return {
    subA,
    subB,
    invoiceA: subA.invoices[0],
    invoiceB: subB.invoices[0],
    paymentA1: pay1.body.data.payment,
    paymentA2: pay2.body.data.payment,
    paymentB1: pay3.body.data.payment,
  };
}

beforeEach(async () => {
  await resetDatabase();
  admin = await loginAdmin();
  customerA = await registerCustomer({ name: 'Aarav Sharma', email: 'aarav@example.com' });
  customerB = await registerCustomer({ name: 'Bhavna Patel', email: 'bhavna@example.com' });
  basic = await createPlan(admin.token, { name: 'Basic Plan', price: 1000, duration_value: 1, duration_unit: 'months' });
  premium = await createPlan(admin.token, { name: 'Premium Plan', price: 2000, duration_value: 1, duration_unit: 'months' });
});

describe('portal dashboard', () => {
  test('aggregates memberships, balances, payments and pending requests for the signed-in customer', async () => {
    const { subA } = await buildScenario();
    // A requests renewal of the active membership and buys another plan pending.
    const renewReq = await api().post(`/api/portal/subscriptions/${subA.id}/renewal-request`).set(auth(customerA.token)).send({ reason: 'Continue' });
    expect(renewReq.status).toBe(201);
    const extra = await purchasePlan(customerA.token, basic.id);

    const dash = await api().get('/api/portal/dashboard').set(auth(customerA.token));
    expect(dash.status).toBe(200);
    const d = dash.body.data;
    expect(d.current_subscription.id).toBe(subA.id);
    expect(d.active_subscription.id).toBe(subA.id);
    expect(d.pending_subscription.id).toBe(extra.id);
    expect(d.stats).toMatchObject({
      total_memberships: 2,
      active: 1,
      pending: 1,
      expired: 0,
      cancelled: 0,
      outstanding_balance: 1000,
      total_paid: 900,
      pending_requests: 1,
    });
    expect(d.stats.days_remaining).toBeGreaterThanOrEqual(0);
    expect(d.recent_payments).toHaveLength(2);
    expect(d.pending_requests).toHaveLength(1);
    expect(d.pending_requests[0]).toMatchObject({ request_type: 'renewal', status: 'pending' });
    expect(d.subscriptions).toHaveLength(2);
    expect(d.notifications.length).toBeGreaterThan(0);
    expect(d.today).toBe(todayStr());

    const subs = await api().get('/api/portal/subscriptions').set(auth(customerA.token));
    expect(subs.status).toBe(200);
    expect(subs.body.data).toHaveLength(2);
    expect(subs.body.data.every((s) => s.user_id === customerA.user.id)).toBe(true);
  });

  test('portal plans and plan detail expose active plans with benefits', async () => {
    const list = await api().get('/api/portal/plans').set(auth(customerA.token));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    const detail = await api().get(`/api/portal/plans/${basic.id}`).set(auth(customerA.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.features.map((f) => f.feature)).toEqual(['Feature A', 'Feature B']);
    const missing = await api().get('/api/portal/plans/999999').set(auth(customerA.token));
    expect(missing.status).toBe(404);
  });
});

describe('admin dashboard', () => {
  test('reflects revenue, subscription status counts and outstanding balances', async () => {
    await buildScenario();
    const res = await api().get('/api/dashboard').set(auth(admin.token));
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.stats).toMatchObject({
      total_members: 2,
      new_members_this_month: 2,
      active_subscriptions: 1,
      pending_subscriptions: 1,
      expired_subscriptions: 0,
      cancelled_subscriptions: 0,
      total_revenue: 1900,
      month_revenue: 1900,
      outstanding_balance: 1000,
      open_invoices: 1,
      open_invoice_amount: 1000,
      pending_requests: 0,
      activation_mode: 'on_full_payment',
      renewal_reminder_days: 7,
    });
    expect(d.subscription_status).toEqual({ pending: 1, active: 1, expired: 0, cancelled: 0 });
    expect(d.revenue_trend).toHaveLength(6);
    expect(d.revenue_trend[5].revenue).toBe(1900);
    expect(d.revenue_trend[5].payments).toBe(3);
    expect(d.plan_distribution).toHaveLength(2);
    const basicRow = d.plan_distribution.find((p) => p.name === 'Basic Plan');
    expect(basicRow).toMatchObject({ active_subscriptions: 1, outstanding: 0 });
    expect(d.recent_subscriptions).toHaveLength(2);
    expect(d.recent_payments).toHaveLength(3);
    expect(d.upcoming_renewals).toEqual([]); // reminders start 7 days before expiry
    expect(d.today).toBe(todayStr());
  });

  test('upcoming renewals on the dashboard follow the reminder window setting', async () => {
    const shortPlan = await createPlan(admin.token, { name: 'Short Plan', price: 300, duration_value: 5, duration_unit: 'days' });
    await activeMembership(admin.token, customerA, shortPlan);
    let res = await api().get('/api/dashboard').set(auth(admin.token));
    expect(res.body.data.stats.upcoming_renewals).toBe(1);
    expect(res.body.data.upcoming_renewals[0]).toMatchObject({ days_left: 4 });

    await api().put('/api/settings').set(auth(admin.token)).send({ renewal_reminder_days: 2 });
    res = await api().get('/api/dashboard').set(auth(admin.token));
    expect(res.body.data.stats.upcoming_renewals).toBe(0);
  });
});

describe('reports & analytics', () => {
  test('report summarises revenue, methods, plans, customers and coupons for the range', async () => {
    await buildScenario();
    const today = todayStr();
    const res = await api().get('/api/reports').set(auth(admin.token)).query({ from: today, to: today });
    expect(res.status).toBe(200);
    const r = res.body.data;
    expect(r.range).toEqual({ from: today, to: today });
    expect(r.summary).toMatchObject({
      total_revenue: 1900,
      payment_count: 3,
      avg_payment: 633.33,
      new_customers: 2,
      new_subscriptions: 2,
      activated: 1,
      expired: 0,
      cancelled_or_declined: 0,
      renewals: 0,
      plan_changes: 0,
      outstanding_balance: 1000,
      pending_balance: 1000,
      active_balance: 0,
      overdue_invoices: 0,
      overdue_amount: 0,
    });

    const methods = Object.fromEntries(r.revenue_by_method.map((m) => [m.method, m]));
    expect(methods.cash).toMatchObject({ count: 1, total: 400 });
    expect(methods.upi).toMatchObject({ count: 1, total: 500 });
    expect(methods.card).toMatchObject({ count: 1, total: 1000 });
    expect(methods.bank_transfer).toMatchObject({ count: 0, total: 0 });
    expect(r.revenue_by_method.map((m) => m.label)).toEqual(['Cash', 'UPI', 'Bank Transfer', 'Card']);

    expect(r.subscription_status).toEqual({ pending: 1, active: 1, expired: 0, cancelled: 0 });
    expect(r.revenue_trend).toHaveLength(1);
    expect(r.revenue_trend[0]).toMatchObject({ month: today.slice(0, 7), revenue: 1900, payments: 3 });

    const premium = r.plan_performance.find((p) => p.name === 'Premium Plan');
    expect(premium).toMatchObject({ total_subscriptions: 1, active_subscriptions: 0, new_subscriptions: 1, revenue: 1000 });
    const basicRow = r.plan_performance.find((p) => p.name === 'Basic Plan');
    expect(basicRow).toMatchObject({ total_subscriptions: 1, active_subscriptions: 1, new_subscriptions: 1, revenue: 900 });

    expect(r.top_customers[0]).toMatchObject({ name: 'Bhavna Patel', payment_count: 1, total_paid: 1000 });
    expect(r.top_customers[1]).toMatchObject({ name: 'Aarav Sharma', payment_count: 2, total_paid: 900 });

    expect(r.coupon_performance).toHaveLength(1);
    expect(r.coupon_performance[0]).toMatchObject({ code: 'SAVE100', redemptions: 1, total_discount: 100 });
    expect(r.generated_at).toBeTruthy();
  });

  test('report range defaults to the last six months and validates input', async () => {
    const res = await api().get('/api/reports').set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.range.to).toBe(todayStr());
    expect(res.body.data.range.from < res.body.data.range.to).toBe(true);

    const today = todayStr();
    expect((await api().get('/api/reports').set(auth(admin.token)).query({ from: today, to: addDays(today, -1) })).status).toBe(422);
    expect((await api().get('/api/reports').set(auth(admin.token)).query({ from: addDays(today, -900), to: today })).status).toBe(422);
    expect((await api().get('/api/reports').set(auth(admin.token)).query({ from: '01-01-2026', to: today })).status).toBe(422);
    expect((await api().get('/api/reports').set(auth(customerA.token))).status).toBe(403);
  });
});

describe('invoices, payments, receipts and PDF documents', () => {
  test('admin listings support filters and search', async () => {
    const s = await buildScenario();

    const invoices = await api().get('/api/invoices').set(auth(admin.token));
    expect(invoices.status).toBe(200);
    expect(invoices.body.meta.total).toBe(2);

    const paid = await api().get('/api/invoices').set(auth(admin.token)).query({ status: 'paid' });
    expect(paid.body.data.map((i) => i.id)).toEqual([s.invoiceA.id]);

    const partial = await api().get('/api/invoices').set(auth(admin.token)).query({ status: 'partially_paid' });
    expect(partial.body.data.map((i) => i.id)).toEqual([s.invoiceB.id]);

    const byCustomer = await api().get('/api/invoices').set(auth(admin.token)).query({ customer_id: customerB.user.id });
    expect(byCustomer.body.data.map((i) => i.id)).toEqual([s.invoiceB.id]);

    const bySearch = await api().get('/api/invoices').set(auth(admin.token)).query({ search: 'Aarav' });
    expect(bySearch.body.data.map((i) => i.id)).toEqual([s.invoiceA.id]);

    const invoiceDetail = await api().get(`/api/invoices/${s.invoiceA.id}`).set(auth(admin.token));
    expect(invoiceDetail.status).toBe(200);
    expect(invoiceDetail.body.data).toMatchObject({ id: s.invoiceA.id, amount: 900, amount_paid: 900, status: 'paid' });
    expect(invoiceDetail.body.data.payments).toHaveLength(2);

    const payments = await api().get('/api/payments').set(auth(admin.token));
    expect(payments.body.meta.total).toBe(3);

    const upi = await api().get('/api/payments').set(auth(admin.token)).query({ method: 'upi' });
    expect(upi.body.data.map((p) => p.id)).toEqual([s.paymentA1.id]);

    const today = todayStr();
    const inRange = await api().get('/api/payments').set(auth(admin.token)).query({ from: today, to: today });
    expect(inRange.body.meta.total).toBe(3);
    const outOfRange = await api().get('/api/payments').set(auth(admin.token)).query({ to: addDays(today, -1) });
    expect(outOfRange.body.meta.total).toBe(0);

    const paySearch = await api().get('/api/payments').set(auth(admin.token)).query({ search: s.paymentB1.receipt_no });
    expect(paySearch.body.data.map((p) => p.id)).toEqual([s.paymentB1.id]);

    const payDetail = await api().get(`/api/payments/${s.paymentA1.id}`).set(auth(admin.token));
    expect(payDetail.status).toBe(200);
    expect(payDetail.body.data).toMatchObject({
      id: s.paymentA1.id,
      amount: 500,
      method: 'upi',
      customer_name: 'Aarav Sharma',
      plan_name: 'Basic Plan',
      recorded_by_name: admin.user.name,
      invoice_no: s.invoiceA.invoice_no,
    });
  });

  test('customers only see their own invoices and payments', async () => {
    const s = await buildScenario();

    const listA = await api().get('/api/portal/invoices').set(auth(customerA.token));
    expect(listA.status).toBe(200);
    expect(listA.body.meta.total).toBe(1);
    expect(listA.body.data[0].id).toBe(s.invoiceA.id);

    expect((await api().get(`/api/portal/invoices/${s.invoiceA.id}`).set(auth(customerA.token))).status).toBe(200);
    expect((await api().get(`/api/portal/invoices/${s.invoiceB.id}`).set(auth(customerA.token))).status).toBe(404);

    const paysA = await api().get('/api/portal/payments').set(auth(customerA.token));
    expect(paysA.status).toBe(200);
    expect(paysA.body.meta.total).toBe(2);
    expect(paysA.body.data.every((p) => p.customer_id === customerA.user.id)).toBe(true);
    const filtered = await api().get('/api/portal/payments').set(auth(customerA.token)).query({ method: 'cash' });
    expect(filtered.body.data.map((p) => p.id)).toEqual([s.paymentA2.id]);

    expect((await api().get(`/api/portal/payments/${s.paymentA1.id}`).set(auth(customerA.token))).status).toBe(200);
    expect((await api().get(`/api/portal/payments/${s.paymentB1.id}`).set(auth(customerA.token))).status).toBe(404);

    // Admin-only endpoints stay closed to customers.
    expect((await api().get('/api/invoices').set(auth(customerA.token))).status).toBe(403);
    expect((await api().get('/api/payments').set(auth(customerA.token))).status).toBe(403);
  });

  test('invoice PDF and payment receipt PDF download for staff and owners only', async () => {
    const s = await buildScenario();

    const invPdf = await getPdf(`/api/invoices/${s.invoiceA.id}/pdf`, admin.token);
    expect(invPdf.status).toBe(200);
    expect(invPdf.headers['content-type']).toContain('application/pdf');
    expect(invPdf.headers['content-disposition']).toContain(`${s.invoiceA.invoice_no}.pdf`);
    expect(Buffer.isBuffer(invPdf.body)).toBe(true);
    expect(invPdf.body.slice(0, 5).toString()).toBe('%PDF-');
    expect(invPdf.body.length).toBeGreaterThan(1000);

    const ownInvPdf = await getPdf(`/api/portal/invoices/${s.invoiceA.id}/pdf`, customerA.token);
    expect(ownInvPdf.status).toBe(200);
    expect(ownInvPdf.body.slice(0, 5).toString()).toBe('%PDF-');
    const otherInvPdf = await getPdf(`/api/portal/invoices/${s.invoiceB.id}/pdf`, customerA.token);
    expect(otherInvPdf.status).toBe(404);

    const receiptPdf = await getPdf(`/api/payments/${s.paymentA1.id}/receipt`, admin.token);
    expect(receiptPdf.status).toBe(200);
    expect(receiptPdf.headers['content-type']).toContain('application/pdf');
    expect(receiptPdf.headers['content-disposition']).toContain(`${s.paymentA1.receipt_no}.pdf`);
    expect(receiptPdf.body.slice(0, 5).toString()).toBe('%PDF-');

    const ownReceipt = await getPdf(`/api/portal/payments/${s.paymentA1.id}/receipt`, customerA.token);
    expect(ownReceipt.status).toBe(200);
    expect(ownReceipt.body.slice(0, 5).toString()).toBe('%PDF-');
    const otherReceipt = await getPdf(`/api/portal/payments/${s.paymentB1.id}/receipt`, customerA.token);
    expect(otherReceipt.status).toBe(404);

    // Customer without permission cannot use the admin PDF endpoints.
    const forbidden = await getPdf(`/api/invoices/${s.invoiceA.id}/pdf`, customerA.token);
    expect(forbidden.status).toBe(403);
    const missing = await api().get('/api/invoices/999999/pdf').set(auth(admin.token));
    expect(missing.status).toBe(404);
  });

  test('settings audit-logs alias stays in sync with /audit-logs', async () => {
    await buildScenario();
    const alias = await api().get('/api/settings/audit-logs').set(auth(admin.token)).query({ action: 'payment.recorded' });
    expect(alias.status).toBe(200);
    expect(alias.body.meta.total).toBe(3);
    expect((await api().get('/api/settings/audit-logs').set(auth(customerA.token))).status).toBe(403);
  });
});
