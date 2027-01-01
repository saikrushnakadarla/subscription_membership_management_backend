const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { pool, withTransaction } = require('../config/db');
const userModel = require('../models/userModel');
const roleModel = require('../models/roleModel');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');

async function listStaff(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await userModel.listStaff(executor, {
    search: query.search,
    status: query.status,
    role_id: query.role_id,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getStaff(id, executor = pool) {
  const user = await userModel.findById(executor, Number(id));
  if (!user || user.role === 'customer') throw new AppError(404, 'Staff user not found.');
  return user;
}

async function assertStaffRole(conn, roleId) {
  const role = await roleModel.findById(conn, Number(roleId));
  if (!role) throw new AppError(422, 'Selected role does not exist.');
  if (role.name === 'customer') throw new AppError(422, 'The customer role cannot be assigned to staff accounts.');
  return role;
}

/** Guard: the system must always keep at least one active administrator. */
async function assertAdminContinuity(conn, target, nextRoleName, nextStatus) {
  const currentlyActiveAdmin = target.role === 'admin' && target.status === 'active';
  const willBeActiveAdmin = nextRoleName === 'admin' && nextStatus === 'active';
  if (currentlyActiveAdmin && !willBeActiveAdmin) {
    const remaining = await userModel.countActiveAdmins(conn, target.id);
    if (remaining === 0) throw new AppError(422, 'At least one active administrator account must remain.');
  }
}

async function createStaff(data, actor) {
  return withTransaction(async (conn) => {
    const role = await assertStaffRole(conn, data.role_id);
    const email = String(data.email).trim().toLowerCase();
    if (await userModel.emailExists(conn, email)) throw new AppError(409, 'A user with this email address already exists.');
    const hash = await bcrypt.hash(data.password, env.bcryptRounds);
    const id = await userModel.create(conn, {
      role_id: role.id,
      name: String(data.name).trim(),
      email,
      phone: data.phone ? String(data.phone).trim() : null,
      password_hash: hash,
      status: data.status || 'active',
    });
    await auditService.record(conn, actor, {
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
        if (await userModel.emailExists(conn, email, target.id)) {
          throw new AppError(409, 'A user with this email address already exists.');
        }
        fields.email = email;
      }
    }
    if (data.phone !== undefined) fields.phone = data.phone ? String(data.phone).trim() : null;
    if (data.role_id !== undefined) fields.role_id = nextRole.id;
    if (data.status !== undefined) fields.status = nextStatus;
    await userModel.update(conn, target.id, fields);
    if (data.password) {
      await userModel.updatePassword(conn, target.id, await bcrypt.hash(data.password, env.bcryptRounds));
    }
    await auditService.record(conn, actor, {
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
    await userModel.update(conn, target.id, { status });
    await auditService.record(conn, actor, {
      action: 'user.status_changed',
      entityType: 'user',
      entityId: target.id,
      description: `Staff user ${target.name} ${status === 'active' ? 'activated' : 'deactivated'}`,
      newValues: { status },
    });
    return getStaff(target.id, conn);
  });
}

module.exports = { listStaff, getStaff, createStaff, updateStaff, setStaffStatus };
