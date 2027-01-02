const router = require('express').Router();
const { pool, exec, execOne, withTransaction } = require('../config/db');
const {
  AppError,
  asyncHandler,
  sendSuccess,
  validate,
  authenticate,
  requirePermission,
  getActor,
  buildUpdate,
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const v = require('../validations/userValidation');
const { idParam } = require('../validations/common');
const { emptyQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Role & permission data access                                       */
/* ------------------------------------------------------------------ */

const RESERVED_NAMES = ['admin', 'staff', 'customer', 'administrator', 'system'];
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]{1,40}$/;

async function listPermissions(executor = pool) {
  return exec(executor, 'SELECT id, name, module, description FROM permissions ORDER BY module, name');
}

async function listRoles(executor = pool) {
  const roles = await exec(
    executor,
    `SELECT r.id, r.name, r.description, r.is_system, r.created_at,
            (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count
     FROM roles r ORDER BY FIELD(r.name, 'admin', 'staff', 'customer'), r.id`
  );
  const perms = await exec(executor, 'SELECT rp.role_id, rp.permission_id FROM role_permissions rp');
  const map = new Map();
  for (const row of perms) {
    if (!map.has(row.role_id)) map.set(row.role_id, []);
    map.get(row.role_id).push(row.permission_id);
  }
  return roles.map((role) => ({ ...role, is_system: Boolean(role.is_system), permission_ids: map.get(role.id) || [] }));
}

async function findRoleById(executor, id) {
  return execOne(executor, 'SELECT id, name, description, is_system FROM roles WHERE id = ? LIMIT 1', [id]);
}

async function findRoleByName(executor, name) {
  return execOne(executor, 'SELECT id, name, description, is_system FROM roles WHERE name = ? LIMIT 1', [name]);
}

async function createRoleRow(executor, { name, description }) {
  const [result] = await executor.execute(
    'INSERT INTO roles (name, description, is_system) VALUES (?, ?, 0)',
    [name, description || null]
  );
  return result.insertId;
}

async function updateRoleRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE roles SET ${clause} WHERE id = ?`, [...values, id]);
}

async function removeRoleRow(executor, id) {
  await executor.execute('DELETE FROM roles WHERE id = ?', [id]);
}

async function setPermissions(executor, roleId, permissionIds) {
  await executor.execute('DELETE FROM role_permissions WHERE role_id = ?', [roleId]);
  const unique = [...new Set(permissionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  for (const pid of unique) {
    // eslint-disable-next-line no-await-in-loop
    await executor.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, pid]);
  }
}

async function countRoleUsers(executor, roleId) {
  const row = await execOne(executor, 'SELECT COUNT(*) AS total FROM users WHERE role_id = ?', [roleId]);
  return Number(row.total);
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

async function getMeta(executor = pool) {
  const [roles, permissions] = await Promise.all([listRoles(executor), listPermissions(executor)]);
  return { roles, permissions };
}

async function getRole(id, executor = pool) {
  const roles = await listRoles(executor);
  const role = roles.find((r) => r.id === Number(id));
  if (!role) throw new AppError(404, 'Role not found.');
  return role;
}

async function assertValidPermissions(conn, permissionIds = []) {
  const all = await listPermissions(conn);
  const validIds = new Set(all.map((p) => p.id));
  const clean = [...new Set((permissionIds || []).map(Number))];
  for (const id of clean) {
    if (!validIds.has(id)) throw new AppError(422, `Permission ${id} does not exist.`);
  }
  return clean;
}

async function createRole(data, actor) {
  return withTransaction(async (conn) => {
    const name = String(data.name).trim();
    if (!NAME_PATTERN.test(name)) {
      throw new AppError(422, 'Role name must be 2-40 characters and start with a letter (letters, numbers, spaces, - or _).');
    }
    if (RESERVED_NAMES.includes(name.toLowerCase())) {
      throw new AppError(422, `"${name}" is a reserved role name.`);
    }
    const roles = await listRoles(conn);
    if (roles.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
      throw new AppError(409, `A role named "${name}" already exists.`);
    }
    const permissionIds = await assertValidPermissions(conn, data.permission_ids || []);
    const id = await createRoleRow(conn, { name, description: data.description || null });
    await setPermissions(conn, id, permissionIds);
    await recordAudit(conn, actor, {
      action: 'role.created',
      entityType: 'role',
      entityId: id,
      description: `Role "${name}" created with ${permissionIds.length} permission(s)`,
      newValues: { name, permission_ids: permissionIds },
    });
    return getRole(id, conn);
  });
}

async function updateRole(id, data, actor) {
  return withTransaction(async (conn) => {
    const role = await findRoleById(conn, Number(id));
    if (!role) throw new AppError(404, 'Role not found.');
    if (role.name === 'admin') {
      throw new AppError(422, 'The Administrator role always has every permission and cannot be modified.');
    }
    if (role.name === 'customer') {
      throw new AppError(422, 'The Customer role provides portal access only and cannot be modified.');
    }
    const fields = {};
    if (data.name !== undefined && data.name !== role.name) {
      if (role.is_system) throw new AppError(422, 'Built-in role names cannot be changed.');
      const name = String(data.name).trim();
      if (!NAME_PATTERN.test(name)) {
        throw new AppError(422, 'Role name must be 2-40 characters and start with a letter (letters, numbers, spaces, - or _).');
      }
      if (RESERVED_NAMES.includes(name.toLowerCase())) throw new AppError(422, `"${name}" is a reserved role name.`);
      const roles = await listRoles(conn);
      if (roles.some((r) => r.id !== role.id && r.name.toLowerCase() === name.toLowerCase())) {
        throw new AppError(409, `A role named "${name}" already exists.`);
      }
      fields.name = name;
    }
    if (data.description !== undefined) fields.description = data.description || null;
    await updateRoleRow(conn, role.id, fields);

    let permissionIds = null;
    if (data.permission_ids !== undefined) {
      permissionIds = await assertValidPermissions(conn, data.permission_ids);
      await setPermissions(conn, role.id, permissionIds);
    }
    await recordAudit(conn, actor, {
      action: 'role.updated',
      entityType: 'role',
      entityId: role.id,
      description: `Role "${fields.name || role.name}" updated`,
      newValues: { ...fields, ...(permissionIds ? { permission_ids: permissionIds } : {}) },
    });
    return getRole(role.id, conn);
  });
}

async function deleteRole(id, actor) {
  return withTransaction(async (conn) => {
    const role = await findRoleById(conn, Number(id));
    if (!role) throw new AppError(404, 'Role not found.');
    if (role.is_system) throw new AppError(422, 'Built-in roles cannot be deleted.');
    const userCount = await countRoleUsers(conn, role.id);
    if (userCount > 0) {
      throw new AppError(409, `This role is assigned to ${userCount} user(s). Reassign them before deleting the role.`);
    }
    await removeRoleRow(conn, role.id);
    await recordAudit(conn, actor, {
      action: 'role.deleted',
      entityType: 'role',
      entityId: role.id,
      description: `Role "${role.name}" deleted`,
    });
    return { id: role.id };
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const rolesMeta = asyncHandler(async (req, res) => sendSuccess(res, await getMeta()));

const createRoleHandler = asyncHandler(async (req, res) => {
  const role = await createRole(req.body, getActor(req));
  return sendSuccess(res, role, 'Role created successfully.', 201);
});

const updateRoleHandler = asyncHandler(async (req, res) => {
  const role = await updateRole(req.params.id, req.body, getActor(req));
  return sendSuccess(res, role, 'Role updated successfully.');
});

const deleteRoleHandler = asyncHandler(async (req, res) => {
  await deleteRole(req.params.id, getActor(req));
  return sendSuccess(res, null, 'Role deleted successfully.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /roles:
 *   get:
 *     tags: [Roles]
 *     summary: List roles with their permission ids plus the permission catalogue (users.view)
 *     responses:
 *       200:
 *         description: Roles and permissions catalogue
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     roles:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id: { type: integer }
 *                           name: { type: string }
 *                           description: { type: string, nullable: true }
 *                           is_system: { type: boolean }
 *                           permission_ids: { type: array, items: { type: integer } }
 *                           user_count: { type: integer }
 *                           created_at: { type: string }
 *                     permissions:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id: { type: integer }
 *                           name: { type: string, example: plans.manage }
 *                           module: { type: string, example: plans }
 *                           description: { type: string, nullable: true }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     tags: [Roles]
 *     summary: Create a custom role with permissions (users.manage)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: Membership Operator }
 *               description: { type: string }
 *               permission_ids: { type: array, items: { type: integer } }
 *     responses:
 *       201: { description: Role created }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       409: { $ref: '#/components/responses/Conflict' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', requirePermission('users.view'), validate({ query: emptyQuery }), rolesMeta);
router.post('/', requirePermission('users.manage'), validate({ body: v.createRoleSchema }), createRoleHandler);

/**
 * @openapi
 * /roles/{id}:
 *   put:
 *     tags: [Roles]
 *     summary: Update a custom role or the staff role permissions (users.manage). Admin and customer roles are locked.
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               description: { type: string }
 *               permission_ids: { type: array, items: { type: integer } }
 *     responses:
 *       200: { description: Role updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { description: Validation error or built-in role locked }
 *   delete:
 *     tags: [Roles]
 *     summary: Delete a custom role that has no users (users.manage)
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     responses:
 *       200: { description: Role deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       409: { description: Role is assigned to users or is a built-in role }
 */
router.put('/:id', requirePermission('users.manage'), validate({ params: idParam, body: v.updateRoleSchema }), updateRoleHandler);
router.delete('/:id', requirePermission('users.manage'), validate({ params: idParam }), deleteRoleHandler);

module.exports = {
  router,
  RESERVED_NAMES,
  NAME_PATTERN,
  listPermissions,
  listRoles,
  findRoleById,
  findRoleByName,
  createRoleRow,
  updateRoleRow,
  removeRoleRow,
  setPermissions,
  countRoleUsers,
  getMeta,
  getRole,
  assertValidPermissions,
  createRole,
  updateRole,
  deleteRole,
};
