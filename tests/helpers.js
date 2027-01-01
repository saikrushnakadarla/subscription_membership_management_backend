const request = require('supertest');
const app = require('../app');
const env = require('../config/env');
const { pool } = require('../config/db');
const { seed } = require('../scripts/seed');
const { todayStr, addDays } = require('../utils/dates');

const api = () => request(app);

const auth = (token) => ({ Authorization: `Bearer ${token}` });

/** Wipe transactional data and restore baseline seed data (roles, permissions, settings, admin). */
async function resetDatabase() {
  const conn = await pool.getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    const tables = [
      'payments',
      'invoices',
      'subscription_history',
      'subscription_requests',
      'coupon_redemptions',
      'subscriptions',
      'coupons',
      'plan_features',
      'membership_plans',
      'notifications',
      'audit_logs',
      'document_sequences',
      'settings',
    ];
    for (const table of tables) {
      // eslint-disable-next-line no-await-in-loop
      await conn.query(`TRUNCATE TABLE \`${table}\``);
    }
    // Remove every account (including the bootstrap admin) so seed() recreates a pristine admin.
    await conn.query('DELETE FROM users');
    await conn.query('DELETE FROM roles WHERE is_system = 0');
    const [staffRole] = await conn.query("SELECT id FROM roles WHERE name = 'staff'");
    if (staffRole[0]) await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [staffRole[0].id]);
    await conn.query('DELETE rp FROM role_permissions rp LEFT JOIN roles r ON r.id = rp.role_id WHERE r.id IS NULL');
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    conn.release();
  }
  await seed();
}

async function login(email, password) {
  const res = await api().post('/api/auth/login').send({ email, password });
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.data.token, user: res.body.data.user };
}

async function loginAdmin() {
  return login(env.seed.adminEmail, env.seed.adminPassword);
}

let counter = 0;
function unique(prefix = 'user') {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter}`;
}

async function registerCustomer(overrides = {}) {
  const suffix = unique('cust');
  const payload = {
    name: overrides.name || 'Test Customer',
    email: overrides.email || `${suffix}@example.com`,
    phone: overrides.phone || '+91 98765 43210',
    password: overrides.password || 'Secret@123',
  };
  const res = await api().post('/api/auth/register').send(payload);
  if (res.status !== 201) {
    throw new Error(`Register failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.data.token, user: res.body.data.user, password: payload.password, email: payload.email };
}

async function createPlan(token, overrides = {}) {
  const payload = {
    name: overrides.name || `Plan ${unique('p')}`,
    description: overrides.description || 'Test plan',
    price: overrides.price !== undefined ? overrides.price : 1000,
    duration_value: overrides.duration_value !== undefined ? overrides.duration_value : 1,
    duration_unit: overrides.duration_unit || 'months',
    features: overrides.features || ['Feature A', 'Feature B'],
    status: overrides.status || 'active',
  };
  const res = await api().post('/api/plans').set(auth(token)).send(payload);
  if (res.status !== 201) {
    throw new Error(`Create plan failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

async function createCoupon(token, overrides = {}) {
  const payload = {
    code: overrides.code || `SAVE${counter + 1}${Date.now().toString(36).toUpperCase()}`.slice(0, 30),
    description: 'Test coupon',
    discount_type: overrides.discount_type || 'percent',
    discount_value: overrides.discount_value !== undefined ? overrides.discount_value : 10,
    max_discount_amount: overrides.max_discount_amount !== undefined ? overrides.max_discount_amount : null,
    min_order_amount: overrides.min_order_amount !== undefined ? overrides.min_order_amount : 0,
    valid_from: overrides.valid_from || `${addDays(todayStr(), -1)} 00:00:00`,
    valid_until: overrides.valid_until || `${addDays(todayStr(), 30)} 23:59:59`,
    usage_limit: overrides.usage_limit !== undefined ? overrides.usage_limit : null,
    status: overrides.status || 'active',
  };
  const res = await api().post('/api/coupons').set(auth(token)).send(payload);
  if (res.status !== 201) {
    throw new Error(`Create coupon failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

/** Customer purchases a plan through the portal; returns the pending subscription detail. */
async function purchasePlan(customerToken, planId, extra = {}) {
  const res = await api()
    .post('/api/portal/subscriptions')
    .set(auth(customerToken))
    .send({ plan_id: planId, ...extra });
  if (res.status !== 201) {
    throw new Error(`Purchase failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

/** Admin approves a pending subscription. */
async function approveSubscription(token, subscriptionId) {
  const res = await api().post(`/api/subscriptions/${subscriptionId}/approve`).set(auth(token)).send({});
  if (res.status !== 200) {
    throw new Error(`Approve failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

/** Admin records a manual payment. */
async function recordPayment(token, payload, idempotencyKey = null) {
  const req = api().post('/api/payments').set(auth(token));
  if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
  return req.send(payload);
}

async function updateSetting(token, updates) {
  const res = await api().put('/api/settings').set(auth(token)).send(updates);
  if (res.status !== 200) {
    throw new Error(`Update settings failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

/** Full happy-path helper: customer buys plan, admin approves, full payment activates. Returns ids. */
async function activeMembership(adminToken, customer, plan, paymentExtra = {}) {
  const sub = await purchasePlan(customer.token, plan.id);
  await approveSubscription(adminToken, sub.id);
  const res = await recordPayment(adminToken, {
    subscription_id: sub.id,
    amount: Number(sub.total_amount),
    method: 'cash',
    ...paymentExtra,
  });
  if (res.status !== 201) {
    throw new Error(`Payment failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { subscriptionId: sub.id, invoiceId: sub.invoices[0].id, payment: res.body.data.payment, paymentResult: res.body.data };
}

module.exports = {
  api,
  auth,
  pool,
  resetDatabase,
  login,
  loginAdmin,
  unique,
  registerCustomer,
  createPlan,
  createCoupon,
  purchasePlan,
  approveSubscription,
  recordPayment,
  updateSetting,
  activeMembership,
};
