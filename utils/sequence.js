/**
 * Generate the next sequential document number, e.g. INV-2026-00001.
 * Uses a row-level UPSERT with LAST_INSERT_ID(expr) so concurrent requests
 * within the same transaction can never receive the same number.
 */
async function nextDocumentNumber(conn, { name, prefix, width = 5, date = new Date() }) {
  const year = date.getFullYear();
  const seqName = `${name}:${year}`;
  await conn.execute(
    `INSERT INTO document_sequences (name, next_value) VALUES (?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE next_value = LAST_INSERT_ID(next_value + 1)`,
    [seqName]
  );
  const [rows] = await conn.query('SELECT LAST_INSERT_ID() AS value');
  const value = Number(rows[0].value);
  return `${prefix}-${year}-${String(value).padStart(width, '0')}`;
}

module.exports = { nextDocumentNumber };
