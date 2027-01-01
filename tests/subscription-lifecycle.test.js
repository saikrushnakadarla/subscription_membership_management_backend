const {
  api,
  auth,
  resetDatabase,
  loginAdmin,
  registerCustomer,
  createPlan,
  purchasePlan,
  approveSubscription,
  recordPayment,
  updateSetting,
  activeMembership,
  unique,
} = require('./helpers');
const { pool } = require('../config/db');
const { todayStr, addDays, addMonths, calculateExpiry } = require('../utils/dates');

let admin;
let customer;

beforeEach(async () => {
  await resetDatabase();
  admin = await loginAdmin();
  customer = await registerCustomer({ name: 'Lifecycle Customer' });
});

// History is returned newest-first; these helpers assert in chronological order.
const actionsOf = (sub) => sub.history.map((h) => h.action).reverse();

describe('purchase → approval → manual payments → activation (on_full_payment)', () => {
  test('full lifecycle: pending purchase, approval, partial payment, full payment auto-activates', async () => {
    const plan = await createPlan(admin.token, { name: 'Standard Monthly', price: 1000, duration_value: 1, duration_unit: 'months' });
    const today = todayStr();

    // 1. Customer submits a purchase request from the portal.
    const purchase = await api().post('/api/portal/subscriptions').set(auth(customer.token)).send({ plan_id: plan.id, notes: 'Please activate soon' });
    expect(purchase.status).toBe(201);
    const sub = purchase.body.data;
    expect(sub).toMatchObject({
      user_id: customer.user.id,
      plan_id: plan.id,
      plan_name: 'Standard Monthly',
      status: 'pending',
      payment_status: 'unpaid',
      total_amount: 1000,
      amount_paid: 0,
      balance_amount: 1000,
      start_date: null,
      expiry_date: null,
      approved_at: null,
      notes: 'Please activate soon',
    });
    expect(sub.subscription_code).toMatch(/^SUB-\d{4}-\d{5}$/);
    expect(sub.invoices).toHaveLength(1);
    expect(sub.invoices[0]).toMatchObject({
      invoice_type: 'new_membership',
      amount: 1000,
      discount_amount: 0,
      amount_paid: 0,
      status: 'unpaid',
      subscription_id: sub.id,
    });
    expect(sub.invoices[0].invoice_no).toMatch(/^INV-\d{4}-\d{5}$/);
    expect(actionsOf(sub)).toEqual(['created']);

    // 2. Admin approves. Default mode is "on_full_payment", so it stays pending.
    const approved = await approveSubscription(admin.token, sub.id);
    expect(approved.status).toBe('pending');
    expect(approved.approved_at).toBeTruthy();
    expect(approved.start_date).toBeNull();
    expect(actionsOf(approved)).toEqual(['created', 'approved']);

    const approvedAgain = await api().post(`/api/subscriptions/${sub.id}/approve`).set(auth(admin.token)).send({});
    expect(approvedAgain.status).toBe(409);

    // 3. Partial payment — still pending, invoice partially paid.
    const part = await recordPayment(admin.token, { subscription_id: sub.id, amount: 400, method: 'cash', notes: 'First installment' });
    expect(part.status).toBe(201);
    expect(part.body.data.activated).toBe(false);
    expect(part.body.data.invoice).toMatchObject({ amount: 1000, amount_paid: 400, balance_amount: 600, status: 'partially_paid' });
    expect(part.body.data.subscription).toMatchObject({
      status: 'pending',
      payment_status: 'partially_paid',
      total_amount: 1000,
      amount_paid: 400,
      balance_amount: 600,
    });
    expect(part.body.data.payment).toMatchObject({ amount: 400, method: 'cash', reference_no: null });
    expect(part.body.data.payment.payment_code).toMatch(/^PAY-\d{4}-\d{5}$/);
    expect(part.body.data.payment.receipt_no).toMatch(/^RCPT-\d{4}-\d{5}$/);

    // 4. Overpayment is rejected with a clear balance message.
    const over = await recordPayment(admin.token, { subscription_id: sub.id, amount: 700, method: 'cash' });
    expect(over.status).toBe(422);
    expect(over.body.code).toBe('OVERPAYMENT');
    expect(over.body.message).toContain('600.00');

    // 5. Paying the remaining balance settles the invoice and auto-activates the membership.
    const rest = await recordPayment(admin.token, { subscription_id: sub.id, amount: 600, method: 'upi', reference_no: unique('UPI') });
    expect(rest.status).toBe(201);
    expect(rest.body.data.activated).toBe(true);
    expect(rest.body.data.invoice).toMatchObject({ amount_paid: 1000, balance_amount: 0, status: 'paid' });
    expect(rest.body.data.subscription).toMatchObject({ status: 'active', payment_status: 'paid', balance_amount: 0 });

    // 6. Verify persisted state, validity dates and history.
    const detail = await api().get(`/api/subscriptions/${sub.id}`).set(auth(admin.token));
    expect(detail.status).toBe(200);
    const active = detail.body.data;
    expect(active.status).toBe('active');
    expect(active.payment_status).toBe('paid');
    expect(active.start_date).toBe(today);
    expect(active.expiry_date).toBe(calculateExpiry(today, 1, 'months'));
    expect(active.activated_at).toBeTruthy();
    expect(actionsOf(active)).toEqual([
      'created',
      'approved',
      'payment_recorded',
      'payment_recorded',
      'activated',
    ]);
    expect(active.invoices[0].status).toBe('paid');
    expect(active.invoices[0].paid_at).toBeTruthy();
    expect(active.payments).toHaveLength(2);

    // 7. No more payments are accepted on a fully paid subscription.
    const extra = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'cash' });
    expect(extra.status).toBe(409);

    // 8. Customer sees the membership in the portal.
    const portalSub = await api().get(`/api/portal/subscriptions/${sub.id}`).set(auth(customer.token));
    expect(portalSub.status).toBe(200);
    expect(portalSub.body.data.status).toBe('active');
  });

  test('rejecting a pending request cancels it and voids the invoice', async () => {
    const plan = await createPlan(admin.token, { name: 'Reject Plan', price: 800 });
    const sub = await purchasePlan(customer.token, plan.id);

    const noReason = await api().post(`/api/subscriptions/${sub.id}/reject`).set(auth(admin.token)).send({});
    expect(noReason.status).toBe(422);

    const rejected = await api().post(`/api/subscriptions/${sub.id}/reject`).set(auth(admin.token)).send({ reason: 'Duplicate request' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data).toMatchObject({ status: 'cancelled', payment_status: 'unpaid', balance_amount: 0 });
    expect(rejected.body.data.cancellation_reason).toBe('Duplicate request');
    expect(rejected.body.data.invoices[0].status).toBe('cancelled');
    expect(actionsOf(rejected.body.data)).toEqual(['created', 'rejected']);

    // Cancelled requests cannot be approved, activated, renewed or cancelled again.
    expect((await api().post(`/api/subscriptions/${sub.id}/approve`).set(auth(admin.token)).send({})).status).toBe(409);
    expect((await api().post(`/api/subscriptions/${sub.id}/activate`).set(auth(admin.token)).send({})).status).toBe(409);
    expect((await api().post(`/api/subscriptions/${sub.id}/renew`).set(auth(admin.token)).send({})).status).toBe(409);
    expect((await api().post(`/api/subscriptions/${sub.id}/cancel`).set(auth(admin.token)).send({ reason: 'Again' })).status).toBe(409);
    // No payments on cancelled memberships.
    const pay = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'cash' });
    expect(pay.status).toBe(409);
  });

  test('a request with recorded payments cannot be declined (cancel instead)', async () => {
    const plan = await createPlan(admin.token, { name: 'Paid Plan', price: 1000 });
    const sub = await purchasePlan(customer.token, plan.id);
    await recordPayment(admin.token, { subscription_id: sub.id, amount: 200, method: 'cash' });
    const res = await api().post(`/api/subscriptions/${sub.id}/reject`).set(auth(admin.token)).send({ reason: 'Changed mind' });
    expect(res.status).toBe(409);
  });

  test('payments recorded before approval do not activate on approval in on_full_payment mode unless fully paid', async () => {
    const plan = await createPlan(admin.token, { name: 'Prepay Plan', price: 600 });
    const sub = await purchasePlan(customer.token, plan.id);
    await recordPayment(admin.token, { subscription_id: sub.id, amount: 600, method: 'cash' });
    // Still pending because it has not been approved.
    let detail = await api().get(`/api/subscriptions/${sub.id}`).set(auth(admin.token));
    expect(detail.body.data.status).toBe('pending');
    expect(detail.body.data.payment_status).toBe('paid');

    // Fully paid + approval => activated immediately.
    const approved = await approveSubscription(admin.token, sub.id);
    expect(approved.status).toBe('active');
    expect(approved.start_date).toBe(todayStr());
    expect(actionsOf(approved)).toEqual(['created', 'payment_recorded', 'approved', 'activated']);
  });
});

