const router = require('express').Router();
const bcrypt = require('bcryptjs');
const env = require('../config/env');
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
  getActor,
  buildUpdate,
  likeTerm,
  round2,
  toNumber,
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const { findRoleByName } = require('./roleRoutes');
const { listSubscriptionsByUser } = require('./subscriptionRoutes');
const { listPaymentsByCustomer } = require('./paymentRoutes');
const v = require('../validations/customerValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Customer data access                                                */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT u.id, u.role_id, r.name AS role, u.name, u.email, u.phone, u.status,
         u.last_login_at, u.created_at, u.updated_at
  FROM users u
  JOIN roles r ON r.id = u.role_id`;

const customerFullName = (customer) => `${customer.name} (${customer.email})`;

async function emailExists(executor, email, excludeId = null) {
  const rows = excludeId
    ? await exec(executor, 'SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1', [email, excludeId])
    : await exec(executor, 'SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  return rows.length > 0;
}

async function createUserRow(executor, data) {
  const [result] = await executor.execute(
    'INSERT INTO users (role_id, name, email, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, ?)',
    [data.role_id, data.name, data.email, data.phone || null, data.password_hash, data.status || 'active']
  );
  return result.insertId;
}

async function updateUserRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE users SET ${clause} WHERE id = ?`, [...values, id]);
}

async function updateUserPassword(executor, id, passwordHash) {
  await executor.execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
}

/** Customers are users with the system role "customer". */
async function listCustomerRows(executor, { search, status, offset, limit }) {
  const where = [`r.name = 'customer'`];
  const params = [];
  if (search) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term);
  }
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `SELECT u.id, u.name, u.email, u.phone, u.status, u.last_login_at, u.created_at,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = u.id) AS total_subscriptions,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active') AS active_subscriptions,
            (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.customer_id = u.id) AS total_paid,
            (SELECT COALESCE(SUM(s.balance_amount), 0) FROM subscriptions s
              WHERE s.user_id = u.id AND s.status IN ('pending','active','expired')) AS outstanding
     FROM users u JOIN roles r ON r.id = u.role_id
     ${whereSql}
     ORDER BY u.created_at DESC, u.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findCustomerById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE u.id = ? AND r.name = 'customer' LIMIT 1`, [id]);
}

