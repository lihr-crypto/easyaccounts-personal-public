import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { fileURLToPath } from 'node:url'
import { confirmQuickDraft } from '../src/quick-drafts.mjs'
import { saveFlow } from '../src/ledger.mjs'
import { executableSchema, schemaSql } from '../scripts/schema.mjs'

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../src/worker.mjs', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
})

async function fixture(t) {
  const mf = new Miniflare({
    modules: true,
    script: bundled.outputFiles[0].text,
    compatibilityDate: '2026-07-30',
    d1Databases: { DB: 'quick-drafts-test' },
    bindings: { AUTH_MODE: 'none' },
  })
  t.after(() => mf.dispose())
  const db = await mf.getD1Database('DB')
  await db.exec(executableSchema(await schemaSql()))
  await db.exec(
    "INSERT INTO accounts(id,name,money,account_type) VALUES(1,'cash',10000,0),(2,'bank',200000,0);" +
      "INSERT INTO actions(id,name,handle,exempt) VALUES(15,'收入',0,0),(16,'支出',1,0),(17,'内部转账',2,0);" +
      "INSERT INTO categories(id,name,action_id,parent) VALUES(10,'日常',16,-1),(11,'日用品',NULL,10),(12,'工资',15,-1);",
  )
  return db
}

async function insertDraft(db, id, { state = 'pending', expires = Date.now() + 86_400_000, ...source } = {}) {
  const data = {
    merchant: '便利店',
    amount: '650',
    datetime: '2026-10-15',
    type: 'expense',
    currency: 'JPY',
    note: '午餐',
    ...source,
  }
  await db
    .prepare('INSERT INTO drafts(id,state,created_at,legacy_json,expires) VALUES(?,?,?,?,?)')
    .bind(id, state, Date.now(), JSON.stringify({ id, data: JSON.stringify(data) }), expires)
    .run()
}

const payload = (overrides = {}) => ({
  confirmed: true,
  direction: 'expense',
  typeId: 11,
  money: '650',
  fDate: '2026-10-15',
  note: '便利店 · 午餐',
  ...overrides,
})

async function countFlows(db) {
  return Number((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n)
}

async function rejectStatus(call, status) {
  await assert.rejects(call, error => error?.status === status)
}

test('未显式确认或非法输入不会写入流水，且确认无需账户字段', async t => {
  const db = await fixture(t)
  await insertDraft(db, 'draft-validation')

  await rejectStatus(() => confirmQuickDraft(db, 'draft-validation', payload({ confirmed: false })), 400)
  await rejectStatus(() => confirmQuickDraft(db, 'draft-validation', payload({ money: '650.5' })), 400)
  await rejectStatus(() => confirmQuickDraft(db, 'draft-validation', payload({ fDate: '2026-02-30' })), 400)
  await rejectStatus(() => confirmQuickDraft(db, 'draft-validation', payload({ direction: 'transfer' })), 400)
  await rejectStatus(() => confirmQuickDraft(db, 'draft-validation', payload({ typeId: 10 })), 400)
  await rejectStatus(() => confirmQuickDraft(db, 'draft-validation', payload({ accountId: 2 })), 400)
  assert.equal(await countFlows(db), 0)

  const incomeDraft = 'draft-income'
  await insertDraft(db, incomeDraft, { merchant: '工资', note: '' })
  const income = await confirmQuickDraft(
    db,
    incomeDraft,
    payload({ direction: 'income', typeId: 12, money: '1200', note: '' }),
  )
  assert.equal(income.deleted, false)
  assert.equal((await db.prepare('SELECT account_id,type_id,handle FROM flows WHERE id=?').bind(income.id).first()).account_id, 1)
  assert.equal((await db.prepare('SELECT type_id,handle,note FROM flows WHERE id=?').bind(income.id).first()).type_id, 12)
  assert.equal((await db.prepare('SELECT handle FROM flows WHERE id=?').bind(income.id).first()).handle, 0)
})

test('草稿必须是未取消、未过期的日元草稿', async t => {
  const db = await fixture(t)
  await insertDraft(db, 'draft-expired', { expires: Date.now() - 1 })
  await rejectStatus(() => confirmQuickDraft(db, 'draft-expired', payload()), 400)

  await insertDraft(db, 'draft-cancelled', { state: 'cancelled' })
  await rejectStatus(() => confirmQuickDraft(db, 'draft-cancelled', payload()), 409)

  await insertDraft(db, 'draft-cny', { currency: 'CNY' })
  await rejectStatus(() => confirmQuickDraft(db, 'draft-cny', payload()), 400)
  assert.equal(await countFlows(db), 0)
})

test('同一草稿并发确认只写一笔，默认备注和快捷分类账户保持原样', async t => {
  const db = await fixture(t)
  await insertDraft(db, 'draft-concurrent')
  const replies = await Promise.all(
    Array.from({ length: 8 }, () =>
      confirmQuickDraft(db, 'draft-concurrent', payload({ note: undefined })),
    ),
  )
  assert.equal(await countFlows(db), 1)
  assert.equal(new Set(replies.map(reply => reply.id)).size, 1)
  const flow = await db.prepare('SELECT account_id,type_id,note,money FROM flows').first()
  assert.deepEqual(flow, { account_id: 1, type_id: 11, note: '便利店 · 午餐', money: 650 })
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money, 9350)
  assert.equal((await db.prepare('SELECT state FROM drafts WHERE id=?').bind('draft-concurrent').first()).state, 'saved')
})

