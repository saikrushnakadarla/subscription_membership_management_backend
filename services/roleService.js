const { pool, withTransaction } = require('../config/db');
const roleModel = require('../models/roleModel');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');

const RESERVED_NAMES = ['admin', 'staff', 'customer', 'administrator', 'system'];
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]{1,40}$/;

async function getMeta(executor = pool) {
  const [roles, permissions] = await Promise.all([roleModel.listRoles(executor), roleModel.listPermissions(executor)]);
  return { roles, permissions };
}

async function getRole(id, executor = pool) {
  const roles = await roleModel.listRoles(executor);
  const role = roles.find((r) => r.id === Number(id));
  if (!role) throw new AppError(404, 'Role not found.');
  return role;
}

async function assertValidPermissions(conn, permissionIds = []) {
  const all = await roleModel.listPermissions(conn);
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
    const roles = await roleModel.listRoles(conn);
    if (roles.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
      throw new AppError(409, `A role named "${name}" already exists.`);
    }
    const permissionIds = await assertValidPermissions(conn, data.permission_ids || []);
    const id = await roleModel.create(conn, { name, description: data.description || null });
    await roleModel.setPermissions(conn, id, permissionIds);
    await auditService.record(conn, actor, {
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
    const role = await roleModel.findById(conn, Number(id));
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
      const roles = await roleModel.listRoles(conn);
      if (roles.some((r) => r.id !== role.id && r.name.toLowerCase() === name.toLowerCase())) {
        throw new AppError(409, `A role named "${name}" already exists.`);
      }
      fields.name = name;
    }
    if (data.description !== undefined) fields.description = data.description || null;
    await roleModel.update(conn, role.id, fields);

    let permissionIds = null;
    if (data.permission_ids !== undefined) {
      permissionIds = await assertValidPermissions(conn, data.permission_ids);
      await roleModel.setPermissions(conn, role.id, permissionIds);
    }
    await auditService.record(conn, actor, {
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
    const role = await roleModel.findById(conn, Number(id));
    if (!role) throw new AppError(404, 'Role not found.');
    if (role.is_system) throw new AppError(422, 'Built-in roles cannot be deleted.');
    const userCount = await roleModel.countUsers(conn, role.id);
    if (userCount > 0) {
      throw new AppError(409, `This role is assigned to ${userCount} user(s). Reassign them before deleting the role.`);
    }
    await roleModel.remove(conn, role.id);
    await auditService.record(conn, actor, {
      action: 'role.deleted',
      entityType: 'role',
      entityId: role.id,
      description: `Role "${role.name}" deleted`,
    });
    return { id: role.id };
  });
}

module.exports = { getMeta, getRole, createRole, updateRole, deleteRole };
