const {
  api,
  auth,
  resetDatabase,
  login,
  loginAdmin,
  registerCustomer,
  createPlan,
  purchasePlan,
  unique,
} = require('./helpers');
const env = require('../config/env');

let admin;

beforeEach(async () => {
  await resetDatabase();
  admin = await loginAdmin();
});

describe('customers', () => {
  test('admin creates a customer who can sign in, and duplicate emails are rejected', async () => {
    const email = `${unique('made')}@example.com`;
    const res = await api().post('/api/customers').set(auth(admin.token)).send({
      name: 'Walk-in Customer',
      email,
      phone: '9876543210',
      password: 'Secret@123',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'Walk-in Customer', email, role: 'customer', status: 'active' });
    expect(res.body.data.password_hash).toBeUndefined();

    const loggedIn = await login(email, 'Secret@123');
    expect(loggedIn.user.role).toBe('customer');

    const dup = await api().post('/api/customers').set(auth(admin.token)).send({
      name: 'Copy Cat',
      email: email.toUpperCase(),
      password: 'Secret@123',
    });
    expect(dup.status).toBe(409);
  });

  test('lists and searches customers with pagination', async () => {
    await registerCustomer({ name: 'Aarav Mehta', email: 'aarav@example.com' });
    await registerCustomer({ name: 'Diya Kapoor', email: 'diya@example.com' });
    await registerCustomer({ name: 'Kabir Rao', email: 'kabir@example.com' });

    const list = await api().get('/api/customers').set(auth(admin.token)).query({ limit: 2 });
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.meta.total).toBe(3);

    const search = await api().get('/api/customers').set(auth(admin.token)).query({ search: 'diya' });
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].email).toBe('diya@example.com');

    // Staff accounts are not listed as customers.
    const roles = await api().get('/api/roles').set(auth(admin.token));
    const staffRole = roles.body.data.roles.find((r) => r.name === 'staff');
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Not A Customer',
      email: `${unique('staff')}@example.com`,
      role_id: staffRole.id,
      password: 'Staff@12345',
    });
    const after = await api().get('/api/customers').set(auth(admin.token));
    expect(after.body.meta.total).toBe(3);
  });

  test('shows customer profile with subscription and payment summary', async () => {
    const customer = await registerCustomer({ name: 'Profile Customer' });
    const res = await api().get(`/api/customers/${customer.user.id}`).set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.customer).toMatchObject({ id: customer.user.id, name: 'Profile Customer' });
    expect(res.body.data.summary).toEqual({
      total_subscriptions: 0,
      active_subscriptions: 0,
      total_paid: 0,
      outstanding_balance: 0,
    });
    expect(res.body.data.subscriptions).toEqual([]);
    expect(res.body.data.payments).toEqual([]);

    const missing = await api().get('/api/customers/999999').set(auth(admin.token));
    expect(missing.status).toBe(404);

    // A staff user id is not a customer.
    const staffId = admin.user.id;
    const notCustomer = await api().get(`/api/customers/${staffId}`).set(auth(admin.token));
    expect(notCustomer.status).toBe(404);
  });

  test('updates customer details and resets password', async () => {
    const customer = await registerCustomer();
    const updated = await api().put(`/api/customers/${customer.user.id}`).set(auth(admin.token)).send({
      name: 'Renamed Customer',
      phone: '+91 90000 00000',
      password: 'ResetPass@456',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ name: 'Renamed Customer', phone: '+91 90000 00000' });

    const oldLogin = await api().post('/api/auth/login').send({ email: customer.email, password: customer.password });
    expect(oldLogin.status).toBe(401);
    const newLogin = await api().post('/api/auth/login').send({ email: customer.email, password: 'ResetPass@456' });
    expect(newLogin.status).toBe(200);
  });

  test('activates and deactivates customers', async () => {
    const customer = await registerCustomer();
    const off = await api().patch(`/api/customers/${customer.user.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(off.status).toBe(200);
    expect(off.body.data.status).toBe('inactive');

    const filtered = await api().get('/api/customers').set(auth(admin.token)).query({ status: 'inactive' });
    expect(filtered.body.meta.total).toBe(1);

    const on = await api().patch(`/api/customers/${customer.user.id}/status`).set(auth(admin.token)).send({ status: 'active' });
    expect(on.body.data.status).toBe('active');
  });
});

describe('staff users', () => {
  async function roleByName(name) {
    const res = await api().get('/api/roles').set(auth(admin.token));
    return res.body.data.roles.find((r) => r.name === name);
  }

  test('admin creates staff accounts in non-customer roles only', async () => {
    const staffRole = await roleByName('staff');
    const adminRole = await roleByName('admin');
    const customerRole = await roleByName('customer');

    const email = `${unique('staff')}@example.com`;
    const created = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Operations Staff',
      email,
      role_id: staffRole.id,
      password: 'Staff@12345',
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ email, role: 'staff', status: 'active' });
    expect(created.body.data.password_hash).toBeUndefined();

    const staffLogin = await login(email, 'Staff@12345');
    expect(staffLogin.user.role).toBe('staff');
    expect(staffLogin.user.permissions).toContain('payments.manage');
    expect(staffLogin.user.permissions).not.toContain('users.manage');

    const asCustomer = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Bad Role',
      email: `${unique('staff')}@example.com`,
      role_id: customerRole.id,
      password: 'Staff@12345',
    });
    expect(asCustomer.status).toBe(422);

    const secondAdmin = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Second Admin',
      email: `${unique('admin')}@example.com`,
      role_id: adminRole.id,
      password: 'Admin@12345',
    });
    expect(secondAdmin.status).toBe(201);
    expect(secondAdmin.body.data.role).toBe('admin');
  });

  test('lists staff accounts without customers and filters by role/status', async () => {
    const staffRole = await roleByName('staff');
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Filter Staff',
      email: `${unique('staff')}@example.com`,
      role_id: staffRole.id,
      password: 'Staff@12345',
    });
    await registerCustomer();

    const all = await api().get('/api/users').set(auth(admin.token));
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBe(2); // bootstrap admin + new staff
    expect(all.body.data.every((u) => u.role !== 'customer')).toBe(true);

    const staffOnly = await api().get('/api/users').set(auth(admin.token)).query({ role_id: staffRole.id });
    expect(staffOnly.body.meta.total).toBe(1);
    expect(staffOnly.body.data[0].name).toBe('Filter Staff');
  });

  test('updates staff role and details, and deactivation blocks sign-in', async () => {
    const staffRole = await roleByName('staff');
    const adminRole = await roleByName('admin');
    const email = `${unique('staff')}@example.com`;
    const created = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Promoted Staff',
      email,
      role_id: staffRole.id,
      password: 'Staff@12345',
    });
    const staffId = created.body.data.id;

    const promoted = await api().put(`/api/users/${staffId}`).set(auth(admin.token)).send({
      name: 'Promoted Admin',
      role_id: adminRole.id,
    });
    expect(promoted.status).toBe(200);
    expect(promoted.body.data).toMatchObject({ name: 'Promoted Admin', role: 'admin' });

    const off = await api().patch(`/api/users/${staffId}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(off.status).toBe(200);
    const blocked = await api().post('/api/auth/login').send({ email, password: 'Staff@12345' });
    expect(blocked.status).toBe(403);

    const reset = await api().put(`/api/users/${staffId}`).set(auth(admin.token)).send({ password: 'BrandNew@789', status: 'active' });
    expect(reset.status).toBe(200);
    const relogin = await api().post('/api/auth/login').send({ email, password: 'BrandNew@789' });
    expect(relogin.status).toBe(200);

    const missing = await api().put('/api/users/999999').set(auth(admin.token)).send({ name: 'Ghost' });
    expect(missing.status).toBe(404);
  });

  test('guards: no self-deactivation, no self role change, no last-admin removal', async () => {
    const selfOff = await api().patch(`/api/users/${admin.user.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(selfOff.status).toBe(422);

    const adminRole = await roleByName('admin');
    const staffRole = await roleByName('staff');
    const selfRole = await api().put(`/api/users/${admin.user.id}`).set(auth(admin.token)).send({ role_id: staffRole.id });
    expect(selfRole.status).toBe(422);

    // With a second admin, one admin can deactivate the other but never themselves.
    const second = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Second Admin',
      email: `${unique('admin')}@example.com`,
      role_id: adminRole.id,
      password: 'Admin@12345',
    });
    const off = await api().patch(`/api/users/${second.body.data.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(off.status).toBe(200);

    // The deactivated admin cannot be demoted by themselves, and the remaining admin is protected.
    const stillSelf = await api().patch(`/api/users/${admin.user.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });
    expect(stillSelf.status).toBe(422);
  });

  test('cannot deactivate the only active administrator through role update', async () => {
    const staffRole = await roleByName('staff');
    // Add a second admin, deactivate the first via the second, then try to demote the last one.
    const adminRole = await roleByName('admin');
    const secondEmail = `${unique('admin')}@example.com`;
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Second Admin',
      email: secondEmail,
      role_id: adminRole.id,
      password: 'Admin@12345',
    });
    const second = await login(secondEmail, 'Admin@12345');
    // Second admin deactivates the bootstrap admin.
    const off = await api().patch(`/api/users/${admin.user.id}/status`).set(auth(second.token)).send({ status: 'inactive' });
    expect(off.status).toBe(200);
    // Second admin is now the last active admin and cannot deactivate themselves or switch to staff.
    expect((await api().patch(`/api/users/${second.user.id}/status`).set(auth(second.token)).send({ status: 'inactive' })).status).toBe(422);
    expect((await api().put(`/api/users/${second.user.id}`).set(auth(second.token)).send({ role_id: staffRole.id })).status).toBe(422);
  });
});

describe('roles & permissions', () => {
  test('returns roles with permission ids and the full permission catalogue', async () => {
    const res = await api().get('/api/roles').set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.roles.map((r) => r.name)).toEqual(['admin', 'staff', 'customer']);
    expect(res.body.data.permissions).toHaveLength(21);
    const adminRole = res.body.data.roles.find((r) => r.name === 'admin');
    expect(adminRole.permission_ids).toHaveLength(21);
    const customerRole = res.body.data.roles.find((r) => r.name === 'customer');
    expect(customerRole.permission_ids).toEqual([]);
    const staffRole = res.body.data.roles.find((r) => r.name === 'staff');
    expect(staffRole.permission_ids).toHaveLength(14);
  });

  test('creates, updates and deletes a custom role', async () => {
    const meta = (await api().get('/api/roles').set(auth(admin.token))).body.data;
    const permissionIds = meta.permissions.filter((p) => ['dashboard.view', 'reports.view'].includes(p.name)).map((p) => p.id);

    const created = await api().post('/api/roles').set(auth(admin.token)).send({
      name: 'Analyst',
      description: 'Read-only analyst',
      permission_ids: permissionIds,
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'Analyst', is_system: false, user_count: 0 });
    expect(created.body.data.permission_ids.sort()).toEqual(permissionIds.sort());

    const dup = await api().post('/api/roles').set(auth(admin.token)).send({ name: 'analyst' });
    expect(dup.status).toBe(409);

    const reserved = await api().post('/api/roles').set(auth(admin.token)).send({ name: 'Administrator' });
    expect(reserved.status).toBe(422);

    const badPermission = await api().post('/api/roles').set(auth(admin.token)).send({ name: 'Bad Perms', permission_ids: [999999] });
    expect(badPermission.status).toBe(422);

    const renamed = await api().put(`/api/roles/${created.body.data.id}`).set(auth(admin.token)).send({
      name: 'Senior Analyst',
      permission_ids: [permissionIds[0]],
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe('Senior Analyst');
    expect(renamed.body.data.permission_ids).toEqual([permissionIds[0]]);

    // Role in use cannot be deleted.
    const userRes = await api().post('/api/users').set(auth(admin.token)).send({
      name: 'An Analyst',
      email: `${unique('analyst')}@example.com`,
      role_id: created.body.data.id,
      password: 'Analyst@12345',
    });
    expect(userRes.status).toBe(201);
    const inUse = await api().delete(`/api/roles/${created.body.data.id}`).set(auth(admin.token));
    expect(inUse.status).toBe(409);

    // After deleting the user the role can be removed.
    await api().put(`/api/users/${userRes.body.data.id}`).set(auth(admin.token)).send({ status: 'inactive' });
    // (no delete endpoint for users by design) — create a fresh unused role and delete that instead.
    const unused = await api().post('/api/roles').set(auth(admin.token)).send({ name: 'Temporary Role', permission_ids: [] });
    const deleted = await api().delete(`/api/roles/${unused.body.data.id}`).set(auth(admin.token));
    expect(deleted.status).toBe(200);
  });

  test('built-in roles are protected', async () => {
    const meta = (await api().get('/api/roles').set(auth(admin.token))).body.data;
    const adminRole = meta.roles.find((r) => r.name === 'admin');
    const customerRole = meta.roles.find((r) => r.name === 'customer');
    const staffRole = meta.roles.find((r) => r.name === 'staff');

    expect((await api().put(`/api/roles/${adminRole.id}`).set(auth(admin.token)).send({ permission_ids: [] })).status).toBe(422);
    expect((await api().put(`/api/roles/${customerRole.id}`).set(auth(admin.token)).send({ permission_ids: [1] })).status).toBe(422);
    expect((await api().put(`/api/roles/${adminRole.id}`).set(auth(admin.token)).send({ name: 'Super Admin' })).status).toBe(422);
    expect((await api().delete(`/api/roles/${staffRole.id}`).set(auth(admin.token))).status).toBe(422);

    // Staff permissions are editable, but the staff role cannot be renamed.
    const renamed = await api().put(`/api/roles/${staffRole.id}`).set(auth(admin.token)).send({ name: 'Operators' });
    expect(renamed.status).toBe(422);
    const updated = await api().put(`/api/roles/${staffRole.id}`).set(auth(admin.token)).send({ permission_ids: staffRole.permission_ids.slice(0, 3) });
    expect(updated.status).toBe(200);
    expect(updated.body.data.permission_ids).toHaveLength(3);
  });

  test('admin account cannot be locked out of permissions after staff role changes', async () => {
    const meta = (await api().get('/api/roles').set(auth(admin.token))).body.data;
    const staffRole = meta.roles.find((r) => r.name === 'staff');
    await api().put(`/api/roles/${staffRole.id}`).set(auth(admin.token)).send({ permission_ids: [] });
    // Admin still has everything.
    const me = await api().get('/api/auth/me').set(auth(admin.token));
    expect(me.body.data.user.permissions).toHaveLength(21);
    // A new staff user with an empty staff role gets no admin permissions.
    const email = `${unique('nostaff')}@example.com`;
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'No Permissions Staff',
      email,
      role_id: staffRole.id,
      password: 'Staff@12345',
    });
    const staff = await login(email, 'Staff@12345');
    expect(staff.user.permissions).toEqual([]);
    expect((await api().get('/api/dashboard').set(auth(staff.token))).status).toBe(403);
  });
});

describe('settings, audit and notifications', () => {
  test('settings expose business rules and can be updated by admins only', async () => {
    const get = await api().get('/api/settings').set(auth(admin.token));
    expect(get.status).toBe(200);
    expect(get.body.data.settings).toMatchObject({
      company_name: 'MemberHub',
      activation_mode: 'on_full_payment',
      renewal_reminder_days: '7',
      invoice_due_days: '7',
    });

    const update = await api().put('/api/settings').set(auth(admin.token)).send({
      company_name: 'Acme Fitness',
      activation_mode: 'on_approval',
      renewal_reminder_days: 15,
      invoice_due_days: 10,
    });
    expect(update.status).toBe(200);
    expect(update.body.data.settings).toMatchObject({
      company_name: 'Acme Fitness',
      activation_mode: 'on_approval',
      renewal_reminder_days: '15',
      invoice_due_days: '10',
    });

    const invalid = await api().put('/api/settings').set(auth(admin.token)).send({ activation_mode: 'whenever', renewal_reminder_days: 0 });
    expect(invalid.status).toBe(422);

    const customer = await registerCustomer();
    expect((await api().get('/api/settings').set(auth(customer.token))).status).toBe(403);
  });

  test('users with settings.view but not settings.manage can read but not write settings', async () => {
    const meta = (await api().get('/api/roles').set(auth(admin.token))).body.data;
    const viewPerm = meta.permissions.find((p) => p.name === 'settings.view');
    const role = await api().post('/api/roles').set(auth(admin.token)).send({ name: 'Settings Reader', permission_ids: [viewPerm.id] });
    const email = `${unique('reader')}@example.com`;
    await api().post('/api/users').set(auth(admin.token)).send({
      name: 'Settings Reader',
      email,
      role_id: role.body.data.id,
      password: 'Reader@12345',
    });
    const reader = await login(email, 'Reader@12345');
    expect((await api().get('/api/settings').set(auth(reader.token))).status).toBe(200);
    expect((await api().put('/api/settings').set(auth(reader.token)).send({ company_name: 'Hacked' })).status).toBe(403);
  });

  test('audit logs are filterable and searchable', async () => {
    const customer = await registerCustomer({ name: 'Audit Target' });
    await api().patch(`/api/customers/${customer.user.id}/status`).set(auth(admin.token)).send({ status: 'inactive' });

    const all = await api().get('/api/audit-logs').set(auth(admin.token)).query({ limit: 50 });
    expect(all.status).toBe(200);
    expect(all.body.data.length).toBeGreaterThanOrEqual(2); // registration + status change
    expect(all.body.data[0].actor_name).toBe(env.seed.adminName);
    const registration = all.body.data.find((row) => row.action === 'auth.registered');
    expect(registration).toMatchObject({ actor_role: 'customer', entity_type: 'user' });

    const filtered = await api().get('/api/audit-logs').set(auth(admin.token)).query({ action: 'customer.status_changed' });
    expect(filtered.body.data.every((row) => row.action === 'customer.status_changed')).toBe(true);
    expect(filtered.body.data).toHaveLength(1);

    const searched = await api().get('/api/audit-logs').set(auth(admin.token)).query({ search: 'Audit Target' });
    expect(searched.body.data.length).toBeGreaterThanOrEqual(1);
  });

  test('notifications: unread count, mark one read, mark all read, and ownership isolation', async () => {
    const customer = await registerCustomer();
    const other = await registerCustomer();
    const empty = await api().get('/api/notifications').set(auth(customer.token));
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual([]);
    const zero = await api().get('/api/notifications/unread-count').set(auth(customer.token));
    expect(zero.body.data).toEqual({ count: 0 });

    // A plan purchase notifies the customer ("request received") and staff (new request).
    const plan = await createPlan(admin.token, { name: 'Notify Plan', price: 500 });
    await purchasePlan(customer.token, plan.id);

    const afterPurchase = await api().get('/api/notifications').set(auth(customer.token));
    expect(afterPurchase.body.data.length).toBeGreaterThanOrEqual(1);
    expect(afterPurchase.body.data[0]).toMatchObject({ title: 'Membership request received', is_read: false });
    // Staff who can manage subscriptions also receive a notification.
    const adminNotes = await api().get('/api/notifications').set(auth(admin.token));
    expect(adminNotes.body.data.some((n) => n.title === 'New membership request')).toBe(true);
    const count = await api().get('/api/notifications/unread-count').set(auth(customer.token));
    expect(count.body.data.count).toBe(afterPurchase.body.data.length);

    const unreadOnly = await api().get('/api/notifications').set(auth(customer.token)).query({ unread_only: 'true' });
    expect(unreadOnly.body.data.length).toBe(count.body.data.count);

    const first = afterPurchase.body.data[0].id;
    const read = await api().patch(`/api/notifications/${first}/read`).set(auth(customer.token));
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({ id: first, is_read: true });
    const countAfterOne = await api().get('/api/notifications/unread-count').set(auth(customer.token));
    expect(countAfterOne.body.data.count).toBe(count.body.data.count - 1);

    // Another customer cannot mark someone else's notification as read.
    const stolen = await api().patch(`/api/notifications/${first}/read`).set(auth(other.token));
    expect(stolen.status).toBe(404);
    expect((await api().patch('/api/notifications/999999/read').set(auth(customer.token))).status).toBe(404);

    const readAll = await api().post('/api/notifications/read-all').set(auth(customer.token));
    expect(readAll.status).toBe(200);
    expect(readAll.body.data.updated).toBe(countAfterOne.body.data.count);
    const countAfter = await api().get('/api/notifications/unread-count').set(auth(customer.token));
    expect(countAfter.body.data.count).toBe(0);
  });
});
