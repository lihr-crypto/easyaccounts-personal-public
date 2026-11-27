import { createHash, randomUUID } from 'node:crypto'
import { requireValue } from './errors.mjs'

const clean = value => String(value ?? '').normalize('NFKC').trim()
const hash = value => createHash('sha256').update(value).digest('hex')
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

export function historyContext(body) {
  const year = clean(body.year)
  const currency = clean(body.currency).toUpperCase()
  requireValue(!year || /^(19|20)\d{2}$/.test(year), '年份应为四位数；跨年截图请分开识别')
  requireValue(!currency || /^[A-Z]{3}$/.test(currency), '请选择截图账本的币种')
  return { year, currency }
}

export function createHistoryStore({ db, now, publicDraft }) {
  db.exec(`CREATE TABLE IF NOT EXISTS history_batches(id TEXT PRIMARY KEY,source_hash TEXT NOT NULL UNIQUE,title TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS history_rows(batch_id TEXT NOT NULL,position INTEGER NOT NULL,draft_id TEXT NOT NULL UNIQUE,fingerprint TEXT,
      PRIMARY KEY(batch_id,position));
    CREATE INDEX IF NOT EXISTS history_fingerprint ON history_rows(fingerprint);`)
  function duplicates(id) {
    return db.prepare(`SELECT other.draft_id FROM history_rows own JOIN history_rows other ON own.fingerprint=other.fingerprint
      JOIN drafts d ON d.id=other.draft_id WHERE own.draft_id=? AND other.draft_id<>? AND d.state<>'cancelled'`).all(id, id).map(row => row.draft_id)
  }
  function read(id) {
    const batch = db.prepare('SELECT * FROM history_batches WHERE id=?').get(id)
    requireValue(batch, '导入批次不存在', 404)
    const rows = db.prepare('SELECT d.* FROM history_rows h JOIN drafts d ON d.id=h.draft_id WHERE h.batch_id=? ORDER BY h.position').all(id)
    return { batch_id: batch.id, title: batch.title, created_at: new Date(batch.created).toISOString(), rows: rows.map(row => ({ ...publicDraft(row), duplicate_ids: duplicates(row.id) })) }
  }
  function list() {
    return db.prepare(`SELECT b.id AS batch_id,b.title,b.created,COUNT(h.draft_id) AS row_count FROM history_batches b
      JOIN history_rows h ON h.batch_id=b.id GROUP BY b.id ORDER BY b.created DESC LIMIT 50`).all().map(({ created, ...row }) => ({ ...row, created_at: new Date(created).toISOString() }))
  }
  const sourceHash = (image, context) => hash(Buffer.concat([Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'), Buffer.from(JSON.stringify(context))]))
  const find = source => db.prepare('SELECT id FROM history_batches WHERE source_hash=?').get(source)?.id
  function save(source, title, result, context, demo = false) {
    const existing = find(source)
    if (existing) return read(existing)
    requireValue(result && Array.isArray(result.transactions) && result.transactions.length > 0 && result.transactions.length <= 100, '未提取到有效明细，请使用包含日期和每笔金额的截图', 422)
    const batchId = randomUUID()
    const records = result.transactions.map((value, index) => {
      requireValue(value && typeof value === 'object' && !Array.isArray(value), '账单识别结果格式无效', 422)
      const id = randomUUID(), date = clean(value.datetime).slice(0, 10)
      const data = { merchant: clean(value.merchant || value.category).slice(0, 160), amount: clean(value.amount),
        datetime: validDate(date) ? date : '', original_date_text: clean(value.date_text).slice(0, 100),
        category: clean(value.category).slice(0, 160), note: clean(value.note || value.description).slice(0, 300),
        currency: clean(value.currency || context.currency).toUpperCase().slice(0, 3),
        type: ['expense', 'income', 'transfer'].includes(value.type) ? value.type : '',
        account_hint: clean(value.account).slice(0, 100), history_batch_id: batchId, demo, warnings: [] }
      if (data.datetime && context.year && !data.datetime.startsWith(context.year + '-')) {
        data.datetime = ''
        data.warnings.push('识别日期与指定年份不一致，请核对原图后补全')
      }
      if (!data.datetime) data.warnings.push('需要补全原始交易日期')
      if (!/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(data.amount) || Number(data.amount) <= 0) { data.amount = ''; data.warnings.push('需要核对金额') }
      if (!data.type) data.warnings.push('需要核对收支类型；退款请确认应如何记账')
      if (!data.currency) data.warnings.push('需要确认账本币种')
      const fingerprint = data.datetime && data.amount && data.type && data.merchant ? hash(JSON.stringify([data.datetime, Number(data.amount).toFixed(2), data.type, data.currency, data.merchant, data.category])) : null
      return { id, index, data, fingerprint }
    })
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO history_batches(id,source_hash,title,created) VALUES (?,?,?,?)').run(batchId, source, clean(title).slice(0, 120) || '历史账单截图', now())
      for (const row of records) {
        db.prepare('INSERT INTO drafts(id,data,expires) VALUES (?,?,?)').run(row.id, JSON.stringify(row.data), now() + 30 * 86_400_000)
        db.prepare('INSERT INTO history_rows(batch_id,position,draft_id,fingerprint) VALUES (?,?,?,?)').run(batchId, row.index, row.id, row.fingerprint)
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    return read(batchId)
  }
  return { duplicates, read, list, save, find, sourceHash }
}
