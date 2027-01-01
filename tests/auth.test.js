const {
  api,
  auth,
  resetDatabase,
  login,
  loginAdmin,
  registerCustomer,
  unique,
  pool,
} = require('./helpers');
const env = require('../config/env');

beforeEach(async () => {
  await resetDatabase();
});

describe('system', () => {
  test('health endpoint reports database connectivity', async () => {
    const res = await api().get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ok', database: 'connected' });
  });

  test('unknown routes return a structured 404', async () => {
    const res = await api().get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, code: 'ROUTE_NOT_FOUND' });
  });

  test('malformed JSON returns a 400', async () => {
    const res = await api().post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_JSON');
  });

  test('swagger document is generated', async () => {
    const res = await api().get('/api/docs.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect(res.body.paths['/auth/login']).toBeDefined();
    expect(res.body.paths['/portal/subscriptions']).toBeDefined();
  });
});

describe('registration and login', () => {
  test('registers a customer, normalizes email and never returns the password hash', async () => {
    const res = await api().post('/api/auth/register').send({
      name: 'Priya Sharma',
      email: '  Priya@Example.COM ',
      phone: '+91 98765 43210',
      password: 'Secret@123',
      confirm_password: 'Secret@123',
    });
    expect(res.status).toBe(201);
    expect(res.body.data.token).toBeTruthy();
    expect(res.body.data.user).toMatchObject({
      name: 'Priya Sharma',
      email: 'priya@example.com',
      role: 'customer',
      status: 'active',
    });
    expect(res.body.data.user.permissions).toEqual([]);
    expect(res.body.data.user.password_hash).toBeUndefined();
  });

  test('rejects duplicate email, weak passwords and mismatched confirmation', async () => {
    const existing = await registerCustomer({ email: 'dupe@example.com' });

    const dup = await api().post('/api/auth/register').send({
      name: 'Another Person',
      email: 'DUPE@example.com',
      password: 'Secret@123',
    });
    expect(dup.status).toBe(409);

    const weak = await api().post('/api/auth/register').send({
      name: 'Weak Password',
      email: 'weak@example.com',
      password: 'password',
    });
    expect(weak.status).toBe(422);
    expect(weak.body.code).toBe('VALIDATION_ERROR');
    expect(weak.body.errors.some((e) => e.field === 'password')).toBe(true);

    const mismatch = await api().post('/api/auth/register').send({
      name: 'Mismatch',
      email: 'mismatch@example.com',
      password: 'Secret@123',
      confirm_password: 'Secret@124',
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.errors.some((e) => e.field === 'confirm_password')).toBe(true);

    const badEmail = await api().post('/api/auth/register').send({
      name: 'Bad Email',
      email: 'not-an-email',
      password: 'Secret@123',
    });
    expect(badEmail.status).toBe(422);
    expect(existing.token).toBeTruthy();
  });

  test('customers cannot self-register as admin', async () => {
    const res = await api().post('/api/auth/register').send({
      name: 'Sneaky User',
      email: 'sneaky@example.com',
      password: 'Secret@123',
      role: 'admin',
      role_id: 1,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.user.role).toBe('customer');
    expect(res.body.data.user.permissions).toEqual([]);
  });

  test('login succeeds with valid credentials and fails with wrong ones', async () => {
    const customer = await registerCustomer({ email: 'login@example.com' });
    const ok = await login('login@example.com', customer.password);
    expect(ok.user.id).toBe(customer.user.id);
    expect(ok.token).toBeTruthy();

    const wrong = await api().post('/api/auth/login').send({ email: 'login@example.com', password: 'WrongPass1' });
    expect(wrong.status).toBe(401);

    const unknown = await api().post('/api/auth/login').send({ email: 'nobody@example.com', password: 'WrongPass1' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.message).toBe('Invalid email or password.');
  });

  test('deactivated accounts cannot sign in and existing tokens stop working', async () => {
    const customer = await registerCustomer();
    const admin = await loginAdmin();
    const off = await api().patch(`/api/customers/${customer.user.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(off.status).toBe(200);

    const blocked = await api().post('/api/auth/login').send({ email: customer.email, password: customer.password });
    expect(blocked.status).toBe(403);

    const withOldToken = await api().get('/api/auth/me').set(auth(customer.token));
    expect(withOldToken.status).toBe(403);
  });

  test('admin login returns the full permission set', async () => {
    const admin = await loginAdmin();
    expect(admin.user.role).toBe('admin');
    expect(admin.user.permissions).toHaveLength(21);
    expect(admin.user.permissions).toEqual(expect.arrayContaining(['plans.manage', 'audit.view', 'settings.manage']));
  });
});

describe('profile and password', () => {
  test('me requires a valid token', async () => {
    const none = await api().get('/api/auth/me');
    expect(none.status).toBe(401);
    const bad = await api().get('/api/auth/me').set(auth('not-a-real-token'));
    expect(bad.status).toBe(401);

    const customer = await registerCustomer();
    const me = await api().get('/api/auth/me').set(auth(customer.token));
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe(customer.email);
  });

  test('updates own profile and changes password', async () => {
    const customer = await registerCustomer();
    const profile = await api().put('/api/auth/profile').set(auth(customer.token)).send({ name: 'Updated Name', phone: '' });
    expect(profile.status).toBe(200);
    expect(profile.body.data.user).toMatchObject({ name: 'Updated Name', phone: null });

    const wrongCurrent = await api()
      .put('/api/auth/password')
      .set(auth(customer.token))
      .send({ current_password: 'NotMyPassword1', new_password: 'NewSecret@456' });
    expect(wrongCurrent.status).toBe(422);

    const samePassword = await api()
      .put('/api/auth/password')
      .set(auth(customer.token))
      .send({ current_password: customer.password, new_password: customer.password });
    expect(samePassword.status).toBe(422);

    const changed = await api()
      .put('/api/auth/password')
      .set(auth(customer.token))
      .send({ current_password: customer.password, new_password: 'NewSecret@456' });
    expect(changed.status).toBe(200);

    const oldLogin = await api().post('/api/auth/login').send({ email: customer.email, password: customer.password });
    expect(oldLogin.status).toBe(401);
    const newLogin = await api().post('/api/auth/login').send({ email: customer.email, password: 'NewSecret@456' });
    expect(newLogin.status).toBe(200);

    // Old token is still valid until expiry (stateless JWT) — profile reflects the new name.
    const me = await api().get('/api/auth/me').set(auth(customer.token));
    expect(me.body.data.user.name).toBe('Updated Name');
  });
});

describe('role-based access control', () => {
  let admin;
  let customer;
  let staff;

  beforeEach(async () => {
    admin = await loginAdmin();
    customer = await registerCustomer();
    const rolesRes = await api().get('/api/roles').set(auth(admin.token));
    const staffRole = rolesRes.body.data.roles.find((r) => r.name === 'staff');
    const email = `${unique('staff')}@example.com`;
    const created = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Staff Member',
      email,
      role_id: staffRole.id,
      password: 'Staff@12345',
    });
    expect(created.status).toBe(201);
    staff = await login(email, 'Staff@12345');
  });

  test('unauthenticated requests are rejected with 401', async () => {
    expect((await api().get('/api/plans')).status).toBe(401);
    expect((await api().get('/api/dashboard')).status).toBe(401);
    expect((await api().get('/api/portal/dashboard')).status).toBe(401);
  });

  test('customers cannot use admin endpoints or the admin dashboard', async () => {
    const plans = await api().get('/api/plans').set(auth(customer.token));
    expect(plans.status).toBe(403);
    const customers = await api().get('/api/customers').set(auth(customer.token));
    expect(customers.status).toBe(403);
    const subs = await api().get('/api/subscriptions').set(auth(customer.token));
    expect(subs.status).toBe(403);
    const dash = await api().get('/api/dashboard').set(auth(customer.token));
    expect(dash.status).toBe(403);
    // Customer portal works.
    const portal = await api().get('/api/portal/dashboard').set(auth(customer.token));
    expect(portal.status).toBe(200);
  });

  test('admins and staff cannot use the customer portal', async () => {
    expect((await api().get('/api/portal/dashboard').set(auth(admin.token))).status).toBe(403);
    expect((await api().get('/api/portal/dashboard').set(auth(staff.token))).status).toBe(403);
  });

  test('staff has operational permissions but no plans/coupons/users/settings/audit management', async () => {
    // Allowed
    expect((await api().get('/api/plans').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/dashboard').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/customers').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/subscriptions').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/payments').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/invoices').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/coupons').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/renewals').set(auth(staff.token))).status).toBe(200);
    expect((await api().get('/api/reports').set(auth(staff.token))).status).toBe(200);

    // Forbidden
    const planPayload = { name: 'Blocked Plan', price: 100, duration_value: 1, duration_unit: 'months' };
    expect((await api().post('/api/plans').set(auth(staff.token)).send(planPayload)).status).toBe(403);
    const couponPayload = {
      code: 'BLOCKED10',
      discount_type: 'percent',
      discount_value: 10,
      valid_from: '2026-01-01 00:00:00',
      valid_until: '2027-01-01 00:00:00',
    };
    expect((await api().post('/api/coupons').set(auth(staff.token)).send(couponPayload)).status).toBe(403);
    expect((await api().get('/api/users').set(auth(staff.token))).status).toBe(403);
    expect((await api().get('/api/roles').set(auth(staff.token))).status).toBe(403);
    expect((await api().get('/api/settings').set(auth(staff.token))).status).toBe(403);
    expect((await api().get('/api/audit-logs').set(auth(staff.token))).status).toBe(403);
  });

  test('permission changes take effect immediately without a new token', async () => {
    // Grant staff coupons.manage through the staff role.
    const rolesRes = await api().get('/api/roles').set(auth(admin.token));
    const staffRole = rolesRes.body.data.roles.find((r) => r.name === 'staff');
    const perms = rolesRes.body.data.permissions;
    const manageId = perms.find((p) => p.name === 'coupons.manage').id;
    const updated = await api()
      .put(`/api/roles/${staffRole.id}`)
      .set(auth(admin.token))
      .send({ permission_ids: [...staffRole.permission_ids, manageId] });
    expect(updated.status).toBe(200);

    const payload = {
      code: 'STAFFNOW10',
      discount_type: 'percent',
      discount_value: 10,
      valid_from: '2026-01-01 00:00:00',
      valid_until: '2027-01-01 00:00:00',
    };
    const created = await api().post('/api/coupons').set(auth(staff.token)).send(payload);
    expect(created.status).toBe(201);
  });

  test('staff accounts with a custom role receive exactly that role permission set', async () => {
    const rolesRes = await api().get('/api/roles').set(auth(admin.token));
    const viewPerm = rolesRes.body.data.permissions.find((p) => p.name === 'reports.view');
    const roleRes = await api().post('/api/roles').set(auth(admin.token)).send({
      name: 'Report Viewer',
      description: 'Can only view reports',
      permission_ids: [viewPerm.id],
    });
    expect(roleRes.status).toBe(201);
    const email = `${unique('viewer')}@example.com`;
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Report Viewer',
      email,
      role_id: roleRes.body.data.id,
      password: 'Viewer@12345',
    });
    const viewer = await login(email, 'Viewer@12345');

    expect((await api().get('/api/reports').set(auth(viewer.token))).status).toBe(200);
    expect((await api().get('/api/dashboard').set(auth(viewer.token))).status).toBe(403);
    expect((await api().get('/api/customers').set(auth(viewer.token))).status).toBe(403);
    expect((await api().get('/api/users').set(auth(viewer.token))).status).toBe(403);
  });

  test('audit log records authentication events', async () => {
    const res = await api().get('/api/audit-logs').set(auth(admin.token)).query({ action: 'auth.registered' });
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data[0].action).toBe('auth.registered');
  });
});

describe('environment', () => {
  test('tests run against the application database configured via DB_NAME', () => {
    expect(env.db.name).toBe(process.env.DB_NAME || 'subscription-membership-management');
    expect(env.isTest).toBe(true);
  });

  test('database pool is alive', async () => {
    const [rows] = await pool.query('SELECT 1 AS ok');
    expect(rows[0].ok).toBe(1);
  });
});