async function countCustomers(executor) {
  const row = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'customer'`
  );
  return Number(row.total);
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

async function listCustomers(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listCustomerRows(executor, {
    search: query.search,
    status: query.status,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getCustomerDetail(id, executor = pool) {
  const customer = await findCustomerById(executor, Number(id));
  if (!customer) throw new AppError(404, 'Customer not found.');
  const [subscriptions, payments] = await Promise.all([
    listSubscriptionsByUser(executor, customer.id, { limit: 100 }),
    listPaymentsByCustomer(executor, customer.id),
  ]);
  const summary = {
    total_subscriptions: subscriptions.length,
    active_subscriptions: subscriptions.filter((s) => s.status === 'active').length,
    total_paid: round2(payments.reduce((sum, p) => sum + toNumber(p.amount), 0)),
    outstanding_balance: round2(
      subscriptions
        .filter((s) => ['pending', 'active', 'expired'].includes(s.status))
        .reduce((sum, s) => sum + toNumber(s.balance_amount), 0)
    ),
  };
  return { customer, summary, subscriptions, payments };
}

async function createCustomer(data, actor) {
  return withTransaction(async (conn) => {
    const email = String(data.email).trim().toLowerCase();
    if (await emailExists(conn, email)) throw new AppError(409, 'A user with this email address already exists.');
    const role = await findRoleByName(conn, 'customer');
    if (!role) throw new AppError(500, 'Customer role is not configured.');
    const hash = await bcrypt.hash(data.password, env.bcryptRounds);
    const id = await createUserRow(conn, {
      role_id: role.id,
      name: String(data.name).trim(),
      email,
      phone: data.phone ? String(data.phone).trim() : null,
      password_hash: hash,
      status: data.status || 'active',
    });
    await recordAudit(conn, actor, {
      action: 'customer.created',
      entityType: 'user',
      entityId: id,
      description: `Customer ${data.name} (${email}) created`,
      newValues: { name: data.name, email, phone: data.phone || null, status: data.status || 'active' },
    });
    return findCustomerById(conn, id);
  });
}

async function updateCustomer(id, data, actor) {
  return withTransaction(async (conn) => {
    const customer = await findCustomerById(conn, Number(id));
    if (!customer) throw new AppError(404, 'Customer not found.');
    const fields = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new AppError(422, 'Name is required.');
      fields.name = name;
    }
    if (data.email !== undefined) {
      const email = String(data.email).trim().toLowerCase();
      if (email !== customer.email) {
        if (await emailExists(conn, email, customer.id)) {
          throw new AppError(409, 'A user with this email address already exists.');
        }
        fields.email = email;
      }
    }
    if (data.phone !== undefined) fields.phone = data.phone ? String(data.phone).trim() : null;
    if (data.status !== undefined) fields.status = data.status;
    await updateUserRow(conn, customer.id, fields);

    if (data.password) {
      const hash = await bcrypt.hash(data.password, env.bcryptRounds);
      await updateUserPassword(conn, customer.id, hash);
    }
    const { password, ...safeData } = data;
    await recordAudit(conn, actor, {
      action: 'customer.updated',
      entityType: 'user',
      entityId: customer.id,
      description: `Customer ${fields.name || customer.name} updated${password ? ' (password reset)' : ''}`,
      newValues: { ...fields, password_reset: Boolean(password) },
    });
    return findCustomerById(conn, customer.id);
  });
}

async function setCustomerStatus(id, status, actor) {
  return withTransaction(async (conn) => {
    const customer = await findCustomerById(conn, Number(id));
    if (!customer) throw new AppError(404, 'Customer not found.');
    if (customer.status === status) return customer;
    await updateUserRow(conn, customer.id, { status });
    await recordAudit(conn, actor, {
      action: 'customer.status_changed',
      entityType: 'user',
      entityId: customer.id,
      description: `Customer ${customerFullName(customer)} ${status === 'active' ? 'activated' : 'deactivated'}`,
      newValues: { status },
    });
    return findCustomerById(conn, customer.id);
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listCustomersHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listCustomers(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const getCustomerHandler = asyncHandler(async (req, res) => sendSuccess(res, await getCustomerDetail(req.params.id)));

const createCustomerHandler = asyncHandler(async (req, res) => {
  const customer = await createCustomer(req.body, getActor(req));
  return sendSuccess(res, customer, 'Customer created successfully.', 201);
});

const updateCustomerHandler = asyncHandler(async (req, res) => {
  const customer = await updateCustomer(req.params.id, req.body, getActor(req));
  return sendSuccess(res, customer, 'Customer updated successfully.');
});

const setCustomerStatusHandler = asyncHandler(async (req, res) => {
  const customer = await setCustomerStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, customer, `Customer ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /customers:
 *   get:
 *     tags: [Customers]
 *     summary: List customers with subscription and payment totals (customers.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *     responses:
 *       200: { description: Paginated customers }
 *   post:
 *     tags: [Customers]
 *     summary: Create a customer account (customers.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password]
 *             properties:
 *               name: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               password: { type: string, format: password }
 *               status: { type: string, enum: [active, inactive] }
 *     responses:
 *       201: { description: Customer created }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('customers.view'), validate({ query: v.listCustomersQuery }), listCustomersHandler);
router.post('/', requirePermission('customers.manage'), validate({ body: v.createCustomerSchema }), createCustomerHandler);

/**
 * @openapi
 * /customers/{id}:
 *   get:
 *     tags: [Customers]
 *     summary: Customer profile with subscriptions, payments and summary (customers.view)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Customer detail }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     tags: [Customers]
 *     summary: Update a customer; optional password resets the login password (customers.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       content: { application/json: { schema: { type: object, properties: { name: { type: string }, email: { type: string, format: email }, phone: { type: string, nullable: true }, status: { type: string, enum: [active, inactive] }, password: { type: string, format: password } } } } }
 *     responses:
 *       200: { description: Updated }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/:id', requirePermission('customers.view'), validate({ params: idParam }), getCustomerHandler);
router.put('/:id', requirePermission('customers.manage'), validate({ params: idParam, body: v.updateCustomerSchema }), updateCustomerHandler);

/**
 * @openapi
 * /customers/{id}/status:
 *   patch:
 *     tags: [Customers]
 *     summary: Activate or deactivate a customer (customers.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } }
 *     responses:
 *       200: { description: Status updated }
 */
router.patch('/:id/status', requirePermission('customers.manage'), validate({ params: idParam, body: v.customerStatusSchema }), setCustomerStatusHandler);

module.exports = {
  router,
  listCustomerRows,
  findCustomerById,
  countCustomers,
  listCustomers,
  getCustomerDetail,
  createCustomer,
  updateCustomer,
  setCustomerStatus,
  listCustomersHandler,
  getCustomerHandler,
  createCustomerHandler,
  updateCustomerHandler,
  setCustomerStatusHandler,
};
