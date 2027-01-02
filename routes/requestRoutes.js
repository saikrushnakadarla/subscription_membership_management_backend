const router = require('express').Router();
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
  toNumber,
  nowMysql,
  requestTypeLabel,
} = require('../config/core');
const { record: recordAudit } = require('./auditRoutes');
const { notify, notifyStaff } = require('./notificationRoutes');
const { findPlanById, findActivePlan } = require('./planRoutes');
const {
  lockSubscriptionById,
  addHistory,
  renewInternal,
  changePlanInternal,
  cancelInternal,
} = require('./subscriptionRoutes');
const v = require('../validations/subscriptionValidation');
const { idParam } = require('../validations/common');

/* ------------------------------------------------------------------ */
/* Subscription request data access                                    */
/* ------------------------------------------------------------------ */

const BASE_SELECT = `
  SELECT r.id, r.subscription_id, r.customer_id, r.request_type, r.requested_plan_id, r.status, r.reason,
         r.admin_remarks, r.reviewed_by, r.reviewed_at, r.created_at, r.updated_at,
         u.name AS customer_name, u.email AS customer_email,
         s.subscription_code, s.status AS subscription_status, s.plan_id AS current_plan_id,
         s.expiry_date AS current_expiry_date, s.payment_status,
         cp.name AS current_plan_name, cp.price AS current_plan_price,
         rp.name AS requested_plan_name, rp.price AS requested_plan_price,
         rp.duration_value AS requested_plan_duration_value, rp.duration_unit AS requested_plan_duration_unit,
         rv.name AS reviewed_by_name
  FROM subscription_requests r
  JOIN users u ON u.id = r.customer_id
  JOIN subscriptions s ON s.id = r.subscription_id
  JOIN membership_plans cp ON cp.id = s.plan_id
  LEFT JOIN membership_plans rp ON rp.id = r.requested_plan_id
  LEFT JOIN users rv ON rv.id = r.reviewed_by`;

async function listRequestRows(executor, filters) {
  const { search, status, request_type, customer_id, subscription_id, offset, limit } = filters;
  const where = ['1 = 1'];
  const params = [];
  if (search) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR s.subscription_code LIKE ? OR cp.name LIKE ?)');
    const term = likeTerm(search);
    params.push(term, term, term, term);
  }
  if (status) {
    where.push('r.status = ?');
    params.push(status);
  }
  if (request_type) {
    where.push('r.request_type = ?');
    params.push(request_type);
  }
  if (customer_id) {
    where.push('r.customer_id = ?');
    params.push(customer_id);
  }
  if (subscription_id) {
    where.push('r.subscription_id = ?');
    params.push(subscription_id);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(
    executor,
    `SELECT COUNT(*) AS total FROM subscription_requests r
     JOIN users u ON u.id = r.customer_id
     JOIN subscriptions s ON s.id = r.subscription_id
     JOIN membership_plans cp ON cp.id = s.plan_id ${whereSql}`,
    params
  );
  const rows = await exec(
    executor,
    `${BASE_SELECT} ${whereSql}
     ORDER BY FIELD(r.status, 'pending', 'approved', 'rejected'), r.created_at DESC, r.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { rows, total: Number(totalRow.total) };
}

async function findRequestById(executor, id) {
  return execOne(executor, `${BASE_SELECT} WHERE r.id = ? LIMIT 1`, [id]);
}

async function lockRequestById(executor, id) {
  return execOne(executor, 'SELECT * FROM subscription_requests WHERE id = ? FOR UPDATE', [id]);
}

async function findPendingRequest(executor, subscriptionId, types) {
  const placeholders = types.map(() => '?').join(',');
  return execOne(
    executor,
    `SELECT id, request_type FROM subscription_requests
     WHERE subscription_id = ? AND status = 'pending' AND request_type IN (${placeholders}) LIMIT 1`,
    [subscriptionId, ...types]
  );
}

async function createRequestRow(executor, data) {
  const [result] = await executor.execute(
    `INSERT INTO subscription_requests (subscription_id, customer_id, request_type, requested_plan_id, status, reason)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
    [data.subscription_id, data.customer_id, data.request_type, data.requested_plan_id || null, data.reason || null]
  );
  return result.insertId;
}

