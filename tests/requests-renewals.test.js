const {
  api,
  auth,
  resetDatabase,
  loginAdmin,
  registerCustomer,
  createPlan,
  purchasePlan,
  login,
  activeMembership,
  unique,
} = require('./helpers');
const { pool } = require('../config/db');
const { todayStr, addDays, calculateExpiry } = require('../utils/dates');

let admin;
let customer;
let basic;
let premium;

beforeEach(async () => {
  await resetDatabase();
  admin = await loginAdmin();
  customer = await registerCustomer({ name: 'Request Customer' });
  basic = await createPlan(admin.token, { name: 'Basic Plan', price: 1000, duration_value: 1, duration_unit: 'months' });
  premium = await createPlan(admin.token, { name: 'Premium Plan', price: 3000, duration_value: 1, duration_unit: 'months' });
});

describe('customer renewal requests', () => {
  test('request → reject → request again → approve', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);
    const before = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;

    const created = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`)
      .set(auth(customer.token))
      .send({ reason: 'I want to continue' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      subscription_id: subscriptionId,
      customer_id: customer.user.id,
      request_type: 'renewal',
      status: 'pending',
      requested_plan_id: null,
      reason: 'I want to continue',
    });

    const dup = await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(customer.token)).send({});
    expect(dup.status).toBe(409);

    // Customer and admin listings.
    const mine = await api().get('/api/portal/requests').set(auth(customer.token));
    expect(mine.status).toBe(200);
    expect(mine.body.meta.total).toBe(1);
    expect(mine.body.data[0]).toMatchObject({ request_type: 'renewal', status: 'pending', subscription_code: before.subscription_code });

    const adminList = await api().get('/api/subscription-requests').set(auth(admin.token)).query({ status: 'pending', request_type: 'renewal' });
    expect(adminList.status).toBe(200);
    expect(adminList.body.data.map((r) => r.id)).toEqual([created.body.data.id]);

    // Reject — nothing changes on the subscription.
    const rejected = await api()
      .post(`/api/subscription-requests/${created.body.data.id}/reject`)
      .set(auth(admin.token))
      .send({ admin_remarks: 'Please pay outstanding dues first' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data).toMatchObject({ status: 'rejected', admin_remarks: 'Please pay outstanding dues first' });
    expect(rejected.body.data.reviewed_by_name).toBe(admin.user.name);
    expect(rejected.body.data.reviewed_at).toBeTruthy();

    const afterReject = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(afterReject.expiry_date).toBe(before.expiry_date);
    expect(afterReject.invoices).toHaveLength(1);

    // Already reviewed requests cannot be reviewed again.
    expect((await api().post(`/api/subscription-requests/${created.body.data.id}/approve`).set(auth(admin.token)).send({})).status).toBe(409);

    // Request again and approve.
    const second = await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(customer.token)).send({});
    expect(second.status).toBe(201);
    const approved = await api()
      .post(`/api/subscription-requests/${second.body.data.id}/approve`)
      .set(auth(admin.token))
      .send({ admin_remarks: 'Approved on phone' });
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'approved', admin_remarks: 'Approved on phone' });

    const afterApprove = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(afterApprove.status).toBe('active');
    expect(afterApprove.expiry_date).toBe(calculateExpiry(addDays(before.expiry_date, 1), 1, 'months'));
    expect(afterApprove.invoices).toHaveLength(2);
    expect(afterApprove.invoices.map((i) => i.invoice_type).sort()).toEqual(['new_membership', 'renewal']);
    expect(afterApprove.balance_amount).toBe(1000);

    // Duplicate protection is released once the previous request is reviewed.
    const third = await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(customer.token)).send({});
    expect(third.status).toBe(201);

    // The customer was notified about the review outcome.
    const notes = await api().get('/api/notifications').set(auth(customer.token)).query({ limit: 50 });
    expect(notes.body.data.some((n) => n.title === 'Renewal request declined' && /Please pay outstanding dues first/.test(n.message))).toBe(true);
    expect(notes.body.data.some((n) => n.title === 'Membership renewed')).toBe(true);
  });

  test('pending and cancelled memberships cannot be renewed', async () => {
    const pending = await purchasePlan(customer.token, basic.id);
    const res = await api().post(`/api/portal/subscriptions/${pending.id}/renewal-request`).set(auth(customer.token)).send({});
    expect(res.status).toBe(409);
    await api().post(`/api/subscriptions/${pending.id}/cancel`).set(auth(admin.token)).send({ reason: 'Not needed' });
    const res2 = await api().post(`/api/portal/subscriptions/${pending.id}/renewal-request`).set(auth(customer.token)).send({});
    expect(res2.status).toBe(409);
  });

  test('staff without subscriptions.manage cannot review requests', async () => {
    const meta = (await api().get('/api/roles').set(auth(admin.token))).body.data;
    const viewPerm = meta.permissions.find((p) => p.name === 'subscriptions.view');
    const role = await api().post('/api/roles').set(auth(admin.token)).send({ name: 'Sub Viewer', permission_ids: [viewPerm.id] });
    const email = `${unique('viewer')}@example.com`;
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Sub Viewer',
      email,
      role_id: role.body.data.id,
      password: 'Viewer@12345',
    });
    const viewer = await login(email, 'Viewer@12345');
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);
    const created = await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(customer.token)).send({});

    expect((await api().get('/api/subscription-requests').set(auth(viewer.token))).status).toBe(200);
    expect((await api().post(`/api/subscription-requests/${created.body.data.id}/approve`).set(auth(viewer.token)).send({})).status).toBe(403);
    expect((await api().post(`/api/subscription-requests/${created.body.data.id}/reject`).set(auth(viewer.token)).send({})).status).toBe(403);
    expect((await api().post(`/api/subscriptions/${subscriptionId}/renew`).set(auth(viewer.token)).send({})).status).toBe(403);
  });
});

describe('customer upgrade / downgrade requests', () => {
  test('upgrade request is derived from plan prices and approved into an upgrade invoice', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);

    const missingPlan = await api().post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`).set(auth(customer.token)).send({});
    expect(missingPlan.status).toBe(422);

    const samePlan = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: basic.id });
    expect(samePlan.status).toBe(422);

    const created = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: premium.id, reason: 'Need premium features' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      request_type: 'upgrade',
      status: 'pending',
      requested_plan_id: premium.id,
      requested_plan_name: 'Premium Plan',
      current_plan_name: 'Basic Plan',
    });

    const duplicate = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: premium.id });
    expect(duplicate.status).toBe(409);

    const approved = await api().post(`/api/subscription-requests/${created.body.data.id}/approve`).set(auth(admin.token)).send({ admin_remarks: 'Upgraded' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('approved');

    const detail = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(detail.plan_id).toBe(premium.id);
    expect(detail.expiry_date).toBe(calculateExpiry(todayStr(), 1, 'months'));
    expect(detail.invoices).toHaveLength(2);
    const upgradeInvoice = detail.invoices.find((i) => i.invoice_type === 'upgrade');
    expect(upgradeInvoice).toMatchObject({ amount: 2000, status: 'unpaid' });
    expect(detail.balance_amount).toBe(2000);
    expect(detail.payment_status).toBe('partially_paid');
    expect(detail.history.some((h) => h.action === 'upgraded')).toBe(true);
  });

  test('downgrade request is free and changes the plan on approval', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, premium);
    const created = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: basic.id, reason: 'Too expensive' });
    expect(created.status).toBe(201);
    expect(created.body.data.request_type).toBe('downgrade');

    const approved = await api().post(`/api/subscription-requests/${created.body.data.id}/approve`).set(auth(admin.token)).send({});
    expect(approved.status).toBe(200);
    const detail = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(detail.plan_id).toBe(basic.id);
    expect(detail.invoices).toHaveLength(1);
    expect(detail.balance_amount).toBe(0);
  });

  test('plan change requests need an active membership and an active target plan', async () => {
    const pendingSub = await purchasePlan(customer.token, basic.id);
    const pendingRes = await api()
      .post(`/api/portal/subscriptions/${pendingSub.id}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: premium.id });
    expect(pendingRes.status).toBe(409);

    const { subscriptionId } = await activeMembership(admin.token, customer, basic);
    const retired = await createPlan(admin.token, { name: 'Retired Plan', price: 9000, status: 'inactive' });
    const retiredRes = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: retired.id });
    expect(retiredRes.status).toBe(422);
  });

  test('a direct plan change by admin supersedes pending change requests', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);
    const reqRes = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
      .set(auth(customer.token))
      .send({ requested_plan_id: premium.id });
    const requestId = reqRes.body.data.id;

    const direct = await api().post(`/api/subscriptions/${subscriptionId}/change-plan`).set(auth(admin.token)).send({ plan_id: premium.id });
    expect(direct.status).toBe(200);

    const requests = (await api().get('/api/subscription-requests').set(auth(admin.token)).query({ subscription_id: subscriptionId })).body.data;
    const superseded = requests.find((r) => r.id === requestId);
    expect(superseded).toMatchObject({ status: 'rejected', admin_remarks: 'Superseded by another plan change' });

    // Approving the superseded request now fails (already reviewed).
    expect((await api().post(`/api/subscription-requests/${requestId}/approve`).set(auth(admin.token)).send({})).status).toBe(409);
  });
});

describe('customer cancellation requests', () => {
  test('reason is required; approving cancellation rejects other pending requests and voids invoices', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);

    const noReason = await api().post(`/api/portal/subscriptions/${subscriptionId}/cancellation-request`).set(auth(customer.token)).send({});
    expect(noReason.status).toBe(422);

    const renewalReq = await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(customer.token)).send({});
    expect(renewalReq.status).toBe(201);

    const cancelReq = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/cancellation-request`)
      .set(auth(customer.token))
      .send({ reason: 'Relocating to another city' });
    expect(cancelReq.status).toBe(201);
    expect(cancelReq.body.data).toMatchObject({ request_type: 'cancellation', status: 'pending', reason: 'Relocating to another city' });

    const duplicate = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/cancellation-request`)
      .set(auth(customer.token))
      .send({ reason: 'Again' });
    expect(duplicate.status).toBe(409);

    // Also raise an unpaid renewal invoice so we can verify it gets voided.
    await api().post(`/api/subscriptions/${subscriptionId}/renew`).set(auth(admin.token)).send({});

    const approved = await api()
      .post(`/api/subscription-requests/${cancelReq.body.data.id}/approve`)
      .set(auth(admin.token))
      .send({ admin_remarks: 'Processed' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('approved');

    const detail = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(detail.status).toBe('cancelled');
    expect(detail.cancellation_reason).toContain('Relocating to another city');
    expect(detail.cancellation_reason).toContain('Processed');
    // All open invoices (the unpaid renewal invoice) are voided; the paid one is untouched.
    const renewalInvoice = detail.invoices.find((i) => i.invoice_type === 'renewal');
    expect(renewalInvoice.status).toBe('cancelled');
    const firstInvoice = detail.invoices.find((i) => i.invoice_type === 'new_membership');
    expect(firstInvoice.status).toBe('paid');
    expect(detail.balance_amount).toBe(0);

    const sibling = detail.requests.find((r) => r.id === renewalReq.body.data.id);
    expect(sibling).toMatchObject({ status: 'rejected', admin_remarks: 'Membership cancelled' });

    // Cancellation request on an already cancelled membership is refused.
    const again = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/cancellation-request`)
      .set(auth(customer.token))
      .send({ reason: 'One more time' });
    expect(again.status).toBe(409);
  });

  test('rejecting a cancellation request keeps the membership active', async () => {
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);
    const req = await api()
      .post(`/api/portal/subscriptions/${subscriptionId}/cancellation-request`)
      .set(auth(customer.token))
      .send({ reason: 'Changed my mind later' });
    const rejected = await api()
      .post(`/api/subscription-requests/${req.body.data.id}/reject`)
      .set(auth(admin.token))
      .send({ admin_remarks: 'Retention offer accepted' });
    expect(rejected.status).toBe(200);
    const detail = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(detail.status).toBe('active');
    expect(detail.invoices[0].status).toBe('paid');
  });

  test('pending purchases can be cancelled by request too', async () => {
    const sub = await purchasePlan(customer.token, basic.id);
    const req = await api()
      .post(`/api/portal/subscriptions/${sub.id}/cancellation-request`)
      .set(auth(customer.token))
      .send({ reason: 'Ordered by mistake' });
    expect(req.status).toBe(201);
    const approved = await api().post(`/api/subscription-requests/${req.body.data.id}/approve`).set(auth(admin.token)).send({});
    expect(approved.status).toBe(200);
    const detail = (await api().get(`/api/subscriptions/${sub.id}`).set(auth(admin.token))).body.data;
    expect(detail.status).toBe('cancelled');
    expect(detail.invoices[0].status).toBe('cancelled');
    expect(detail.payment_status).toBe('unpaid');
  });
});