describe('activation modes', () => {
  test('on_approval activates immediately with the balance still outstanding', async () => {
    await updateSetting(admin.token, { activation_mode: 'on_approval' });
    const plan = await createPlan(admin.token, { name: 'Instant Plan', price: 1200, duration_value: 15, duration_unit: 'days' });
    const sub = await purchasePlan(customer.token, plan.id);

    const approved = await approveSubscription(admin.token, sub.id);
    expect(approved.status).toBe('active');
    expect(approved.payment_status).toBe('unpaid');
    expect(approved.balance_amount).toBe(1200);
    expect(approved.start_date).toBe(todayStr());
    expect(approved.expiry_date).toBe(addDays(todayStr(), 14));
    expect(actionsOf(approved)).toEqual(['created', 'approved', 'activated']);

    // Payments after activation settle the invoice without changing membership status.
    const pay = await recordPayment(admin.token, { subscription_id: sub.id, amount: 1200, method: 'bank_transfer', reference_no: unique('NEFT') });
    expect(pay.status).toBe(201);
    expect(pay.body.data.activated).toBe(false);
    expect(pay.body.data.subscription).toMatchObject({ status: 'active', payment_status: 'paid', balance_amount: 0 });
  });

  test('manual mode requires an explicit activation after approval and payment', async () => {
    await updateSetting(admin.token, { activation_mode: 'manual' });
    const plan = await createPlan(admin.token, { name: 'Manual Plan', price: 500 });

    const unapproved = await purchasePlan(customer.token, plan.id);
    const tooEarly = await api().post(`/api/subscriptions/${unapproved.id}/activate`).set(auth(admin.token)).send({});
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.message).toMatch(/approve/i);

    await approveSubscription(admin.token, unapproved.id);
    const pay = await recordPayment(admin.token, { subscription_id: unapproved.id, amount: 500, method: 'card', reference_no: unique('CARD') });
    expect(pay.status).toBe(201);
    expect(pay.body.data.activated).toBe(false);
    expect(pay.body.data.subscription).toMatchObject({ status: 'pending', payment_status: 'paid' });

    const activated = await api().post(`/api/subscriptions/${unapproved.id}/activate`).set(auth(admin.token)).send({ note: 'Verified documents' });
    expect(activated.status).toBe(200);
    expect(activated.body.data.status).toBe('active');
    expect(activated.body.data.start_date).toBe(todayStr());
    expect(activated.body.data.expiry_date).toBe(calculateExpiry(todayStr(), 1, 'months'));
    expect(actionsOf(activated.body.data)).toEqual(['created', 'approved', 'payment_recorded', 'activated']);

    const again = await api().post(`/api/subscriptions/${unapproved.id}/activate`).set(auth(admin.token)).send({});
    expect(again.status).toBe(409);
  });
});

