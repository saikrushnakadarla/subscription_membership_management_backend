const auditModel = require('../models/auditModel');
const { getPagination, buildMeta } = require('../utils/http');

/**
 * Append an audit log entry using the supplied executor (connection inside a
 * transaction, or the pool).
 */
async function record(executor, actor, { action, entityType = null, entityId = null, description = null, newValues = null }) {
  const safeActor = actor || {};
  await auditModel.log(executor, {
    userId: safeActor.id || null,
    actorName: safeActor.name || 'System',
    actorRole: safeActor.role || 'system',
    action,
    entityType,
    entityId,
    description,
    newValues,
    ipAddress: safeActor.ip || null,
  });
}

async function listLogs(query, executor) {
  const { page, limit, offset } = getPagination(query, 15);
  const { rows, total } = await auditModel.list(executor, {
    search: query.search,
    action: query.action,
    from: query.from,
    to: query.to,
    offset,
    limit,
  });
  let parsed = rows;
  try {
    parsed = rows.map((row) => ({
      ...row,
      new_values: typeof row.new_values === 'string' ? JSON.parse(row.new_values) : row.new_values,
    }));
  } catch (_) {
    parsed = rows;
  }
  return { rows: parsed, meta: buildMeta(total, page, limit) };
}

module.exports = { record, listLogs };