async function updateRequestRow(executor, id, fields) {
  const { clause, values } = buildUpdate(fields);
  if (!clause) return;
  await executor.execute(`UPDATE subscription_requests SET ${clause} WHERE id = ?`, [...values, id]);
}

/* ------------------------------------------------------------------ */
/* Business logic                                                      */
/* ------------------------------------------------------------------ */

async function listRequests(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 10);
  const { rows, total } = await listRequestRows(executor, {
    search: query.search,
    status: query.status,
    request_type: query.request_type,
    customer_id: query.customer_id,
    subscription_id: query.subscription_id,
    offset,
    limit,
  });
  return { rows, meta: buildMeta(total, page, limit) };
}

/** Create a customer-initiated request: renewal | change (upgrade/downgrade) | cancellation. */
async function createRequest(customerId, subscriptionId, data, actor) {
  return withTransaction(async (conn) => {
    const sub = await lockSubscriptionById(conn, Number(subscriptionId));
    if (!sub || sub.user_id !== Number(customerId)) throw new AppError(404, 'Subscription not found.');
    const plan = await findPlanById(conn, sub.plan_id);

    let requestType;
    let requestedPlanId = null;
    let historyAction;
    let staffPermission;
    let staffLink;
    let staffTitle;

    if (data.type === 'renewal') {
      if (sub.status !== 'active' && sub.status !== 'expired') {
        throw new AppError(
          409,
          sub.status === 'pending'
            ? 'Your membership must be activated before it can be renewed.'
            : 'Cancelled memberships cannot be renewed.'
        );
      }
      const dup = await findPendingRequest(conn, sub.id, ['renewal']);
      if (dup) throw new AppError(409, 'A renewal request is already pending for this membership.');
      requestType = 'renewal';
      historyAction = 'renewal_requested';
      staffPermission = 'renewals.manage';
      staffLink = '/admin/renewals?tab=requests';
      staffTitle = 'Renewal request';
    } else if (data.type === 'change') {
      if (sub.status !== 'active') throw new AppError(409, 'Only active memberships can change plans.');
      const newPlan = await findActivePlan(conn, data.requested_plan_id);
      if (!newPlan) throw new AppError(422, 'The selected plan is not available.');
      if (newPlan.id === sub.plan_id) throw new AppError(422, `You are already subscribed to the ${newPlan.name} plan.`);
      const dup = await findPendingRequest(conn, sub.id, ['upgrade', 'downgrade']);
      if (dup) throw new AppError(409, 'A plan change request is already pending for this membership.');
      requestType = toNumber(newPlan.price) > toNumber(plan.price) ? 'upgrade' : 'downgrade';
      requestedPlanId = newPlan.id;
      historyAction = 'plan_change_requested';
      staffPermission = 'subscriptions.manage';
      staffLink = `/admin/subscriptions/${sub.id}?tab=requests`;
      staffTitle = `${requestType === 'upgrade' ? 'Upgrade' : 'Downgrade'} request`;
    } else if (data.type === 'cancellation') {
      if (sub.status !== 'pending' && sub.status !== 'active') {
        throw new AppError(409, 'Only pending or active memberships can be cancelled.');
      }
      const dup = await findPendingRequest(conn, sub.id, ['cancellation']);
      if (dup) throw new AppError(409, 'A cancellation request is already pending for this membership.');
      requestType = 'cancellation';
      historyAction = 'cancellation_requested';
      staffPermission = 'subscriptions.manage';
      staffLink = `/admin/subscriptions/${sub.id}?tab=requests`;
      staffTitle = 'Cancellation request';
    } else {
      throw new AppError(422, 'Invalid request type.');
    }

    const requestId = await createRequestRow(conn, {
      subscription_id: sub.id,
      customer_id: customerId,
      request_type: requestType,
      requested_plan_id: requestedPlanId,
      reason: data.reason || null,
    });
    await addHistory(conn, {
      subscription_id: sub.id,
      action: historyAction,
      from_status: sub.status,
      to_status: sub.status,
      from_plan_id: sub.plan_id,
      to_plan_id: requestedPlanId || sub.plan_id,
      notes: `${staffTitle} submitted by customer${data.reason ? `: ${data.reason}` : ''}`,
      performed_by: actor.id || null,
    });
    await notifyStaff(conn, staffPermission, {
      title: staffTitle,
      message: `${actor.name} submitted a ${requestType} request for ${sub.subscription_code}.`,
      type: 'warning',
      link: staffLink,
    });
    await recordAudit(conn, actor, {
      action: 'request.created',
      entityType: 'subscription_request',
      entityId: requestId,
      description: `${requestTypeLabel(requestType)} request created for ${sub.subscription_code}`,
      newValues: { request_type: requestType, subscription_id: sub.id, requested_plan_id: requestedPlanId },
    });
    return findRequestById(conn, requestId);
  });
}