describe('manual payment safeguards', () => {
  let sub;
  let plan;

  beforeEach(async () => {
    plan = await createPlan(admin.token, { name: 'Guarded Plan', price: 1000 });
    sub = await purchasePlan(customer.token, plan.id);
  });

  test('method/reference rules and input validation', async () => {
    const noRef = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'upi' });
    expect(noRef.status).toBe(422);
    expect(noRef.body.message).toMatch(/reference/i);

    const noRefCard = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'card' });
    expect(noRefCard.status).toBe(422);

    const badMethod = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'bitcoin' });
    expect(badMethod.status).toBe(422);

    const zero = await recordPayment(admin.token, { subscription_id: sub.id, amount: 0, method: 'cash' });
    expect(zero.status).toBe(422);

    const tooPrecise = await recordPayment(admin.token, { subscription_id: sub.id, amount: 10.999, method: 'cash' });
    expect(tooPrecise.status).toBe(422);

    const future = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'cash', paid_at: addDays(todayStr(), 2) });
    expect(future.status).toBe(422);
    expect(future.body.message).toMatch(/future/i);

    const missingSub = await recordPayment(admin.token, { subscription_id: 999999, amount: 100, method: 'cash' });
    expect(missingSub.status).toBe(404);

    const backdated = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'cash', paid_at: addDays(todayStr(), -3) });
    expect(backdated.status).toBe(201);
    expect(backdated.body.data.payment.paid_at).toBe(`${addDays(todayStr(), -3)} 00:00:00`);
  });

  test('idempotency key replays the original payment instead of recording a duplicate', async () => {
    const key = `idem-${unique('key')}`;
    const payload = { subscription_id: sub.id, amount: 300, method: 'cash' };

    const first = await recordPayment(admin.token, payload, key);
    expect(first.status).toBe(201);
    expect(first.body.data.idempotent).toBe(false);

    const replay = await recordPayment(admin.token, payload, key);
    expect(replay.status).toBe(200);
    expect(replay.body.data.idempotent).toBe(true);
    expect(replay.body.data.payment.id).toBe(first.body.data.payment.id);
    expect(replay.body.data.payment.receipt_no).toBe(first.body.data.payment.receipt_no);

    // Even a modified retry with the same key must not create a second payment.
    const replayDifferent = await recordPayment(admin.token, { ...payload, amount: 350 }, key);
    expect(replayDifferent.status).toBe(200);
    expect(replayDifferent.body.data.payment.id).toBe(first.body.data.payment.id);

    const list = await api().get('/api/payments').set(auth(admin.token));
    expect(list.body.meta.total).toBe(1);
    const detail = await api().get(`/api/subscriptions/${sub.id}`).set(auth(admin.token));
    expect(detail.body.data.amount_paid).toBe(300);
  });

  test('duplicate transaction references are rejected per payment method', async () => {
    const ref = unique('TXN');
    const first = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'upi', reference_no: ref });
    expect(first.status).toBe(201);

    const dup = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'upi', reference_no: ref });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_REFERENCE');

    // The same reference under a different method is a different transaction.
    const otherMethod = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'card', reference_no: ref });
    expect(otherMethod.status).toBe(201);

    // Cash references are unique too when provided.
    const cashRef = unique('CASH');
    expect((await recordPayment(admin.token, { subscription_id: sub.id, amount: 50, method: 'cash', reference_no: cashRef })).status).toBe(201);
    const cashDup = await recordPayment(admin.token, { subscription_id: sub.id, amount: 50, method: 'cash', reference_no: cashRef });
    expect(cashDup.status).toBe(409);
  });

  test('explicit invoice must belong to the subscription, be open and not overpaid', async () => {
    const otherSub = await purchasePlan(customer.token, plan.id);
    const otherInvoiceId = otherSub.invoices[0].id;
    const invoiceId = sub.invoices[0].id;

    const wrongInvoice = await recordPayment(admin.token, { subscription_id: sub.id, invoice_id: otherInvoiceId, amount: 100, method: 'cash' });
    expect(wrongInvoice.status).toBe(422);

    const exact = await recordPayment(admin.token, { subscription_id: sub.id, invoice_id: invoiceId, amount: 1000, method: 'cash' });
    expect(exact.status).toBe(201);
    expect(exact.body.data.invoice.status).toBe('paid');

    const paidInvoice = await recordPayment(admin.token, { subscription_id: sub.id, invoice_id: invoiceId, amount: 10, method: 'cash' });
    expect(paidInvoice.status).toBe(409);
    const noOpen = await recordPayment(admin.token, { subscription_id: sub.id, amount: 10, method: 'cash' });
    expect(noOpen.status).toBe(409);
  });

  test('payments are rejected for cancelled memberships', async () => {
    await api().post(`/api/subscriptions/${sub.id}/cancel`).set(auth(admin.token)).send({ reason: 'Customer withdrew' });
    const pay = await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'cash' });
    expect(pay.status).toBe(409);
  });

  test('customers cannot record payments', async () => {
    const res = await recordPayment(customer.token, { subscription_id: sub.id, amount: 100, method: 'cash' });
    expect(res.status).toBe(403);
  });
});

