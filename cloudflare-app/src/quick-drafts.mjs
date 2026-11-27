import { dateValid, hash, requireValue, text } from './money.mjs'
import { createQuickFlow } from './quick-entry.mjs'

const forbiddenFields = [
  'account',
  'accountId',
  'accountTo',
  'accountToId',
  'account_id',
  'account_to_id',
  'currency',
  'type',
  'transfer',
]

function parseLegacyData(value) {
  if (!value) return {}
  let outer
  try {
    outer = typeof value === 'string' ? JSON.parse(value) : value
  } catch {
    requireValue(false, '草稿内容无效')
  }
  requireValue(outer && typeof outer === 'object' && !Array.isArray(outer), '草稿内容无效')
  let data = outer.data ?? outer
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      requireValue(false, '草稿内容无效')
    }
  }
  requireValue(data && typeof data === 'object' && !Array.isArray(data), '草稿内容无效')
  return { ...outer, ...data }
}

function defaultNote(data) {
  const merchant = typeof data.merchant === 'string' ? data.merchant.trim() : ''
  const note = typeof data.note === 'string' ? data.note.trim() : ''
  return [merchant, note].filter(Boolean).join(' · ').slice(0, 100)
}

function validateBody(body) {
  requireValue(body && typeof body === 'object' && !Array.isArray(body), '记账内容无效')
  requireValue(body.confirmed === true, '核对后请确认保存')
  requireValue(['expense', 'income'].includes(body.direction), '请选择收入或支出')
  requireValue(Number.isSafeInteger(body.typeId) && body.typeId > 0, '请选择分类')
  requireValue(typeof body.money === 'string' && body.money.trim().length > 0, '请填写整日元金额')
  requireValue(dateValid(body.fDate), '请填写有效日期')
  for (const field of forbiddenFields) {
    requireValue(body[field] === undefined, '快捷草稿不接收账户或转账信息')
  }
}

function normalizeNote(body, data) {
  const value = body.note === undefined ? defaultNote(data) : body.note
  requireValue(typeof value === 'string', '备注内容无效')
  return text(value, 100)
}

/**
 * Confirm one manual draft through the account-free quick-entry path.
 *
 * The draft id is deliberately hashed into the quick-flow request id. The
 * legacy request id remains reserved for old /transactions writes, so a
 * migrated/saved legacy draft can never create a second flow here.
 */
export async function confirmQuickDraft(db, id, body) {
  requireValue(typeof id === 'string' && id.length > 0 && id.length <= 200, '草稿编号无效')
  validateBody(body)

  const draft = await db.prepare('SELECT * FROM drafts WHERE id=?').bind(id).first()
  requireValue(draft, '草稿不存在', 404)
  requireValue(draft.state !== 'cancelled', '草稿已取消，请重新识别', 409)
  requireValue(
    draft.expires === null || draft.expires === undefined || Number(draft.expires) > Date.now(),
    '草稿已过期，请重新核对创建手工记录',
  )

  const data = parseLegacyData(draft.legacy_json)
  requireValue((data.currency ?? 'JPY') === 'JPY', '当前草稿币种不是日元，请重新识别')
  requireValue(data.type === undefined || ['expense', 'income'].includes(data.type), '这份历史草稿不是普通收支，已保留原内容，请重新创建普通收支草稿', 409)
  const note = normalizeNote(body, data)

  // Old /transactions used the draft id itself. Keep that namespace reserved,
  // including disabled flows, so a deleted legacy flow cannot be resurrected
  // under the new request id.
  const legacy = await db.prepare('SELECT id FROM flows WHERE request_id=?').bind(id).first()
  requireValue(!legacy, '该草稿已由旧入口保存，请勿重复记账', 409)

  const requestId = `draft-${await hash(id)}`
  const existing = await db.prepare('SELECT id FROM flows WHERE request_id=?').bind(requestId).first()
  if (draft.state === 'saved') {
    requireValue(existing, '草稿已保存，但保存结果缺失，请联系维护者', 409)
  }
  requireValue(draft.state === 'pending' || existing, '草稿状态不可确认', 409)

  // createQuickFlow owns the default-account lookup, action/category checks,
  // payload hashing, and unique-request race handling. It never receives an
  // account or transfer field from this endpoint.
  const result = await createQuickFlow(db, {
    requestId,
    money: body.money,
    fDate: body.fDate,
    typeId: body.typeId,
    note,
    direction: body.direction,
  })

  // Marking the draft is intentionally after the idempotent flow write. If
  // this update or its response is lost, a retry finds the same flow and can
  // safely finish the state transition without another balance change.
  await db.prepare("UPDATE drafts SET state='saved' WHERE id=? AND state<>'cancelled'").bind(id).run()
  const saved = await db.prepare('SELECT state FROM drafts WHERE id=?').bind(id).first()
  requireValue(saved?.state === 'saved', '草稿保存状态未确认，请使用相同内容重试', 503)

  return {
    draft_id: id,
    id: result.id,
    flow_id: result.id,
    revision: result.revision,
    duplicate: result.duplicate,
    deleted: result.deleted,
  }
}
