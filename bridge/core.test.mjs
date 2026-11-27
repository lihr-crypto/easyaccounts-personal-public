import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridge, money } from './core.mjs'
import { ApiError } from './errors.mjs'

const token = 'test-only-connection-token-1234567890'
function fakeApi() {
  const rows = new Map()
  const state = { calls: 0, expense: 0, loseNextResponse: false, deleted: false, delayOptions: null }
  return { state, rows, async request(path, options) {
    if (state.delayOptions && path !== '/flow/addExternalFlow') await state.delayOptions
    if (path === '/account/getAccount') return [{ id: 1, name: '现金', money: '1000', accountType: 0 }, { id: 2, name: '信用卡', money: '-100', accountType: 1 }]
    if (path === '/type/getType') return [{ id: 10, tname: '生活', action: { id: 16 }, childrenTypes: [{ id: 11, tname: '餐饮', action: null }] }, { id: 12, tname: '工资', action: { id: 15 } }, { id: 13, tname: '转账', action: { id: 17 } }]
    if (path === '/action/getAction') return [{ id: 15, hname: '收入' }, { id: 16, hname: '支出' }, { id: 17, hname: '内部转账' }]
    assert.equal(path, '/flow/addExternalFlow')
    state.calls++
    const { requestId, flow } = options.payload
    const payload = JSON.stringify(flow)
    const old = rows.get(requestId)
    if (old) {
      if (old.payload !== payload) throw new ApiError(409, '冲突')
      return { flowId: old.id, duplicate: true, deleted: state.deleted }
    }
    const id = rows.size + 1
    rows.set(requestId, { id, payload })
    state.expense += Number(flow.money)
    if (state.loseNextResponse) { state.loseNextResponse = false; throw new ApiError(503, '响应丢失', true) }
    return { flowId: id, duplicate: false, deleted: false }
  } }
}
async function call(bridge, path, method = 'GET', body, headers = { Authorization: `Bearer ${token}` }) {
  const response = await bridge.handle(new Request(`http://example.local/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }))
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') }
}
const input = id => ({ draft_id: id, confirmed: true, merchant: '咖啡', amount: '18.25', date: '2026-10-13', type: 'expense', currency: 'CNY', account_id: 1, category_id: 11, note: '' })
async function setup(t, config = {}) {
  const api = fakeApi()
  const bridge = createBridge({ token, api, ...config })
  t.after(() => bridge.close())
  const draft = await call(bridge, '/recognize', 'POST', { demo: true })
  assert.equal(draft.status, 200)
  return { api, bridge, id: draft.body.draft_id, draft: draft.body }
}

test('认证失败时不读取账户，也不调用识别或写入', async t => {
  let calls = 0
  const bridge = createBridge({ token, api: { request: async () => { calls++; } }, recognizer: async () => { calls++; } })
  t.after(() => bridge.close())
  assert.equal((await call(bridge, '/recognize', 'POST', { demo: true }, {})).status, 401)
  assert.equal((await call(bridge, '/options', 'GET', null, { Authorization: 'Bearer wrong' })).status, 401)
  assert.equal(calls, 0)
})
test('生成草稿和取消草稿都不会入账；取消后不能提交', async t => {
  const { api, bridge, id } = await setup(t)
  assert.equal(api.rows.size, 0)
  assert.equal((await call(bridge, `/drafts/${id}`, 'DELETE')).status, 200)
  assert.equal((await call(bridge, '/transactions', 'POST', input(id))).status, 409)
  assert.equal(api.rows.size, 0)
})
test('确认标志、合法账户、叶子分类和日期缺一不可', async t => {
  const { api, bridge, id } = await setup(t)
  for (const change of [{ confirmed: false }, { account_id: 99 }, { category_id: 10 }, { date: '2026-02-30' }, { category_id: 12 }]) {
    assert.equal((await call(bridge, '/transactions', 'POST', { ...input(id), ...change })).status, 400)
  }
  assert.equal(api.rows.size, 0)
})
test('同一草稿反复保存只改变一次余额，改金额的重放被拒绝', async t => {
  const { api, bridge, id } = await setup(t)
  assert.equal((await call(bridge, '/transactions', 'POST', input(id))).body.duplicate, false)
  assert.equal((await call(bridge, '/transactions', 'POST', input(id))).body.duplicate, true)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...input(id), amount: '19.25' })).status, 409)
  assert.equal(api.rows.size, 1)
  assert.equal(api.state.expense, 18.25)
})
test('账本已保存但响应丢失时，只重试相同提交', async t => {
  const { api, bridge, id } = await setup(t)
  api.state.loseNextResponse = true
  const lost = await call(bridge, '/transactions', 'POST', input(id))
  assert.equal(lost.status, 503)
  assert.equal(lost.body.pending, true)
  const pending = await call(bridge, `/drafts/${id}`)
  assert.equal(pending.body.state, 'pending')
  assert.equal(pending.body.amount, '18.25')
  assert.equal((await call(bridge, `/drafts/${id}`, 'DELETE')).status, 409)
  const retry = await call(bridge, '/transactions', 'POST', { draft_id: id, confirmed: true, retry: true })
  assert.equal(retry.status, 200)
  assert.equal(retry.body.duplicate, true)
  assert.equal(api.state.expense, 18.25)
})
test('取消与保存前的账户查询并发时，已取消草稿不会入账', async t => {
  const { api, bridge, id } = await setup(t)
  let release
  api.state.delayOptions = new Promise(resolve => { release = resolve })
  const commit = call(bridge, '/transactions', 'POST', input(id))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await call(bridge, `/drafts/${id}`, 'DELETE')).status, 200)
  release()
  assert.equal((await commit).status, 409)
  assert.equal(api.rows.size, 0)
})
test('转账必须选择不同的转入账户和对应分类', async t => {
  const { bridge, id } = await setup(t)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...input(id), type: 'transfer', category_id: 13, account_to_id: 1 })).status, 400)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...input(id), type: 'transfer', category_id: 13, account_to_id: 2 })).status, 200)
})
test('截图币种为日元时，需要明确确认人民币换算', async t => {
  const { api, bridge } = await setup(t, { recognizer: async () => ({ merchant: '商户', amount: '100', datetime: '2026-10-13', currency: 'JPY', type: 'expense' }) })
  const draft = await call(bridge, '/recognize', 'POST', { image: 'aGVsbG8=' })
  assert.equal((await call(bridge, '/transactions', 'POST', input(draft.body.draft_id))).status, 400)
  assert.equal(api.rows.size, 0)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...input(draft.body.draft_id), converted: true })).status, 200)
})
test('快捷指令确认链接只能使用一次，且只授予对应草稿访问', async t => {
  const { bridge, id, draft } = await setup(t)
  const other = await call(bridge, '/recognize', 'POST', { demo: true })
  const code = new URLSearchParams(new URL(draft.review_url).hash.slice(1)).get('review')
  const redeemed = await call(bridge, '/redeem', 'POST', { code }, {})
  assert.equal(redeemed.status, 200)
  const headers = { Cookie: redeemed.cookie.split(';')[0] }
  assert.equal((await call(bridge, `/drafts/${id}`, 'GET', null, headers)).status, 200)
  assert.equal((await call(bridge, `/drafts/${other.body.draft_id}`, 'GET', null, headers)).status, 403)
  assert.equal((await call(bridge, '/recognize', 'POST', { demo: true }, headers)).status, 403)
  assert.equal((await call(bridge, '/redeem', 'POST', { code }, {})).status, 401)
})
test('草稿和提交状态在服务重启后保留', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ea-bridge-test-'))
  const api = fakeApi()
  let bridge = createBridge({ token, api, dbPath: join(folder, 'drafts.sqlite') })
  try {
    const draft = await call(bridge, '/recognize', 'POST', { demo: true })
    await call(bridge, '/transactions', 'POST', input(draft.body.draft_id))
    bridge.close()
    bridge = createBridge({ token, api, dbPath: join(folder, 'drafts.sqlite') })
    assert.equal((await call(bridge, `/drafts/${draft.body.draft_id}`)).body.state, 'saved')
    assert.equal((await call(bridge, '/transactions', 'POST', { draft_id: draft.body.draft_id, confirmed: true, retry: true })).body.duplicate, true)
    assert.equal(api.state.expense, 18.25)
  } finally { bridge.close(); rmSync(folder, { recursive: true, force: true }) }
})
test('真实识别服务未配置时，不会把示例当成图片识别结果', async t => {
  const { api, bridge } = await setup(t)
  assert.equal((await call(bridge, '/recognize', 'POST', { image: 'aGVsbG8=' })).status, 503)
  assert.equal((await call(bridge, '/recognize', 'POST', { demo: true, image: 'aGVsbG8=' })).status, 400)
  assert.equal(api.rows.size, 0)
})
test('跨站请求被拒绝，金额按十进制处理', async t => {
  const { bridge } = await setup(t)
  assert.equal((await call(bridge, '/options', 'GET', null, { Authorization: `Bearer ${token}`, Origin: 'http://evil.local' })).status, 403)
  assert.equal(money('0.01'), '0.01')
  assert.equal(money('001.2'), '1.20')
  for (const amount of ['-1', '1e3', '0', '1.234', 'NaN']) assert.throws(() => money(amount))
})

test('历史截图只提取明细，重复上传复用草稿，缺失日期不替换成今天', async t => {
  let calls = 0
  const { api, bridge } = await setup(t, { historyRecognizer: async () => {
    calls++
    return { transactions: [{ merchant: '历史咖啡', amount: '19.25', datetime: '', date_text: '6月2日', type: 'expense', currency: 'CNY' }] }
  } })
  const first = await call(bridge, '/history/recognize', 'POST', { image: 'aGVsbG8=', filename: '第一张.png' })
  assert.equal(first.status, 200)
  assert.equal(first.body.rows[0].datetime, '')
  assert.ok(first.body.rows[0].warnings.includes('需要补全原始交易日期'))
  const second = await call(bridge, '/history/recognize', 'POST', { image: 'data:image/png;base64,aGVsbG8=', filename: '重命名.png' })
  assert.equal(second.body.batch_id, first.body.batch_id)
  assert.equal(second.body.rows[0].draft_id, first.body.rows[0].draft_id)
  assert.equal(calls, 1)
  assert.equal(api.rows.size, 0)
})
test('历史明细需核对余额，缺失日期不能保存，补全原日期后按正常流水入账', async t => {
  const { api, bridge } = await setup(t)
  const batch = await call(bridge, '/history/recognize', 'POST', { demo: true })
  const id = batch.body.rows[2].draft_id
  assert.equal((await call(bridge, '/transactions', 'POST', input(id))).status, 400)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...input(id), history_balance_confirmed: true, date: '' })).status, 400)
  assert.equal(api.rows.size, 0)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...input(id), history_balance_confirmed: true, date: '2024-06-01' })).status, 200)
  assert.equal(JSON.parse(api.rows.get(id).payload).fDate, '2024-06-01')
})
test('相似历史账单只标记疑似重复，明确保留可分别入账，重试只保存一次', async t => {
  const { api, bridge } = await setup(t)
  const batch = await call(bridge, '/history/recognize', 'POST', { demo: true })
  const [a, b] = batch.body.rows
  assert.deepEqual(a.duplicate_ids, [b.draft_id])
  const request = { ...input(a.draft_id), history_balance_confirmed: true }
  assert.equal((await call(bridge, '/transactions', 'POST', request)).status, 400)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...request, duplicate_confirmed: true })).status, 200)
  assert.equal((await call(bridge, '/transactions', 'POST', { draft_id: a.draft_id, confirmed: true, retry: true })).body.duplicate, true)
  assert.equal((await call(bridge, '/transactions', 'POST', { ...request, draft_id: b.draft_id, duplicate_confirmed: true })).status, 200)
  assert.equal(api.rows.size, 2)
})
test('取消重叠草稿后不再提示重复；单笔确认链接不能访问历史批次', async t => {
  const { bridge, draft } = await setup(t)
  const batch = await call(bridge, '/history/recognize', 'POST', { demo: true })
  await call(bridge, `/drafts/${batch.body.rows[1].draft_id}`, 'DELETE')
  const updated = await call(bridge, `/history/batches/${batch.body.batch_id}`)
  assert.deepEqual(updated.body.rows[0].duplicate_ids, [])
  const code = new URLSearchParams(new URL(draft.review_url).hash.slice(1)).get('review')
  const redeemed = await call(bridge, '/redeem', 'POST', { code }, {})
  const headers = { Cookie: redeemed.cookie.split(';')[0] }
  for (const path of ['/history/batches', `/history/batches/${batch.body.batch_id}`]) assert.equal((await call(bridge, path, 'GET', null, headers)).status, 403)
  assert.equal((await call(bridge, '/history/recognize', 'POST', { demo: true }, headers)).status, 403)
})
test('无模型、空明细、无效上下文均不产生历史批次', async t => {
  const { bridge } = await setup(t, { historyRecognizer: async () => ({ transactions: [] }) })
  for (const change of [{ year: '26' }, { currency: '人民币' }]) assert.equal((await call(bridge, '/history/recognize', 'POST', { image: 'aGVsbG8=', ...change })).status, 400)
  assert.equal((await call(bridge, '/history/recognize', 'POST', { image: 'aGVsbG8=' })).status, 422)
  assert.equal((await call(bridge, '/history/batches')).body.batches.length, 0)
  const other = createBridge({ token, api: fakeApi() }); t.after(() => other.close())
  assert.equal((await call(other, '/history/recognize', 'POST', { image: 'aGVsbG8=' })).status, 503)
})
test('历史批次及原草稿编号重启后保留，可以继续核对导入', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ea-history-test-')), api = fakeApi()
  let currentTime = Date.now()
  let bridge = createBridge({ token, api, dbPath: join(folder, 'drafts.sqlite'), now: () => currentTime })
  try {
    const first = await call(bridge, '/history/recognize', 'POST', { demo: true })
    bridge.close(); currentTime += 31 * 86_400_000
    bridge = createBridge({ token, api, dbPath: join(folder, 'drafts.sqlite'), now: () => currentTime })
    const second = await call(bridge, '/history/recognize', 'POST', { demo: true })
    assert.equal(second.body.batch_id, first.body.batch_id)
    assert.equal((await call(bridge, `/drafts/${first.body.rows[0].draft_id}`)).status, 200)
    assert.equal((await call(bridge, '/history/batches')).body.batches.length, 1)
  } finally { bridge.close(); rmSync(folder, { recursive: true, force: true }) }
})

test('模型日期与用户明确指定的截图年份冲突时，留空并提示，不擅自改写年份', async t => {
  const { api, bridge } = await setup(t, { historyRecognizer: async () => ({ transactions: [
    { merchant: '旧账', amount: '12.50', datetime: '2026-06-02', date_text: '6月2日', type: 'expense', currency: 'CNY' },
    { merchant: '旧账', amount: '13.50', datetime: '2024-06-03', type: 'expense', currency: 'CNY' },
  ] }) })
  const batch = await call(bridge, '/history/recognize', 'POST', { image: 'aGVsbG8=', year: '2024' })
  assert.equal(batch.status, 200)
  assert.equal(batch.body.rows[0].datetime, '')
  assert.match(batch.body.rows[0].warnings.join(' '), /指定年份不一致/)
  assert.equal(batch.body.rows[1].datetime, '2024-06-03')
  assert.equal(api.rows.size, 0)
})

test('商户与备注超出原账本列长度时，保存前拒绝且草稿仍可修改', async t => {
  const {api,bridge,id}=await setup(t)
  assert.equal((await call(bridge,'/transactions','POST',{...input(id),note:'账'.repeat(100)})).status,400)
  assert.equal(api.rows.size,0)
  assert.equal((await call(bridge,`/drafts/${id}`)).body.state,'ready')
  assert.equal((await call(bridge,'/transactions','POST',{...input(id),note:'缩短后的说明'})).status,200)
})