describe('ownership isolation', () => {
  test('customers only see and act on their own records', async () => {
    const other = await registerCustomer({ name: 'Other Customer' });
    const { subscriptionId } = await activeMembership(admin.token, customer, basic);

    expect((await api().get(`/api/portal/subscriptions/${subscriptionId}`).set(auth(other.token))).status).toBe(404);
    expect(
      (await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(other.token)).send({})).status
    ).toBe(404);
    expect(
      (await api().post(`/api/portal/subscriptions/${subscriptionId}/cancellation-request`).set(auth(other.token)).send({ reason: 'Not mine' }))
        .status
    ).toBe(404);
    expect(
      (await api()
        .post(`/api/portal/subscriptions/${subscriptionId}/change-plan-request`)
        .set(auth(other.token))
        .send({ requested_plan_id: premium.id })).status
    ).toBe(404);

    const othersList = await api().get('/api/portal/subscriptions').set(auth(other.token));
    expect(othersList.body.data).toEqual([]);

    // Create a request for the first customer and make sure the other cannot see or review it.
    const req = await api().post(`/api/portal/subscriptions/${subscriptionId}/renewal-request`).set(auth(customer.token)).send({});
    const otherRequests = await api().get('/api/portal/requests').set(auth(other.token));
    expect(otherRequests.body.data).toEqual([]);
    expect((await api().post(`/api/subscription-requests/${req.body.data.id}/approve`).set(auth(customer.token)).send({})).status).toBe(403);
  });
});

