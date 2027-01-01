const router = require('express').Router();
const { pool, exec, execOne } = require('../config/db');
const {
  asyncHandler,
  sendSuccess,
  getPagination,
  buildMeta,
  validate,
  authenticate,
  requirePermission,
  likeTerm,
} = require('../config/core');
const { auditLogsQuery } = require('../validations/miscValidation');

/* ------------------------------------------------------------------ */
/* Audit log data access                                               */
/* ------------------------------------------------------------------ */

/**
 * Append an audit log entry using the supplied executor (connection inside a
 * transaction, or the pool).
 */
async function record(executor, actor, { action, entityType = null, entityId = null, description = null, newValues = null }) {
  const safeActor = actor || {};
  await executor.execute(
    `INSERT INTO audit_logs (user_id, actor_name, actor_role, action, entity_type, entity_id, description, new_values, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      safeActor.id || null,
      safeActor.name || 'System',
      safeActor.role || 'system',
      action,
      entityType || null,
      entityId || null,
      description || null,
      newValues ? JSON.stringify(newValues) : null,
      safeActor.ip || null,
    ]
  );
}

async function listAuditLogs(query, executor = pool) {
  const { page, limit, offset } = getPagination(query, 15);
  const where = ['1 = 1'];
  const params = [];
  if (query.search) {
    where.push('(a.description LIKE ? OR a.actor_name LIKE ? OR a.entity_type LIKE ?)');
    const term = likeTerm(query.search);
    params.push(term, term, term);
  }
  if (query.action) {
    where.push('a.action LIKE ?');
    params.push(`${query.action}%`);
  }
  if (query.from) {
    where.push('a.created_at >= ?');
    params.push(`${query.from} 00:00:00`);
  }
  if (query.to) {
    where.push('a.created_at <= ?');
    params.push(`${query.to} 23:59:59`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRow = await execOne(executor, `SELECT COUNT(*) AS total FROM audit_logs a ${whereSql}`, params);
  const rows = await exec(
    executor,
    `SELECT a.id, a.user_id, a.actor_name, a.actor_role, a.action, a.entity_type, a.entity_id,
            a.description, a.new_values, a.ip_address, a.created_at
     FROM audit_logs a ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  let parsed = rows;
  try {
    parsed = rows.map((row) => ({
      ...row,
      new_values: typeof row.new_values === 'string' ? JSON.parse(row.new_values) : row.new_values,
    }));
  } catch (_) {
    parsed = rows;
  }
  return { rows: parsed, meta: buildMeta(Number(totalRow.total), page, limit) };
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const auditLogs = asyncHandler(async (req, res) => {
  const { rows, meta } = await listAuditLogs(req.query, pool);
  return sendSuccess(res, rows, undefined, 200, meta);
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

router.use(authenticate);

/**
 * @openapi
 * /audit-logs:
 *   get:
 *     tags: [Audit]
 *     summary: List administrative audit log entries, newest first (audit.view)
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *       - $ref: '#/components/parameters/Search'
 *       - { name: action, in: query, schema: { type: string }, description: Exact action key, e.g. payment.recorded }
 *       - { name: from, in: query, schema: { type: string, format: date } }
 *       - { name: to, in: query, schema: { type: string, format: date } }
 *     responses:
 *       200:
 *         description: Paginated audit log entries
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: integer }
 *                       user_id: { type: integer, nullable: true }
 *                       actor_name: { type: string, nullable: true }
 *                       actor_role: { type: string, nullable: true }
 *                       action: { type: string, example: payment.recorded }
 *                       entity_type: { type: string, nullable: true }
 *                       entity_id: { type: integer, nullable: true }
 *                       description: { type: string, nullable: true }
 *                       new_values: { type: object, nullable: true }
 *                       ip_address: { type: string, nullable: true }
 *                       created_at: { type: string }
 *                 meta: { type: object }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/', requirePermission('audit.view'), validate({ query: auditLogsQuery }), auditLogs);

module.exports = { router, record, listAuditLogs };
