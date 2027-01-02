/* eslint-disable no-console */
const bcrypt = require('bcryptjs');
const env = require('../../config/env');
const { pool } = require('../../config/db');

const PERMISSIONS = [
  ['dashboard.view', 'Dashboard', 'View dashboard statistics'],
  ['plans.view', 'Membership Plans', 'View membership plans'],
  ['plans.manage', 'Membership Plans', 'Create, edit, activate/deactivate and delete plans'],
  ['customers.view', 'Customers', 'View customer directory and profiles'],
  ['customers.manage', 'Customers', 'Create, edit and deactivate customers'],
  ['subscriptions.view', 'Subscriptions', 'View subscriptions and history'],
  ['subscriptions.manage', 'Subscriptions', 'Approve, activate, renew, change plan and cancel subscriptions'],
  ['payments.view', 'Payments', 'View manual payments and receipts'],
  ['payments.manage', 'Payments', 'Record manual payments'],
  ['invoices.view', 'Invoices', 'View and download invoices'],
  ['invoices.manage', 'Invoices', 'Manage invoices'],
  ['coupons.view', 'Coupons', 'View coupons and redemptions'],
  ['coupons.manage', 'Coupons', 'Create, edit, activate/deactivate and delete coupons'],
  ['renewals.view', 'Renewals', 'View renewal tracking and requests'],
  ['renewals.manage', 'Renewals', 'Approve or reject renewal requests and record renewals'],
  ['reports.view', 'Reports', 'View reports and analytics'],
  ['users.view', 'Users & Roles', 'View staff users, roles and permissions'],
  ['users.manage', 'Users & Roles', 'Manage staff users, roles and permissions'],
  ['settings.view', 'Settings', 'View business settings'],
  ['settings.manage', 'Settings', 'Update business settings'],
  ['audit.view', 'Audit Log', 'View administrative audit logs'],
];

const STAFF_PERMISSIONS = [
  'dashboard.view',
  'plans.view',
  'customers.view',
  'customers.manage',
  'subscriptions.view',
  'subscriptions.manage',
  'payments.view',
  'payments.manage',
  'invoices.view',
  'invoices.manage',
  'coupons.view',
  'renewals.view',
  'renewals.manage',
  'reports.view',
];

const DEFAULT_SETTINGS = {
  company_name: 'MemberHub',
  company_email: 'billing@memberhub.local',
  company_phone: '+91 98765 43210',
  company_address: '2nd Floor, Tech Park, Hyderabad, Telangana 500081, India',
  currency_code: 'INR',
  invoice_due_days: '7',
  renewal_reminder_days: '7',
  activation_mode: 'on_full_payment',
  invoice_prefix: 'INV',
  receipt_prefix: 'RCPT',
  payment_prefix: 'PAY',
  subscription_prefix: 'SUB',
};

async function seed() {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // ---- Permissions ----
    for (const [name, module, description] of PERMISSIONS) {
      await conn.execute(
        `INSERT INTO permissions (name, module, description) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE module = VALUES(module), description = VALUES(description)`,
        [name, module, description]
      );
    }
    const [permRows] = await conn.query('SELECT id, name FROM permissions');
    const permIdByName = new Map(permRows.map((p) => [p.name, p.id]));

    // ---- Roles ----
    const roles = [
      ['admin', 'Full access to every module and setting', 1],
      ['staff', 'Day-to-day operations across memberships, payments, invoices and renewals', 1],
      ['customer', 'Customer portal access only', 1],
    ];
    for (const [name, description, isSystem] of roles) {
      await conn.execute(
        `INSERT INTO roles (name, description, is_system) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE description = VALUES(description)`,
        [name, description, isSystem]
      );
    }
    const [roleRows] = await conn.query('SELECT id, name FROM roles');
    const roleIdByName = new Map(roleRows.map((r) => [r.name, r.id]));

    // Admin always has every permission.
    for (const p of permRows) {
      await conn.execute('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
        roleIdByName.get('admin'),
        p.id,
      ]);
    }

    // Staff gets its default permission bundle only on first seed, so admin
    // customisations survive re-seeding.
    const staffRoleId = roleIdByName.get('staff');
    const [[staffCount]] = await conn.execute('SELECT COUNT(*) AS total FROM role_permissions WHERE role_id = ?', [
      staffRoleId,
    ]);
    if (Number(staffCount.total) === 0) {
      for (const name of STAFF_PERMISSIONS) {
        await conn.execute('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
          staffRoleId,
          permIdByName.get(name),
        ]);
      }
    }

    // ---- Default settings ----
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      await conn.execute('INSERT IGNORE INTO settings (`key`, `value`) VALUES (?, ?)', [key, value]);
    }

    // ---- Bootstrap admin (only if missing) ----
    const [adminRows] = await conn.execute('SELECT id FROM users WHERE email = ?', [env.seed.adminEmail]);
    if (adminRows.length === 0) {
      const hash = await bcrypt.hash(env.seed.adminPassword, env.bcryptRounds);
      await conn.execute(
        'INSERT INTO users (role_id, name, email, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, ?)',
        [roleIdByName.get('admin'), env.seed.adminName, env.seed.adminEmail, null, hash, 'active']
      );
    }

    await conn.commit();
    return {
      permissions: permRows.length,
      roles: roleRows.length,
      adminEmail: env.seed.adminEmail,
      database: env.db.name,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

if (require.main === module) {
  seed()
    .then((info) => {
      console.log(`[seed] database "${info.database}" ready`);
      console.log(`[seed] roles: ${info.roles}, permissions: ${info.permissions}`);
      console.log(`[seed] bootstrap admin: ${info.adminEmail} (password from SEED_ADMIN_PASSWORD)`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[seed] failed:', err.message);
      process.exit(1);
    });
}

module.exports = { seed, PERMISSIONS, STAFF_PERMISSIONS, DEFAULT_SETTINGS };