describe('renewals', () => {
  test('renewing an active membership extends from the day after current expiry and raises an invoice', async () => {
    const plan = await createPlan(admin.token, { name: 'Renew Monthly', price: 1000, duration_value: 1, duration_unit: 'months' });
    const { subscriptionId } = await activeMembership(admin.token, customer, plan);

    let detail = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    const firstExpiry = detail.expiry_date;
    const expectedNewExpiry = calculateExpiry(addDays(firstExpiry, 1), 1, 'months');

    const renewed = await api().post(`/api/subscriptions/${subscriptionId}/renew`).set(auth(admin.token)).send({ note: 'Paid by cash' });
    expect(renewed.status).toBe(200);
    detail = renewed.body.data;
    expect(detail.status).toBe('active');
    expect(detail.expiry_date).toBe(expectedNewExpiry);
    expect(detail.start_date).toBe(todayStr());
    expect(detail.invoices).toHaveLength(2);
    const renewalInvoice = detail.invoices.find((i) => i.invoice_type === 'renewal');
    expect(renewalInvoice).toMatchObject({ amount: 1000, status: 'unpaid', amount_paid: 0 });
    expect(detail.total_amount).toBe(2000);
    expect(detail.amount_paid).toBe(1000);
    expect(detail.balance_amount).toBe(1000);
    expect(detail.payment_status).toBe('partially_paid');
    expect(actionsOf(detail)).toContain('renewed');

    // The renewal invoice can then be paid off.
    const paid = await recordPayment(admin.token, { subscription_id: subscriptionId, amount: 1000, method: 'cash' });
    expect(paid.status).toBe(201);
    expect(paid.body.data.subscription).toMatchObject({ status: 'active', payment_status: 'paid', balance_amount: 0 });
  });

  test('expired memberships can be renewed and reactivate from today', async () => {
    const plan = await createPlan(admin.token, { name: 'Lapsed Plan', price: 500, duration_value: 10, duration_unit: 'days' });
    const { subscriptionId } = await activeMembership(admin.token, customer, plan);
    await pool.query('UPDATE subscriptions SET expiry_date = ?, start_date = ? WHERE id = ?', [addDays(todayStr(), -5), addDays(todayStr(), -14), subscriptionId]);

    const sweep = await api().post('/api/renewals/run-expiry').set(auth(admin.token)).send({});
    expect(sweep.status).toBe(200);
    expect(sweep.body.data.expired).toBe(1);

    const before = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(before.status).toBe('expired');
    expect(actionsOf(before)).toContain('expired');

    const renewed = await api().post(`/api/subscriptions/${subscriptionId}/renew`).set(auth(admin.token)).send({});
    expect(renewed.status).toBe(200);
    expect(renewed.body.data.status).toBe('active');
    expect(renewed.body.data.expiry_date).toBe(calculateExpiry(todayStr(), 10, 'days'));
    expect(renewed.body.data.balance_amount).toBe(500);

    // Renewal of an expired membership with outstanding balance marks it partially paid.
    expect(renewed.body.data.payment_status).toBe('partially_paid');
  });

  test('pending memberships cannot be renewed', async () => {
    const plan = await createPlan(admin.token, { name: 'No Renew Pending', price: 300 });
    const sub = await purchasePlan(customer.token, plan.id);
    const res = await api().post(`/api/subscriptions/${sub.id}/renew`).set(auth(admin.token)).send({});
    expect(res.status).toBe(409);
  });
});

