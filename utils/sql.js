/** Build a parameterised SET clause from a whitelisted object of columns. */
function buildUpdate(fields) {
  const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
  return {
    clause: keys.map((k) => `\`${k}\` = ?`).join(', '),
    values: keys.map((k) => fields[k]),
  };
}

/** Escape LIKE wildcards in user supplied search terms. */
function likeTerm(term) {
  return `%${String(term || '').replace(/[\\%_]/g, '\\$&').trim()}%`;
}

module.exports = { buildUpdate, likeTerm };
