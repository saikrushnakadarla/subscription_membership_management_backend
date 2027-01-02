# MemberHub — Subscription & Membership Management (Backend API)

Production-ready REST API for managing membership plans, customers, subscriptions, manual payments, invoices, coupons, renewals, reports, staff users and role-based permissions.

Built with **Node.js + Express 5 + MySQL/MariaDB**, raw SQL through `mysql2/promise` (no ORM), **JWT authentication + RBAC**, **Zod** request validation, **Swagger/OpenAPI 3** documentation and generated **PDF invoices & receipts**.

> **No payment gateway is integrated.** Payments (Cash / UPI / Bank Transfer / Card) are *accounting records only* and can only be recorded by staff through the Admin Panel API.

---

## 1. Tech stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 20+ (developed on Node 24) |
| Framework | Express 5 |
| Database | MySQL 8 / MariaDB 10.4+ (InnoDB, utf8mb4) |
| DB access | `mysql2/promise` pool + explicit SQL transactions |
| Auth | `jsonwebtoken` (Bearer, 12h) + `bcryptjs` password hashing |
| Validation | `zod` |
| Security | `helmet`, `cors`, `express-rate-limit` |
| Docs | `swagger-jsdoc` + `swagger-ui-express` at `/api/docs` |
| PDF | `pdfkit` (invoices and receipts rendered to memory) |
| Scheduler | `node-cron` hourly expiry sweep |
| Tests | Jest + Supertest against the application database (`DB_NAME`) |

## 2. Quick start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env      # then edit DB_* and JWT_SECRET

# 3. Create the database, schema and seed data
npm run db:setup

# 4. Start the API
npm run dev               # http://localhost:5000 (nodemon)
# or
npm start
```

- API base URL: `http://localhost:5000/api`
- Swagger UI: `http://localhost:5000/api/docs`
- OpenAPI JSON: `http://localhost:5000/api/docs.json`
- Health check: `GET http://localhost:5000/api/health`

### Bootstrap admin

`npm run db:setup` seeds roles, permissions, default settings and one administrator from `.env`:

| Variable | Default |
| --- | --- |
| `SEED_ADMIN_NAME` | `System Administrator` |
| `SEED_ADMIN_EMAIL` | `admin@memberhub.local` |
| `SEED_ADMIN_PASSWORD` | `Admin@12345` |

Change these before seeding any real deployment. No demo business data (plans, customers, subscriptions) is seeded.

## 3. Environment variables

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `5000` | API port |
| `NODE_ENV` | `development` | `production` hides internal error details |
| `CLIENT_URL` | `http://localhost:3000` | Comma-separated list of allowed CORS origins |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` | MySQL/MariaDB server |
| `DB_USER` / `DB_PASSWORD` | `root` / *(empty)* | Database credentials |
| `DB_NAME` | `subscription-membership-management` | Application database — a single database is used for production, development and tests (there is no separate test database) |
| `JWT_SECRET` | dev placeholder | **Must be set** in production (server refuses to start otherwise) |
| `JWT_EXPIRES_IN` | `12h` | Token lifetime |
| `BCRYPT_ROUNDS` | `10` | Password hashing cost |
| `DISABLE_SCHEDULER` | `false` | Set `true` to disable the hourly expiry sweep (it is always disabled in tests) |
| `SEED_ADMIN_*` | see above | Bootstrap administrator |

## 4. Scripts

| Script | Description |
| --- | --- |
| `npm start` | Start API server |
| `npm run dev` | Start with nodemon |
| `npm run db:migrate` | Create DB if missing and apply every SQL file in `database/migrations/` in order — **drops existing tables** |
| `npm run db:seed` | Idempotent seed of roles, permissions, settings and bootstrap admin |
| `npm run db:setup` | `db:migrate` + `db:seed` |
| `npm test` | Run the Jest suite against `DB_NAME` — **rebuilds the schema and wipes all data in that database** (see §10) |

With PM2: `pm2 start ecosystem.config.cjs --env production` runs `server.js` and writes logs to `logs/out.log` and `logs/error.log` (`pm2 logs memberhub-api`, `pm2 restart memberhub-api`).

### Database backup & restore

A full SQL dump of the database (schema + data, including the accounts and settings created during development) is kept in version control at `database/dumps/subscription-membership-management.sql`.

```powershell
# Create / refresh the dump (from the backend folder)
& "C:\xampp\mysql\bin\mysqldump.exe" -h 127.0.0.1 -P 3306 -u root --default-character-set=utf8mb4 --single-transaction --add-drop-table --routines --triggers --databases "subscription-membership-management" --result-file="database\dumps\subscription-membership-management.sql"