describe('upgrades and downgrades', () => {
  let basic;
  let premium;

  beforeEach(async () => {
    basic = await createPlan(admin.token, { name: 'Basic', price: 1000, duration_value: 1, duration_unit: 'months' });
    premium = await createPlan(admin.token, { name: 'Premium', price: 2500, duration_value: 3, duration_unit: 'months' });
  });

  test('upgrade charges the price difference, restarts the term and raises an upgrade invoice', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);

    const res = await api().post(`/api/subscriptions/${subscriptionId}/change-plan`).set(auth(admin.token)).send({ plan_id: premium.id, note: 'Wants premium' });
    expect(res.status).toBe(200);
    const detail = res.body.data;
    expect(detail.plan_id).toBe(premium.id);
    expect(detail.plan_name).toBe('Premium');
    expect(detail.status).toBe('active');
    expect(detail.start_date).toBe(todayStr());
    expect(detail.expiry_date).toBe(calculateExpiry(todayStr(), 3, 'months'));
    expect(detail.invoices).toHaveLength(2);
    const upgradeInvoice = detail.invoices.find((i) => i.invoice_type === 'upgrade');
    expect(upgradeInvoice).toMatchObject({ amount: 1500, status: 'unpaid', amount_paid: 0 });
    expect(detail.total_amount).toBe(2500);
    expect(detail.amount_paid).toBe(1000);
    expect(detail.balance_amount).toBe(1500);
    expect(detail.payment_status).toBe('partially_paid');
    expect(actionsOf(detail)).toContain('upgraded');

    // Paying the upgrade invoice settles the account.
    const pay = await recordPayment(admin.token, { subscription_id: subscriptionId, invoice_id: upgradeInvoice.id, amount: 1500, method: 'cash' });
    expect(pay.status).toBe(201);
    expect(pay.body.data.subscription).toMatchObject({ status: 'active', payment_status: 'paid', balance_amount: 0 });
  });

  test('downgrade is free, changes the plan immediately and restarts the term', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, premium);
    const res = await api().post(`/api/subscriptions/${subscriptionId}/change-plan`).set(auth(admin.token)).send({ plan_id: basic.id });
    expect(res.status).toBe(200);
    const detail = res.body.data;
    expect(detail.plan_id).toBe(basic.id);
    expect(detail.expiry_date).toBe(calculateExpiry(todayStr(), 1, 'months'));
    expect(detail.invoices).toHaveLength(1); // no charge for a downgrade
    expect(detail.total_amount).toBe(2500);
    expect(detail.balance_amount).toBe(0);
    expect(detail.payment_status).toBe('paid');
    expect(actionsOf(detail)).toContain('downgraded');
  });

  test('plan change validation', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);
    const same = await api().post(`/api/subscriptions/${subscriptionId}/change-plan`).set(auth(admin.token)).send({ plan_id: basic.id });
    expect(same.status).toBe(422);

    const inactive = await createPlan(admin.token, { name: 'Retired Plan', price: 5000, status: 'inactive' });
    const inactiveRes = await api().post(`/api/subscriptions/${subscriptionId}/change-plan`).set(auth(admin.token)).send({ plan_id: inactive.id });
    expect(inactiveRes.status).toBe(422);

    const pendingPlan = await createPlan(admin.token, { name: 'Pending Change Plan', price: 100 });
    const pendingSub = await purchasePlan(customer.token, pendingPlan.id);
    const pendingRes = await api().post(`/api/subscriptions/${pendingSub.id}/change-plan`).set(auth(admin.token)).send({ plan_id: premium.id });
    expect(pendingRes.status).toBe(409);
  });
});

