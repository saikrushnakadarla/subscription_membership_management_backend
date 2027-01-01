const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { pool, withTransaction } = require('../config/db');
const userModel = require('../models/userModel');
const roleModel = require('../models/roleModel');
const subscriptionModel = require('../models/subscriptionModel');
const paymentModel = require('../models/paymentModel');
const auditService = require('./auditService');
const AppError = require('../utils/AppError');
const { getPagination, buildMeta } = require('../utils/http');
const { round2, toNumber } = require('../utils/money');

const customerFullName = (customer) => `${customer.name} (${customer.email})`;

async function listCustomers(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await userModel.listCustomers(executor, {
    search: query.search,
    status: query.status,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

async function getCustomerDetail(id, executor = pool) {
  const customer = await userModel.findCustomerById(executor, Number(id));
  if (!customer) throw new AppError(404, 'Customer not found.');
  const [subscriptions, payments] = await Promise.all([
    subscriptionModel.listByUser(executor, customer.id, { limit: 100 }),
    paymentModel.listByCustomer(executor, customer.id),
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
    if (await userModel.emailExists(conn, email)) throw new AppError(409, 'A user with this email address already exists.');
    const role = await roleModel.findByName(conn, 'customer');
    if (!role) throw new AppError(500, 'Customer role is not configured.');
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
      action: 'customer.created',
      entityType: 'user',
      entityId: id,
      description: `Customer ${data.name} (${email}) created`,
      newValues: { name: data.name, email, phone: data.phone || null, status: data.status || 'active' },
    });
    return userModel.findCustomerById(conn, id);
  });
}

async function updateCustomer(id, data, actor) {
  return withTransaction(async (conn) => {
    const customer = await userModel.findCustomerById(conn, Number(id));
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
        if (await userModel.emailExists(conn, email, customer.id)) {
          throw new AppError(409, 'A user with this email address already exists.');
        }
        fields.email = email;
      }
    }
    if (data.phone !== undefined) fields.phone = data.phone ? String(data.phone).trim() : null;
    if (data.status !== undefined) fields.status = data.status;
    await userModel.update(conn, customer.id, fields);

    if (data.password) {
      const hash = await bcrypt.hash(data.password, env.bcryptRounds);
      await userModel.updatePassword(conn, customer.id, hash);
    }
    const { password, ...safeData } = data;
    await auditService.record(conn, actor, {
      action: 'customer.updated',
      entityType: 'user',
      entityId: customer.id,
      description: `Customer ${fields.name || customer.name} updated${password ? ' (password reset)' : ''}`,
      newValues: { ...fields, password_reset: Boolean(password) },
    });
    return userModel.findCustomerById(conn, customer.id);
  });
}

async function setCustomerStatus(id, status, actor) {
  return withTransaction(async (conn) => {
    const customer = await userModel.findCustomerById(conn, Number(id));
    if (!customer) throw new AppError(404, 'Customer not found.');
    if (customer.status === status) return customer;
    await userModel.update(conn, customer.id, { status });
    await auditService.record(conn, actor, {
      action: 'customer.status_changed',
      entityType: 'user',
      entityId: customer.id,
      description: `Customer ${customerFullName(customer)} ${status === 'active' ? 'activated' : 'deactivated'}`,
      newValues: { status },
    });
    return userModel.findCustomerById(conn, customer.id);
  });
}

module.exports = { listCustomers, getCustomerDetail, createCustomer, updateCustomer, setCustomerStatus };