describe('renewal tracking and expiry', () => {
  test('upcoming renewals respect the reminder window and support a custom days window', async () => {
    const monthly = await createPlan(admin.token, { name: 'Monthly Window Plan', price: 1000, duration_value: 1, duration_unit: 'months' });
    const short = await createPlan(admin.token, { name: 'Short Window Plan', price: 200, duration_value: 20, duration_unit: 'days' });
    const long = await createPlan(admin.token, { name: 'Long Window Plan', price: 500, duration_value: 3, duration_unit: 'months' });

    const shortSub = await activeMembership(admin.token, customer, short); // expires in 19 days
    const monthlySub = await activeMembership(admin.token, customer, monthly); // expires in 28-30 days
    await activeMembership(admin.token, customer, long); // expires far in the future

    // Default window = renewal_reminder_days (7): nothing due yet.
    const defaultList = await api().get('/api/renewals').set(auth(admin.token));
    expect(defaultList.status).toBe(200);
    expect(defaultList.body.data.map((r) => r.id)).toEqual([]);
    expect(defaultList.body.meta).toMatchObject({ window_days: 7, scope: 'upcoming' });

    // Custom 25 day window includes only the 20-day plan.
    const twentyFive = await api().get('/api/renewals').set(auth(admin.token)).query({ days: 25 });
    expect(twentyFive.body.meta.window_days).toBe(25);
    expect(twentyFive.body.data.map((r) => r.id)).toEqual([shortSub.subscriptionId]);
    expect(twentyFive.body.data[0].days_left).toBe(19);

    // 40 day window includes both the 20-day and monthly plans, sorted by expiry.
    const forty = await api().get('/api/renewals').set(auth(admin.token)).query({ days: 40 });
    expect(forty.body.data.map((r) => r.id)).toEqual([shortSub.subscriptionId, monthlySub.subscriptionId]);
    expect(forty.body.data[1].days_left).toBeGreaterThanOrEqual(26);

    const search = await api().get('/api/renewals').set(auth(admin.token)).query({ days: 40, search: 'Short Window' });
    expect(search.body.data.map((r) => r.id)).toEqual([shortSub.subscriptionId]);
  });

  test('expiry sweep expires lapsed memberships once and reports them under the expired scope', async () => {
    const plan = await createPlan(admin.token, { name: 'Sweep Plan', price: 600, duration_value: 1, duration_unit: 'months' });
    const { subscriptionId } = await activeMembership(admin.token, customer, plan);
    // Simulate a membership that lapsed 3 days ago.
    await pool.query('UPDATE subscriptions SET expiry_date = ?, start_date = ? WHERE id = ?', [
      addDays(todayStr(), -3),
      addDays(todayStr(), -33),
      subscriptionId,
    ]);

    const before = await api().get('/api/renewals/summary').set(auth(admin.token));
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({ expired: 0, upcoming: 0, pending_requests: 0, window_days: 7 });

    const sweep = await api().post('/api/renewals/run-expiry').set(auth(admin.token)).send({});
    expect(sweep.status).toBe(200);
    expect(sweep.body.data.expired).toBe(1);

    const again = await api().post('/api/renewals/run-expiry').set(auth(admin.token)).send({});
    expect(again.body.data.expired).toBe(0);

    const detail = (await api().get(`/api/subscriptions/${subscriptionId}`).set(auth(admin.token))).body.data;
    expect(detail.status).toBe('expired');
    expect(detail.history[0].action).toBe('expired'); // newest first

    const expiredList = await api().get('/api/renewals').set(auth(admin.token)).query({ scope: 'expired' });
    expect(expiredList.status).toBe(200);
    expect(expiredList.body.meta.scope).toBe('expired');
    expect(expiredList.body.data).toHaveLength(1);
    expect(expiredList.body.data[0]).toMatchObject({ id: subscriptionId, days_overdue: 3 });

    const summary = await api().get('/api/renewals/summary').set(auth(admin.token));
    expect(summary.body.data).toMatchObject({ expired: 1, upcoming: 0 });

    // Customer was notified and sees the expired membership in the portal.
    const notes = await api().get('/api/notifications').set(auth(customer.token)).query({ limit: 50 });
    expect(notes.body.data.some((n) => n.title === 'Membership expired')).toBe(true);
    const portalDash = await api().get('/api/portal/dashboard').set(auth(customer.token));
    expect(portalDash.body.data.stats.expired).toBe(1);
    expect(portalDash.body.data.active_subscription).toBeNull();

    // Expired memberships still show up as upcoming? No — only active ones.
    const upcoming = await api().get('/api/renewals').set(auth(admin.token));
    expect(upcoming.body.data).toEqual([]);

    // Renewing the expired membership restores it to active.
    const renewed = await api().post(`/api/subscriptions/${subscriptionId}/renew`).set(auth(admin.token)).send({});
    expect(renewed.body.data.status).toBe('active');
    const expiredAfter = await api().get('/api/renewals').set(auth(admin.token)).query({ scope: 'expired' });
    expect(expiredAfter.body.data).toEqual([]);
  });

  test('renewal tracking endpoints require the renewals.view permission', async () => {
    expect((await api().get('/api/renewals').set(auth(customer.token))).status).toBe(403);
    expect((await api().get('/api/renewals/summary').set(auth(customer.token))).status).toBe(403);
    expect((await api().post('/api/renewals/run-expiry').set(auth(customer.token)).send({})).status).toBe(403);
    const badQuery = await api().get('/api/renewals').set(auth(admin.token)).query({ days: 500 });
    expect(badQuery.status).toBe(422);
  });
});