test('响应丢失后的相同请求可恢复，重放仍只记一笔', async t => {
  const db = await fixture(t)
  await insertDraft(db, 'draft-retry')
  await confirmQuickDraft(db, 'draft-retry', payload())

  // Simulate a lost state response between the flow write and the client.
  await db.prepare("UPDATE drafts SET state='pending' WHERE id=?").bind('draft-retry').run()
  const retry = await confirmQuickDraft(db, 'draft-retry', payload())
  assert.equal(retry.duplicate, true)
  assert.equal(await countFlows(db), 1)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money, 9350)
  assert.equal((await db.prepare('SELECT state FROM drafts WHERE id=?').bind('draft-retry').first()).state, 'saved')
})

test('已删除流水不会因草稿重放复活，不同 payload 也不能复用请求', async t => {
  const db = await fixture(t)
  await insertDraft(db, 'draft-delete')
  const first = await confirmQuickDraft(db, 'draft-delete', payload())
  await db.prepare('UPDATE flows SET disabled=1 WHERE id=?').bind(first.id).run()
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money, 10000)

  const replay = await confirmQuickDraft(db, 'draft-delete', payload())
  assert.equal(replay.deleted, true)
  assert.equal(replay.duplicate, true)
  assert.equal(await countFlows(db), 1)
  await rejectStatus(
    () => confirmQuickDraft(db, 'draft-delete', payload({ money: '700' })),
    409,
  )
  assert.equal(await countFlows(db), 1)
})

test('发现旧 transactions 请求编号时拒绝新入口，避免遗留已保存草稿重复入账', async t => {
  const db = await fixture(t)
  const id = 'draft-legacy'
  await insertDraft(db, id)
  await saveFlow(
    db,
    { money: '650', fDate: '2026-10-15', accountId: 1, actionId: 16, typeId: 11, note: '旧入口', collect: false },
    id,
  )
  await rejectStatus(() => confirmQuickDraft(db, id, payload()), 409)
  assert.equal(await countFlows(db), 1)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money, 9350)
  assert.equal((await db.prepare('SELECT state FROM drafts WHERE id=?').bind(id).first()).state, 'pending')
})

test('历史转账草稿不会被新界面改写成普通支出', async t => {
  const db = await fixture(t)
  await insertDraft(db, 'draft-transfer-preserved')
  await db.prepare('UPDATE drafts SET legacy_json=? WHERE id=?').bind(JSON.stringify({data:JSON.stringify({type:'transfer',currency:'JPY',amount:'650'})}),'draft-transfer-preserved').run()
  await rejectStatus(() => confirmQuickDraft(db, 'draft-transfer-preserved', payload()),409)
  assert.equal(await countFlows(db),0)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
  assert.equal((await db.prepare('SELECT state FROM drafts WHERE id=?').bind('draft-transfer-preserved').first()).state,'pending')
})