describe('cancellation', () => {
  test('cancelling voids open invoices, rejects pending requests and blocks further payments/renewals', async () => {
    const plan = await createPlan(admin.token, { name: 'Cancel Plan', price: 1000 });
    const otherPlan = await createPlan(admin.token, { name: 'Cancel Target Plan', price: 2000 });
    const sub = await purchasePlan(customer.token, plan.id);
    await approveSubscription(admin.token, sub.id);
    await recordPayment(admin.token, { subscription_id: sub.id, amount: 300, method: 'cash' });

    const renewalReq = await api().post(`/api/portal/subscriptions/${sub.id}/renewal-request`).set(auth(customer.token)).send({ reason: 'Need more time' });
    expect(renewalReq.status).toBe(409); // cannot renew while pending/not active
    const cancelReq = await api().post(`/api/portal/subscriptions/${sub.id}/cancellation-request`).set(auth(customer.token)).send({ reason: 'Moving abroad' });
    expect(cancelReq.status).toBe(201);

    const noReason = await api().post(`/api/subscriptions/${sub.id}/cancel`).set(auth(admin.token)).send({});
    expect(noReason.status).toBe(422);

    const cancelled = await api().post(`/api/subscriptions/${sub.id}/cancel`).set(auth(admin.token)).send({ reason: 'Customer moved abroad' });
    expect(cancelled.status).toBe(200);
    const detail = cancelled.body.data;
    expect(detail.status).toBe('cancelled');
    expect(detail.cancelled_at).toBeTruthy();
    expect(detail.cancellation_reason).toBe('Customer moved abroad');
    expect(detail.invoices[0].status).toBe('cancelled');
    expect(detail.balance_amount).toBe(0);
    expect(detail.payment_status).toBe('partially_paid'); // money collected is still tracked
    expect(detail.requests[0]).toMatchObject({ status: 'rejected', admin_remarks: 'Membership cancelled' });
    expect(actionsOf(detail)).toContain('cancelled');

    // Further money or changes are refused.
    expect((await recordPayment(admin.token, { subscription_id: sub.id, amount: 100, method: 'cash' })).status).toBe(409);
    expect((await api().post(`/api/subscriptions/${sub.id}/renew`).set(auth(admin.token)).send({})).status).toBe(409);
    expect((await api().post(`/api/subscriptions/${sub.id}/cancel`).set(auth(admin.token)).send({ reason: 'Twice' })).status).toBe(409);
    expect(otherPlan).toBeTruthy();
  });

  test('cancelling an unpaid pending purchase leaves nothing outstanding', async () => {
    const plan = await createPlan(admin.token, { name: 'Cancel Pending Plan', price: 750 });
    const sub = await purchasePlan(customer.token, plan.id);
    const cancelled = await api().post(`/api/subscriptions/${sub.id}/cancel`).set(auth(admin.token)).send({ reason: 'Requested by phone' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled', payment_status: 'unpaid', total_amount: 0, amount_paid: 0, balance_amount: 0 });
    expect(cancelled.body.data.invoices[0].status).toBe('cancelled');
  });
});

describe('admin-initiated subscriptions and listing', () => {
  test('admin can create a membership request on behalf of a customer', async () => {
    const plan = await createPlan(admin.token, { name: 'Assisted Plan', price: 900 });
    const created = await api().post('/api/subscriptions').set(auth(admin.token)).send({ plan_id: plan.id, user_id: customer.user.id, notes: 'Phone order' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ user_id: customer.user.id, status: 'pending', total_amount: 900 });
    expect(created.body.data.invoices).toHaveLength(1);

    const noUser = await api().post('/api/subscriptions').set(auth(admin.token)).send({ plan_id: plan.id });
    expect(noUser.status).toBe(422);

    const missingCustomer = await api().post('/api/subscriptions').set(auth(admin.token)).send({ plan_id: plan.id, user_id: 999999 });
    expect(missingCustomer.status).toBe(404);

    // Staff/admin cannot be given a membership as a "customer".
    const staffTarget = await api().post('/api/subscriptions').set(auth(admin.token)).send({ plan_id: plan.id, user_id: admin.user.id });
    expect(staffTarget.status).toBe(404);
  });

  test('inactive customers cannot purchase or receive memberships', async () => {
    const plan = await createPlan(admin.token, { name: 'Inactive Customer Plan', price: 500 });
    await api().patch(`/api/customers/${customer.user.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    const res = await api().post('/api/subscriptions').set(auth(admin.token)).send({ plan_id: plan.id, user_id: customer.user.id });
    expect(res.status).toBe(422);
  });

  test('lists and filters subscriptions', async () => {
    const planA = await createPlan(admin.token, { name: 'Alpha Plan', price: 1000 });
    const planB = await createPlan(admin.token, { name: 'Beta Plan', price: 2000 });
    const other = await registerCustomer({ name: 'Other Customer' });
    const active = await activeMembership(admin.token, customer, planA);
    const pending = await purchasePlan(other.token, planB.id);
    const partialPending = await purchasePlan(customer.token, planB.id);
    await makePartial(partialPending.id, 200);

    const all = await api().get('/api/subscriptions').set(auth(admin.token));
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBe(3);

    const pendingOnly = await api().get('/api/subscriptions').set(auth(admin.token)).query({ status: 'pending' });
    expect(pendingOnly.body.meta.total).toBe(2);

    const activeOnly = await api().get('/api/subscriptions').set(auth(admin.token)).query({ status: 'active' });
    expect(activeOnly.body.data.map((s) => s.id)).toEqual([active.subscriptionId]);

    const partial = await api().get('/api/subscriptions').set(auth(admin.token)).query({ payment_status: 'partially_paid' });
    expect(partial.body.data.map((s) => s.id)).toEqual([partialPending.id]);

    const byPlan = await api().get('/api/subscriptions').set(auth(admin.token)).query({ plan_id: planB.id });
    expect(byPlan.body.meta.total).toBe(2);

    const byCustomer = await api().get('/api/subscriptions').set(auth(admin.token)).query({ search: 'Other Customer' });
    expect(byCustomer.body.meta.total).toBe(1);
    expect(byCustomer.body.data[0].id).toBe(pending.id);

    const byCode = await api().get('/api/subscriptions').set(auth(admin.token)).query({ search: pending.subscription_code });
    expect(byCode.body.meta.total).toBe(1);

    const missing = await api().get('/api/subscriptions/999999').set(auth(admin.token));
    expect(missing.status).toBe(404);
  });
});

async function makePartial(subscriptionId, amount) {
  const res = await recordPayment(admin.token, { subscription_id: subscriptionId, amount, method: 'cash' });
  if (res.status !== 201) throw new Error(`makePartial failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}