async function reviewRequest(requestId, { action, admin_remarks = null }, actor) {
  return withTransaction(async (conn) => {
    const request = await lockRequestById(conn, Number(requestId));
    if (!request) throw new AppError(404, 'Request not found.');
    if (request.status !== 'pending') throw new AppError(409, 'This request has already been reviewed.');
    const sub = await lockSubscriptionById(conn, request.subscription_id);
    if (!sub) throw new AppError(404, 'Subscription not found.');
    const label = requestTypeLabel(request.request_type);

    if (action === 'reject') {
      await updateRequestRow(conn, request.id, {
        status: 'rejected',
        reviewed_by: actor.id || null,
        reviewed_at: nowMysql(),
        admin_remarks: admin_remarks || null,
      });
      await addHistory(conn, {
        subscription_id: sub.id,
        action: 'request_rejected',
        from_status: sub.status,
        to_status: sub.status,
        notes: `${label} request declined${admin_remarks ? ` — ${admin_remarks}` : ''}`,
        performed_by: actor.id || null,
      });
      await notify(conn, request.customer_id, {
        title: `${label} request declined`,
        message: `Your ${request.request_type} request for ${sub.subscription_code} was declined.${admin_remarks ? ` Remarks: ${admin_remarks}` : ''}`,
        type: 'warning',
        link: '/portal/subscription',
      });
      await recordAudit(conn, actor, {
        action: 'request.rejected',
        entityType: 'subscription_request',
        entityId: request.id,
        description: `${label} request rejected for ${sub.subscription_code}`,
        newValues: { admin_remarks },
      });
      return findRequestById(conn, request.id);
    }

    const reviewed = {
      status: 'approved',
      reviewed_by: actor.id || null,
      reviewed_at: nowMysql(),
      admin_remarks: admin_remarks || null,
    };
    let outcome;

    if (request.request_type === 'renewal') {
      outcome = await renewInternal(conn, sub, actor, { note: admin_remarks || null });
      await updateRequestRow(conn, request.id, reviewed);
    } else if (request.request_type === 'upgrade' || request.request_type === 'downgrade') {
      if (!request.requested_plan_id) throw new AppError(422, 'The requested plan no longer exists.');
      const newPlan = await findPlanById(conn, request.requested_plan_id);
      if (!newPlan) throw new AppError(422, 'The requested plan no longer exists.');
      if (newPlan.status !== 'active') throw new AppError(409, 'The requested plan is no longer active.');
      outcome = await changePlanInternal(conn, sub, newPlan, actor, {
        requestType: request.request_type,
        note: admin_remarks || null,
        excludeRequestId: request.id,
      });
      await updateRequestRow(conn, request.id, reviewed);
    } else {
      // Cancellation: mark this request approved first so cancelInternal does
      // not reject it along with the other pending requests.
      await updateRequestRow(conn, request.id, reviewed);
      const reason = admin_remarks
        ? `${request.reason || 'Cancelled on customer request'} — ${admin_remarks}`
        : request.reason || 'Cancelled on customer request';
      outcome = await cancelInternal(conn, sub, { reason, excludeRequestId: request.id }, actor);
    }

    await recordAudit(conn, actor, {
      action: 'request.approved',
      entityType: 'subscription_request',
      entityId: request.id,
      description: `${label} request approved for ${sub.subscription_code}`,
      newValues: { admin_remarks, outcome },
    });
    return findRequestById(conn, request.id);
  });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const listRequestsHandler = asyncHandler(async (req, res) => {
  const { rows, meta } = await listRequests(req.query);
  return sendSuccess(res, rows, undefined, 200, meta);
});

const approveRequestHandler = asyncHandler(async (req, res) => {
  const data = await reviewRequest(req.params.id, { action: 'approve', admin_remarks: req.body.admin_remarks }, getActor(req));
  return sendSuccess(res, data, 'Request approved successfully.');
});

const rejectRequestHandler = asyncHandler(async (req, res) => {
  const data = await reviewRequest(req.params.id, { action: 'reject', admin_remarks: req.body.admin_remarks }, getActor(req));
  return sendSuccess(res, data, 'Request declined.');
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /subscription-requests:
 *   get:
 *     tags: [Requests]
 *     summary: List renewal, upgrade, downgrade and cancellation requests (subscriptions.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: status, in: query, schema: { type: string, enum: [pending, approved, rejected] } }
 *       - { name: request_type, in: query, schema: { type: string, enum: [renewal, upgrade, downgrade, cancellation] } }
 *       - { name: subscription_id, in: query, schema: { type: integer } }
 *     responses:
 *       200: { description: Paginated requests, content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/Request' } }, meta: { type: object } } } } } }
 */
router.get('/', requirePermission('subscriptions.view'), validate({ query: v.listRequestsQuery }), listRequestsHandler);

/**
 * @openapi
 * /subscription-requests/{id}/approve:
 *   post:
 *     tags: [Requests]
 *     summary: Approve a pending request and apply it to the subscription (subscriptions.manage)
 *     description: Renewal extends validity and raises a renewal invoice; plan change applies immediately (upgrade invoices the price difference); cancellation cancels the membership and voids unpaid invoices.
 *     parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *     requestBody: { content: { application/json: { schema: { type: object, properties: { admin_remarks: { type: string } } } } } }
 *     responses:
 *       200: { description: Reviewed request }
 *       409: { $ref: '#/components/responses/Conflict' }
 *   /subscription-requests/{id}/reject:
 *     post:
 *       tags: [Requests]
 *       summary: Decline a pending request (subscriptions.manage)
 *       parameters: [{ $ref: '#/components/parameters/IdParam' }]
 *       requestBody: { content: { application/json: { schema: { type: object, properties: { admin_remarks: { type: string } } } } } }
 *       responses:
 *         200: { description: Reviewed request }
 */
router.post('/:id/approve', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.reviewRequestSchema }), approveRequestHandler);
router.post('/:id/reject', requirePermission('subscriptions.manage'), validate({ params: idParam, body: v.reviewRequestSchema }), rejectRequestHandler);

module.exports = {
  router,
  listRequestRows,
  findRequestById,
  lockRequestById,
  findPendingRequest,
  createRequestRow,
  updateRequestRow,
  listRequests,
  createRequest,
  reviewRequest,
  listRequestsHandler,
  approveRequestHandler,
  rejectRequestHandler,
};
