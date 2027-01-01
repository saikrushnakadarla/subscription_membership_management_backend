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
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const { findRoleById } = require('./roleRoutes');
const v = require('../validations/userValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Staff user data access                                              */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT u.id, u.role_id, r.name AS role, u.name, u.email, u.phone, u.status,
         u.last_login_at, u.created_at, u.updated_at
  FROM users u
  JOIN roles r ON r.id = u.role_id`;

async function findUserById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE u.id = ? LIMIT 1`, [id]);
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

async function emailExists(executor, email, excludeId = null) {
  const rows = excludeId
    ? await exec(executor, 'SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1', [email, excludeId])
    : await exec(executor, 'SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  return rows.length > 0;
}

async function listStaffRows(executor, { search, status, role_id, offset, limit }) {
  const where = [`r.name <> 'customer'`];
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
  if (role_id) {
    where.push('u.role_id = ?');
    params.push(role_id);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql} ORDER BY u.created_at ASC, u.id ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function countActiveAdmins(executor, excludeId = null) {
  const params = [];
  let extra = '';
  if (excludeId) {
    extra = ' AND u.id <> ?';
    params.push(excludeId);
  }
  const row = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id
     WHERE r.name = 'admin' AND u.status = 'active'${extra}`,
    params
  );
  return Number(row.total);
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

async function listStaff(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listStaffRows(executor, {
    search: query.search,
    status: query.status,
    role_id: query.role_id,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getStaff(id, executor = pool) {
  const user = await findUserById(executor, Number(id));
  if (!user || user.role === 'customer') throw new AppError(404, 'Staff user not found.');
  return user;
}

async function assertStaffRole(conn, roleId) {
  const role = await findRoleById(conn, Number(roleId));
  if (!role) throw new AppError(422, 'Selected role does not exist.');
  if (role.name === 'customer') throw new AppError(422, 'The customer role cannot be assigned to staff accounts.');
  return role;
}

/** Guard: the system must always keep at least one active administrator. */
async function assertAdminContinuity(conn, target, nextRoleName, nextStatus) {
  const currentlyActiveAdmin = target.role === 'admin' && target.status === 'active';
  const willBeActiveAdmin = nextRoleName === 'admin' && nextStatus === 'active';
  if (currentlyActiveAdmin && !willBeActiveAdmin) {
    const remaining = await countActiveAdmins(conn, target.id);
    if (remaining === 0) throw new AppError(422, 'At least one active administrator account must remain.');
  }
}

async function createStaff(data, actor) {
  return withTransaction(async (conn) => {
    const role = await assertStaffRole(conn, data.role_id);
    const email = String(data.email).trim().toLowerCase();
    if (await emailExists(conn, email)) throw new AppError(409, 'A user with this email address already exists.');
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
      action: 'user.created',
      entityType: 'user',
      entityId: id,
      description: `Staff user ${data.name} (${email}) created with role ${role.name}`,
      newValues: { name: data.name, email, role: role.name, status: data.status || 'active' },
    });
    return getStaff(id, conn);
  });
}

async function updateStaff(id, data, actor) {
  return withTransaction(async (conn) => {
    const target = await getStaff(id, conn);
    const nextRole = data.role_id !== undefined ? await assertStaffRole(conn, data.role_id) : { id: target.role_id, name: target.role };
    const nextStatus = data.status !== undefined ? data.status : target.status;

    if (target.id === actor.id && (nextStatus !== 'active' || nextRole.name !== target.role)) {
      throw new AppError(422, 'You cannot deactivate your own account or change your own role.');
    }
    await assertAdminContinuity(conn, target, nextRole.name, nextStatus);

    const fields = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new AppError(422, 'Name is required.');
      fields.name = name;
    }
    if (data.email !== undefined) {
      const email = String(data.email).trim().toLowerCase();
      if (email !== target.email) {
        if (await emailExists(conn, email, target.id)) {
          throw new AppError(409, 'A user with this email address already exists.');
        }
        fields.email = email;
      }
    }
    if (data.phone !== undefined) fields.phone = data.phone ? String(data.phone).trim() : null;
    if (data.role_id !== undefined) fields.role_id = nextRole.id;
    if (data.status !== undefined) fields.status = nextStatus;
    await updateUserRow(conn, target.id, fields);
    if (data.password) {
      await updateUserPassword(conn, target.id, await bcrypt.hash(data.password, env.bcryptRounds));
    }
    await recordAudit(conn, actor, {
      action: 'user.updated',
      entityType: 'user',
      entityId: target.id,
      description: `Staff user ${fields.name || target.name} updated${data.password ? ' (password reset)' : ''}`,
      newValues: { ...fields, role: nextRole.name, password_reset: Boolean(data.password) },
    });
    return getStaff(target.id, conn);
  });
}

async function setStaffStatus(id, status, actor) {
  return withTransaction(async (conn) => {
    const target = await getStaff(id, conn);
    if (target.status === status) return target;
    if (target.id === actor.id && status !== 'active') {
      throw new AppError(422, 'You cannot deactivate your own account.');
    }
    await assertAdminContinuity(conn, target, target.role, status);
    await updateUserRow(conn, target.id, { status });
    await recordAudit(conn, actor, {
      action: 'user.status_changed',
      entityType: 'user',
      entityId: target.id,
      description: `Staff user ${target.name} ${status === 'active' ? 'activated' : 'deactivated'}`,
      newValues: { status },
    });
    return getStaff(target.id, conn);
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listStaffHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listStaff(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const createStaffHandler = asyncHandler(async (req, res) => {
  const user = await createStaff(req.body, getActor(req));
  return sendSuccess(res, user, 'Staff user created successfully.', 201);
});

const updateStaffHandler = asyncHandler(async (req, res) => {
  const user = await updateStaff(req.params.id, req.body, getActor(req));
  return sendSuccess(res, user, 'Staff user updated successfully.');
});

const setStaffStatusHandler = asyncHandler(async (req, res) => {
  const user = await setStaffStatus(req.params.id, req.body.status, getActor(req));
  return sendSuccess(res, user, `Staff user ${req.body.status === 'active' ? 'activated' : 'deactivated'} successfully.`);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /users:
 *   get:
 *     tags: [Users]
 *     summary: List staff accounts - admins and non-customer roles (users.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [active, inactive] } }
 *       - { name: role_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated staff users, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/User' } }, meta: { type: object } } } } } }
 *   post:
 *     tags: [Users]
 *     summary: Create a staff account and assign a non-customer role (users.manage)
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [name, email, role_id, password], properties: { name: { type: string }, email: { type: string, format: email }, phone: { type: string }, role_id: { type: integer }, password: { type: string, format: password }, status: { type: string, enum: [active, inactive] } } } } }
 *     responses:
 *       201: { description: Staff user created }
 *       409: { $ref: '#/components/responses/Conflict' }
 */
router.get('/', requirePermission('users.view'), validate({ query: v.listStaffQuery }), listStaffHandler);
router.post('/', requirePermission('users.manage'), validate({ body: v.createStaffSchema }), createStaffHandler);

/**
 * @openapi
 * /users/{id}:
 *   put:
 *     tags: [Users]
 *     summary: Update a staff account, role, status or password (users.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { name: { type: string }, email: { type: string, format: email }, phone: { type: string, nullable: true }, role_id: { type: integer }, password: { type: string, format: password }, status: { type: string, enum: [active, inactive] } } } } } }
 *     responses:
 *       200: { description: Updated }
 *       422: { description: Guard triggered (self-deactivation, last admin) }
 *   /users/{id}/status:
 *     patch:
 *       tags: [Users]
 *       summary: Activate or deactivate a staff account (users.manage)
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { required: true, content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] } } } } } }
 *       responses:
 *         200: { description: Status updated }
 *         422: { description: Guard triggered }
 */
router.put('/:id', requirePermission('users.manage'), validate({ params: idParam, body: v.updateStaffSchema }), updateStaffHandler);
router.patch('/:id/status', requirePermission('users.manage'), validate({ params: idParam, body: v.staffStatusSchema }), setStaffStatusHandler);

module.exports = { router };
