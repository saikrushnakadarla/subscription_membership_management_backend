const {
  api,
  auth,
  resetDatabase,
  loginAdmin,
  registerCustomer,
  createPlan,
  createCoupon,
  purchasePlan,
  unique,
} = require('./helpers');
const { todayStr, addDays } = require('../utils/dates');

let admin;
let customer;

beforeEach(async () => {
  await resetDatabase();
  admin = await loginAdmin();
  customer = await registerCustomer();
});

describe('membership plans', () => {
  test('creates a plan with features and returns normalized fields', async () => {
    const res = await api().post('/api/plans').set(auth(admin.token)).send({
      name: 'Gold Monthly',
      description: 'Great plan',
      price: 1499.5,
      duration_value: 1,
      duration_unit: 'months',
      features: ['Gym access', 'Locker', '  Sauna  '],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: 'Gold Monthly',
      slug: 'gold-monthly',
      price: 1499.5,
      duration_value: 1,
      duration_unit: 'months',
      status: 'active',
    });
    expect(res.body.data.features.map((f) => f.feature)).toEqual(['Gym access', 'Locker', 'Sauna']);
  });

  test('validates plan input', async () => {
    const empty = await api().post('/api/plans').set(auth(admin.token)).send({});
    expect(empty.status).toBe(422);
    const fields = empty.body.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['name', 'price', 'duration_value', 'duration_unit']));

    const negative = await api().post('/api/plans').set(auth(admin.token)).send({
      name: 'Negative Plan',
      price: -10,
      duration_value: 0,
      duration_unit: 'weeks',
    });
    expect(negative.status).toBe(422);

    const badFeature = await api().post('/api/plans').set(auth(admin.token)).send({
      name: 'Bad Feature Plan',
      price: 100,
      duration_value: 1,
      duration_unit: 'months',
      features: [''],
    });
    expect(badFeature.status).toBe(422);
  });

  test('rejects duplicate plan names', async () => {
    await createPlan(admin.token, { name: 'Duplicate Plan' });
    const dup = await api().post('/api/plans').set(auth(admin.token)).send({
      name: 'Duplicate Plan',
      price: 500,
      duration_value: 1,
      duration_unit: 'months',
    });
    expect(dup.status).toBe(409);
  });

  test('lists, searches, sorts and filters plans', async () => {
    await createPlan(admin.token, { name: 'Basic Plan', price: 500 });
    await createPlan(admin.token, { name: 'Premium Plan', price: 2500 });
    await createPlan(admin.token, { name: 'Hidden Plan', price: 100, status: 'inactive' });

    const all = await api().get('/api/plans').set(auth(admin.token));
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBe(3);

    const search = await api().get('/api/plans').set(auth(admin.token)).query({ search: 'premium' });
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].name).toBe('Premium Plan');

    const active = await api().get('/api/plans').set(auth(admin.token)).query({ status: 'active' });
    expect(active.body.data.every((p) => p.status === 'active')).toBe(true);
    expect(active.body.meta.total).toBe(2);

    const sorted = await api().get('/api/plans').set(auth(admin.token)).query({ sort: 'price_asc', status: 'active' });
    expect(sorted.body.data.map((p) => p.price)).toEqual([500, 2500]);

    const paged = await api().get('/api/plans').set(auth(admin.token)).query({ page: 1, limit: 2 });
    expect(paged.body.data).toHaveLength(2);
    expect(paged.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2 });
  });

  test('updates plan details and replaces features', async () => {
    const plan = await createPlan(admin.token, { name: 'Silver Plan', price: 900 });
    const res = await api().put(`/api/plans/${plan.id}`).set(auth(admin.token)).send({
      name: 'Silver Plus',
      price: 1200,
      duration_value: 6,
      duration_unit: 'months',
      features: ['One', 'Two'],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'Silver Plus', price: 1200, duration_value: 6, duration_unit: 'months' });
    expect(res.body.data.features.map((f) => f.feature)).toEqual(['One', 'Two']);

    // Omitted fields stay untouched.
    const partial = await api().put(`/api/plans/${plan.id}`).set(auth(admin.token)).send({ price: 1300 });
    expect(partial.status).toBe(200);
    expect(partial.body.data.duration_value).toBe(6);
    expect(partial.body.data.features).toHaveLength(2);

    const missing = await api().put('/api/plans/999999').set(auth(admin.token)).send({ price: 10 });
    expect(missing.status).toBe(404);
  });

  test('toggles status and hides inactive plans from the customer portal', async () => {
    const plan = await createPlan(admin.token, { name: 'Toggle Plan' });
    const off = await api().patch(`/api/plans/${plan.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(off.status).toBe(200);
    expect(off.body.data.status).toBe('inactive');

    const portalList = await api().get('/api/portal/plans').set(auth(customer.token));
    expect(portalList.status).toBe(200);
    expect(portalList.body.data).toHaveLength(0);

    const portalDetail = await api().get(`/api/portal/plans/${plan.id}`).set(auth(customer.token));
    expect(portalDetail.status).toBe(404);

    const purchase = await api().post('/api/portal/subscriptions').set(auth(customer.token)).send({ plan_id: plan.id });
    expect(purchase.status).toBe(422);

    await api().patch(`/api/plans/${plan.id}/status`).set(auth(admin.token)).send({ status: 'active' });
    const visible = await api().get('/api/portal/plans').set(auth(customer.token));
    expect(visible.body.data).toHaveLength(1);
    expect(visible.body.data[0].features).toHaveLength(2);
    const detail = await api().get(`/api/portal/plans/${plan.id}`).set(auth(customer.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.id).toBe(plan.id);
  });

  test('deletes unused plans but refuses to delete plans with subscriptions', async () => {
    const unused = await createPlan(admin.token, { name: 'Unused Plan' });
    const deleted = await api().delete(`/api/plans/${unused.id}`).set(auth(admin.token));
    expect(deleted.status).toBe(200);
    expect((await api().get(`/api/plans/${unused.id}`).set(auth(admin.token))).status).toBe(404);

    const used = await createPlan(admin.token, { name: 'Used Plan' });
    await purchasePlan(customer.token, used.id);
    const blocked = await api().delete(`/api/plans/${used.id}`).set(auth(admin.token));
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/deactivate/i);
  });
});

describe('coupons', () => {
  const baseCoupon = () => ({
    code: `SAVE${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    description: 'Percent off',
    discount_type: 'percent',
    discount_value: 20,
    max_discount_amount: 500,
    min_order_amount: 1000,
    valid_from: `${addDays(todayStr(), -1)} 00:00:00`,
    valid_until: `${addDays(todayStr(), 20)} 23:59:59`,
    usage_limit: 2,
  });

  test('creates, normalizes code and lists coupons', async () => {
    const payload = { ...baseCoupon(), code: 'welcome20' };
    const res = await api().post('/api/coupons').set(auth(admin.token)).send(payload);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ code: 'WELCOME20', discount_type: 'percent', discount_value: 20, used_count: 0 });

    const dup = await api().post('/api/coupons').set(auth(admin.token)).send({ ...baseCoupon(), code: 'WELCOME20' });
    expect(dup.status).toBe(409);

    const list = await api().get('/api/coupons').set(auth(admin.token)).query({ search: 'welcome' });
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBe(1);
    expect(list.body.data[0].code).toBe('WELCOME20');
  });

  test('validates coupon fields', async () => {
    const tooMuch = await api().post('/api/coupons').set(auth(admin.token)).send({ ...baseCoupon(), discount_value: 150 });
    expect(tooMuch.status).toBe(422);

    const badWindow = await api().post('/api/coupons').set(auth(admin.token)).send({
      ...baseCoupon(),
      valid_from: `${addDays(todayStr(), 5)} 00:00:00`,
      valid_until: `${addDays(todayStr(), 1)} 00:00:00`,
    });
    expect(badWindow.status).toBe(422);

    const badCode = await api().post('/api/coupons').set(auth(admin.token)).send({ ...baseCoupon(), code: 'bad code!' });
    expect(badCode.status).toBe(422);
  });

  test('customer previews a valid coupon and gets clear errors for invalid ones', async () => {
    const plan = await createPlan(admin.token, { name: 'Coupon Plan', price: 2000 });
    await createCoupon(admin.token, { code: 'PREVIEW20', discount_type: 'percent', discount_value: 20, max_discount_amount: 300 });

    const ok = await api().post('/api/portal/coupons/validate').set(auth(customer.token)).send({ code: 'preview20', plan_id: plan.id });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ price: 2000, discount: 300, total: 1700 });
    expect(ok.body.data.coupon.code).toBe('PREVIEW20');

    const missing = await api().post('/api/portal/coupons/validate').set(auth(customer.token)).send({ code: 'NOPE', plan_id: plan.id });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('COUPON_INVALID');

    await createCoupon(admin.token, { code: 'MINORDER', discount_type: 'fixed', discount_value: 100, min_order_amount: 5000 });
    const minOrder = await api().post('/api/portal/coupons/validate').set(auth(customer.token)).send({ code: 'MINORDER', plan_id: plan.id });
    expect(minOrder.status).toBe(422);
    expect(minOrder.body.code).toBe('COUPON_MIN_ORDER');

    const expired = await createCoupon(admin.token, {
      code: 'OLDCOUPON',
      valid_from: `${addDays(todayStr(), -10)} 00:00:00`,
      valid_until: `${addDays(todayStr(), -1)} 23:59:59`,
    });
    const expiredRes = await api().post('/api/portal/coupons/validate').set(auth(customer.token)).send({ code: expired.code, plan_id: plan.id });
    expect(expiredRes.status).toBe(422);
    expect(expiredRes.body.code).toBe('COUPON_EXPIRED');
  });

  test('coupon usage counts on purchase, respects usage limit and tracks redemptions', async () => {
    const plan = await createPlan(admin.token, { name: 'Limited Plan', price: 1000 });
    const coupon = await createCoupon(admin.token, { code: 'ONCEONLY', discount_type: 'fixed', discount_value: 100, usage_limit: 1 });

    const sub = await purchasePlan(customer.token, plan.id, { coupon_code: 'onceonly' });
    expect(sub.total_amount).toBe(900);
    expect(sub.invoices[0]).toMatchObject({ amount: 900, discount_amount: 100, status: 'unpaid' });
    expect(sub.payment_status).toBe('unpaid');

    const detail = await api().get(`/api/coupons/${coupon.id}`).set(auth(admin.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.used_count).toBe(1);
    expect(detail.body.data.redemptions).toHaveLength(1);
    expect(detail.body.data.redemptions[0]).toMatchObject({
      subscription_id: sub.id,
      customer_email: customer.email,
      discount_amount: 100,
    });

    const second = await api().post('/api/portal/subscriptions').set(auth(customer.token)).send({ plan_id: plan.id, coupon_code: 'ONCEONLY' });
    expect(second.status).toBe(422);
    expect(second.body.code).toBe('COUPON_LIMIT_REACHED');

    // A failed purchase with an invalid coupon must not create a subscription.
    const badCoupon = await api().post('/api/portal/subscriptions').set(auth(customer.token)).send({ plan_id: plan.id, coupon_code: 'DOESNOTEXIST' });
    expect(badCoupon.status).toBe(422);
    const subs = await api().get('/api/portal/subscriptions').set(auth(customer.token));
    expect(subs.body.data).toHaveLength(1);
  });

  test('updates, toggles and deletes coupons with guards', async () => {
    const plan = await createPlan(admin.token, { name: 'Edit Coupon Plan', price: 1000 });
    const coupon = await createCoupon(admin.token, { code: 'EDITABLE', discount_type: 'percent', discount_value: 10 });

    const updated = await api().put(`/api/coupons/${coupon.id}`).set(auth(admin.token)).send({
      code: 'EDITED',
      discount_type: 'fixed',
      discount_value: 250,
      description: 'Now fixed',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ code: 'EDITED', discount_type: 'fixed', discount_value: 250, description: 'Now fixed' });

    const toggled = await api().patch(`/api/coupons/${coupon.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(toggled.status).toBe(200);
    expect(toggled.body.data.status).toBe('inactive');

    const preview = await api().post('/api/portal/coupons/validate').set(auth(customer.token)).send({ code: 'EDITED', plan_id: plan.id });
    expect(preview.status).toBe(422);
    expect(preview.body.code).toBe('COUPON_INACTIVE');

    const removeUnused = await api().delete(`/api/coupons/${coupon.id}`).set(auth(admin.token));
    expect(removeUnused.status).toBe(200);

    const used = await createCoupon(admin.token, { code: 'REDEEMED', discount_type: 'fixed', discount_value: 50 });
    await purchasePlan(customer.token, plan.id, { coupon_code: 'REDEEMED' });
    const blocked = await api().delete(`/api/coupons/${used.id}`).set(auth(admin.token));
    expect(blocked.status).toBe(409);

    const lowerLimit = await api().put(`/api/coupons/${used.id}`).set(auth(admin.token)).send({ usage_limit: 0 });
    expect(lowerLimit.status).toBe(422);

    const missing = await api().get('/api/coupons/999999').set(auth(admin.token));
    expect(missing.status).toBe(404);
  });
});