# Restore it (this REPLACES the current database contents)
& "C:\xampp\mysql\bin\mysql.exe" -h 127.0.0.1 -P 3306 -u root --default-character-set=utf8mb4 -e "source database/dumps/subscription-membership-management.sql"
```

For a clean install without any data, use `npm run db:setup` instead. The dump contains password hashes for the accounts that existed when it was taken — rotate passwords before using it in production.

## 5. Project structure (route-centric architecture)

The backend uses a **route-centric architecture**: each file in `routes/` is a self-contained feature module that owns its data-access SQL, business logic, request handlers, Express routes and OpenAPI JSDoc annotations. Cross-cutting infrastructure lives in `config/core.js` (`AppError`, HTTP envelopes, validation, JWT authentication/RBAC, SQL builders, date/money/label helpers) and `config/pdf.js`. There are deliberately no separate `controllers/`, `models/`, `services/`, `middleware/` or `utils/` folders, and no `src/` folder.

Route modules import helper functions from each other along an acyclic dependency graph (for example `paymentRoutes` reuses subscription lifecycle helpers from `subscriptionRoutes` and invoice helpers from `invoiceRoutes`, while `portalRoutes` composes the customer-facing handlers). Every route file exports `{ router, ...helpers }`.

```
app.js                    Express app (security, CORS, rate limits, Swagger, routes, inline error handlers)
server.js                 listener, expiry scheduler, graceful shutdown
config/
  env.js                  environment configuration
  db.js                   MySQL pool, exec helpers and withTransaction
  core.js                 shared helpers: AppError, HTTP envelope, Zod validation, JWT auth/RBAC, SQL builders, dates, money, labels, months
  pdf.js                  PDFKit invoice & receipt generators
  swagger.js              OpenAPI definition (scans routes/*.js)
routes/                   Self-contained feature modules (SQL + business logic + handlers + routes + OpenAPI docs)
  index.js                mounts every router and GET /health
  authRoutes.js           registration, login, profile, password
  userRoutes.js           staff accounts
  roleRoutes.js           roles & permission catalogue
  customerRoutes.js       customers with subscription/payment summary
  planRoutes.js           membership plans & features
  couponRoutes.js         coupons, discount calculation & redemptions
  subscriptionRoutes.js   subscription lifecycle, per-event invoices, history, expiry sweep
  requestRoutes.js        renewal / upgrade / downgrade / cancellation requests
  renewalRoutes.js        renewal tracking, summary, manual expiry sweep
  paymentRoutes.js        manually recorded payments & receipts
  invoiceRoutes.js        invoices & PDF
  portalRoutes.js         customer portal (dashboard, plans, subscriptions, requests, invoices, payments, notifications)
  dashboardRoutes.js      admin dashboard statistics & charts
  reportRoutes.js         reports & analytics
  settingsRoutes.js       business rules / settings (also serves /settings/audit-logs)
  notificationRoutes.js   in-app notifications
  auditRoutes.js          audit trail
validations/              Zod schemas per module
database/
  migrations/             numbered .sql files, e.g. 001_initial_schema.sql (17 tables, see §6)
  seeders/                seed.js - idempotent baseline seed (roles, permissions, settings, admin)
  dumps/                  subscription-membership-management.sql - full SQL backup (schema + data)
scripts/
  migrate.js              creates the DB if missing and applies database/migrations/*.sql (exports runSchema)
  seed.js                 CLI wrapper that runs database/seeders/seed.js (exports seed)
tests/                    Jest + Supertest suite (7 files, 109 tests)
logs/                     PM2 / runtime log output (out.log, error.log)
ecosystem.config.cjs      PM2 process file
.env / .env.example       environment configuration
package.json              scripts & dependencies
```

## 6. Database schema

| Table | Purpose |
| --- | --- |
| `roles` | `admin`, `staff`, `customer` (system) and custom roles |
| `permissions` | 21 granular permissions (`module.action`) |
| `role_permissions` | Role ↔ permission mapping |
| `users` | Admins, staff and customers in one identity table |
| `membership_plans` | Name, slug, price, duration value/unit, status |
| `plan_features` | Benefits per plan (ordered) |
| `coupons` | Percent/fixed discounts with validity window, caps and usage limit |
| `subscriptions` | Membership lifecycle: status, payment status, dates, totals |
| `coupon_redemptions` | Coupon usage audit, linked to user + subscription |
| `subscription_history` | Timeline of every status/plan/payment event |
| `subscription_requests` | Customer-initiated renewal / upgrade / downgrade / cancellation requests |
| `invoices` | `new_membership`, `renewal`, `upgrade` invoices with discount & paid amounts |
| `payments` | Manual payment records with unique receipt/code, method+reference and idempotency key |
| `notifications` | In-app notifications for customers and staff |
| `audit_logs` | Administrative audit trail (actor, action, entity, new values, IP) |
| `settings` | Key/value business rules & company profile |
| `document_sequences` | Concurrency-safe document numbers (`SUB-2026-00001`, `INV-…`, `PAY-…`, `RCPT-…`) |

## 7. Roles & permissions

Permissions: `dashboard.view`, `plans.view`, `plans.manage`, `customers.view`, `customers.manage`, `subscriptions.view`, `subscriptions.manage`, `payments.view`, `payments.manage`, `invoices.view`, `invoices.manage`, `coupons.view`, `coupons.manage`, `renewals.view`, `renewals.manage`, `reports.view`, `users.view`, `users.manage`, `settings.view`, `settings.manage`, `audit.view`.

- **admin** — always holds all 21 permissions; cannot be modified or deleted.
- **staff** — seeded with a day-to-day operations bundle (no plans/coupons management, no users/roles, no settings, no audit). Permissions are editable by an admin.
- **customer** — portal access only (no admin permissions); cannot be modified; automatically enforced by `requireRole('customer')` on `/api/portal/*`.
- **Custom roles** — created by an admin with any subset of permissions and assignable to staff accounts.

Authorization is re-evaluated on **every request** (user, role, status and permissions are reloaded from the database), so role edits and deactivations apply immediately without waiting for token expiry.

Guards: an admin cannot deactivate or change their own role; at least one active administrator always remains; staff accounts cannot hold the customer role; built-in roles cannot be deleted or renamed.

## 8. Business rules

### Subscription lifecycle

```
pending ──approve──▶ pending (approved) ──activate / full payment / approval rule──▶ active ──expiry──▶ expired
   │                       │                                                          │
   └──reject──▶ cancelled  └──cancel──▶ cancelled                                       └──renew──▶ active
```

- **Purchase request** (customer portal or admin on behalf of a customer) creates a `pending` subscription, a `new_membership` invoice (after coupon discount) and history. Coupon usage is incremented atomically; invalid coupons roll the whole transaction back.
- **Approval** records `approved_by/at`. Depending on `settings.activation_mode`:
  - `on_full_payment` *(default)* — stays `pending` until the subscription is fully paid (if already fully paid, approval activates immediately).
  - `on_approval` — activates immediately, leaving the invoice outstanding.
  - `manual` — stays `pending` until an admin calls **Activate** (approval required first).
- **Reject** (pending requests) cancels the subscription, voids open invoices and is refused once any payment exists (use Cancel instead).
- **Activation** sets `start_date = today`, `expiry_date = start + duration − 1 day` (inclusive periods; month/year lengths clamp to month end).
- **Expiry** — the hourly scheduler (plus a startup sweep and `POST /api/renewals/run-expiry`) marks active subscriptions whose `expiry_date` is in the past as `expired`, with history, notification and audit entries.
- **Renewal** (active or expired) extends from `expiry_date + 1 day` when still active, or from `today` when already expired (reactivating it), and raises a `renewal` invoice at the current plan price. Pending/cancelled memberships cannot be renewed.
- **Upgrade / downgrade** (active only) takes effect immediately: the plan changes, the term restarts from today, an `upgrade` invoice for the positive price difference is raised (downgrades are free), and other pending plan-change requests are marked rejected as superseded.
- **Cancellation** marks the subscription cancelled, voids all unpaid/partially-paid invoices, rejects other pending requests and blocks further payments/renewals. Money already collected stays recorded as paid.
- **Requests** — customers can request renewal, plan change (type `upgrade`/`downgrade` derived from plan prices) and cancellation. Only one pending request of each category is allowed per subscription. Admin approval runs the matching operation in one transaction; rejection records remarks. Rejection of a pending *subscription request* is only possible before any payment.

### Financial model

- A subscription can hold several invoices (`new_membership`, `renewal`, `upgrade`).
- `total_amount` = sum of non-cancelled invoices; `amount_paid` = sum of payments on all invoices; `balance_amount = max(0, total − paid)`; `payment_status` ∈ `unpaid | partially_paid | paid` (recomputed after every event by `syncFinancials`).
- A zero-value invoice (100% coupon) is created already `paid`.

### Manual payments & duplicate prevention

- Methods: `cash`, `upi`, `bank_transfer`, `card`. Non-cash methods require `reference_no`.
- `paid_at` cannot be in the future; amounts must be > 0 with at most 2 decimals.
- **Overpayment** beyond the invoice balance → `422 OVERPAYMENT`.
- **Idempotency** — send an `Idempotency-Key` header; a replay returns the original payment with `200` (`idempotent: true`) instead of charging twice.
- **Unique reference** — `(method, reference_no)` is unique; re-using a reference returns `409 DUPLICATE_REFERENCE`.
- The invoice row is locked `FOR UPDATE` inside the transaction, so concurrent requests cannot both overpay.
- Recording a payment that fully settles a pending, approved subscription while `activation_mode = on_full_payment` activates it automatically (`activated: true`).

### Document numbers

`SUB-YYYY-00001`, `INV-YYYY-00001`, `PAY-YYYY-00001`, `RCPT-YYYY-00001` — generated atomically through `document_sequences` (prefixes configurable in settings).

## 9. API overview

All responses use the envelope `{ success, data?, message?, meta?, errors? }`. Errors: `{ success: false, message, code?, errors?: [{ field, message }] }`. Admin routes require `Authorization: Bearer <token>` plus the listed permission. Full request/response details are in Swagger.

| Area | Key endpoints |
| --- | --- |
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `PUT /api/auth/profile`, `PUT /api/auth/password` |
| Portal (customer) | `GET /api/portal/dashboard`, `GET /api/portal/plans`, `GET /api/portal/plans/:id`, `POST /api/portal/coupons/validate`, `GET/POST /api/portal/subscriptions`, `GET /api/portal/subscriptions/:id`, `POST /api/portal/subscriptions/:id/{renewal-request,change-plan-request,cancellation-request}`, `GET /api/portal/requests`, `GET /api/portal/invoices[/:id[/pdf]]`, `GET /api/portal/payments[/:id[/receipt]]`, notifications |
| Dashboard | `GET /api/dashboard` |
| Plans | `GET/POST /api/plans`, `GET/PUT/DELETE /api/plans/:id`, `PATCH /api/plans/:id/status` |
| Customers | `GET/POST /api/customers`, `GET/PUT /api/customers/:id`, `PATCH /api/customers/:id/status` |
| Subscriptions | `GET/POST /api/subscriptions`, `GET /api/subscriptions/:id`, `POST /api/subscriptions/:id/{approve,reject,activate,renew,change-plan,cancel}` |
| Requests | `GET /api/subscription-requests`, `POST /api/subscription-requests/:id/{approve,reject}` |
| Renewals | `GET /api/renewals?scope=upcoming\|expired&days=`, `GET /api/renewals/summary`, `POST /api/renewals/run-expiry` |
| Payments | `GET/POST /api/payments`, `GET /api/payments/:id`, `GET /api/payments/:id/receipt` (PDF) |
| Invoices | `GET /api/invoices`, `GET /api/invoices/:id`, `GET /api/invoices/:id/pdf` (PDF) |
| Coupons | `GET/POST /api/coupons`, `GET/PUT/DELETE /api/coupons/:id`, `PATCH /api/coupons/:id/status` |
| Reports | `GET /api/reports?from=&to=` |
| Users & Roles | `GET/POST /api/users`, `PUT /api/users/:id`, `PATCH /api/users/:id/status`, `GET/POST /api/roles`, `PUT/DELETE /api/roles/:id` |
| Settings | `GET/PUT /api/settings` |
| Notifications | `GET /api/notifications`, `GET /api/notifications/unread-count`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all` |
| Audit | `GET /api/audit-logs?search=&action=&from=&to=` |
| System | `GET /api/health`, Swagger at `/api/docs` |

Renewal tracking responses include `meta.window_days` and `meta.scope`. Audit log entries expose `actor_name`, `actor_role`, `action`, `entity_type`, `entity_id`, `description`, `new_values`, `ip_address`, `created_at`.

## 10. Testing

```bash
npm test
```

> **Warning:** tests run against the same single database as the application (`DB_NAME`, by default `subscription-membership-management`). There is no separate test database. Running `npm test` **rebuilds the schema and wipes every plan, customer, membership, payment, invoice and audit entry** in that database. Only run the suite when it is safe to lose the data (e.g. before go-live), or point `DB_NAME` at a disposable copy for the test run. After a test run, `npm run db:setup` restores a clean seeded database.

- `tests/globalSetup.js` rebuilds `DB_NAME` from the SQL files in `database/migrations/` and runs the seed.
- `tests/setup.js` closes the pool after each suite; tests run `--runInBand` to keep the shared database deterministic.
- `tests/helpers.js` truncates transactional tables and re-seeds baseline data before each test.

| Suite | Coverage |
| --- | --- |
| `unit.test.js` | Date/expiry math, money rounding & INR formatting, coupon discount rules |
| `auth.test.js` | Registration, login, profile/password, RBAC matrix, permission changes taking effect immediately, audit of auth events |
| `plans-coupons.test.js` | Plan CRUD/validation/status/delete guards, coupon CRUD, coupon preview & usage limits |
| `customers-users-roles.test.js` | Customer management, staff management, admin lock-out guards, custom roles, settings, audit logs, notifications |
| `subscription-lifecycle.test.js` | Purchase → approve → partial/full payment → activation, activation modes, payment safeguards (overpayment, idempotency, duplicate references), renewals, upgrade/downgrade, cancellation, admin-created subscriptions |
| `requests-renewals.test.js` | Customer renewal/upgrade/downgrade/cancellation requests and review, superseding, ownership isolation, renewal tracking windows, expiry sweep |
| `reports-portal.test.js` | Portal dashboard, admin dashboard, reports, invoice/payment listings, PDF invoices & receipts, ownership checks |

## 11. Scheduler & operations

- On start the server runs an expiry sweep and schedules `expireOverdueSubscriptions()` every hour (`0 * * * *`). Set `DISABLE_SCHEDULER=true` to run expiry only manually via `POST /api/renewals/run-expiry`.
- Rate limits (production/development only): 1000 requests / 15 min per IP on `/api`, and failed-login throttling (30 failures / 15 min) on `/api/auth/login`. Tests disable rate limiting.
- Graceful shutdown on `SIGINT`/`SIGTERM` stops the scheduler and closes the pool.
