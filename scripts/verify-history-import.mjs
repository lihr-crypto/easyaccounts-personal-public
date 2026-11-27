import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createEasyAccountsClient } from '../bridge/easyaccounts.mjs'

const root = new URL('../', import.meta.url)
const env = Object.fromEntries((await readFile(new URL('.qa/.env', root), 'utf8')).trim().split('\n').map(line => line.split('=')))
assert.match(env.QA_PROJECT, /^ea-shortcut-qa-[a-f0-9]{6}$/)
const base = `http://127.0.0.1:${env.TRIAL_PORT}`
const ledger = createEasyAccountsClient({ baseUrl: `${base}/api`, username: env.TRIAL_USERNAME, password: env.TRIAL_PASSWORD })
const inhibitor = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); inhibitor.unref()
const checks = []
async function call(path, method = 'GET', body) {
  const response = await fetch(`${base}/shortcut/api${path}`, { method, headers: { Authorization: `Bearer ${env.MOBILE_TOKEN}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: response.status, body: await response.json() }
}
try {
  const cash = (await ledger.request('/account/getAccount')).find(row => row.name === 'QA现金')
  const opts = (await call('/options')).body
  const category = opts.categories.find(row => row.name === 'QA餐饮')
  assert.ok(cash && category)
  const balance = async () => Math.round(Number((await ledger.request(`/account/getAccount/${cash.id}`)).money) * 100)
  const before = await balance()
  const batch = (await call('/history/recognize', 'POST', { demo: true })).body
  assert.equal(batch.rows.length, 3)
  assert.equal(batch.rows[0].datetime, '2024-06-02')
  assert.equal(batch.rows[2].datetime, '')
  assert.equal(await balance(), before)
  checks.push({ name: 'historical_preview_preserves_original_dates_and_does_not_change_balance', passed: true })
  const repeated = (await call('/history/recognize', 'POST', { demo: true })).body
  assert.deepEqual(repeated.rows.map(row => row.draft_id), batch.rows.map(row => row.draft_id))
  checks.push({ name: 'same_source_returns_original_batch_and_draft_ids', passed: true })
  const selected = batch.rows.find(row => row.state === 'ready' && row.datetime === '2024-06-02')
  assert.ok(selected, 'Use a fresh QA batch after all dated demo rows have been imported')
  const id = selected.draft_id
  const payload = { draft_id: id, confirmed: true, merchant: 'QA历史早餐', amount: '12.50', date: '2024-06-02', type: 'expense', currency: 'CNY', account_id: cash.id, category_id: category.id }
  assert.equal((await call('/transactions', 'POST', payload)).status, 400)
  assert.equal((await call('/transactions', 'POST', { ...payload, history_balance_confirmed: true })).status, 400)
  assert.equal(await balance(), before)
  checks.push({ name: 'balance_and_duplicate_confirmation_required_before_import', passed: true })
  const saved = await call('/transactions', 'POST', { ...payload, history_balance_confirmed: true, duplicate_confirmed: true })
  assert.equal(saved.status, 200)
  assert.equal(await balance(), before - 1250)
  const flow = await ledger.request(`/flow/getFlow/${saved.body.flow_id}`)
  assert.equal(flow.fdate, '2024-06-02')
  const retry = await call('/transactions', 'POST', { draft_id: id, confirmed: true, retry: true })
  assert.equal(retry.body.duplicate, true)
  assert.equal(await balance(), before - 1250)
  checks.push({ name: 'confirmed_history_import_saves_original_date_and_changes_balance_once', passed: true })
  for (const path of ['/shortcut/history', '/shortcut/history.js', '/shortcut/', '/shortcut/install.shortcut']) {
    const response = await fetch(base + path); assert.equal(response.status, 200)
    if (path.endsWith('.shortcut')) assert.ok((await response.arrayBuffer()).byteLength > 1000)
    else assert.ok((await response.text()).length > 100)
  }
  checks.push({ name: 'history_page_assets_and_signed_shortcut_served_through_nginx', passed: true })
  assert.equal((await call('/history/recognize', 'POST', { image: 'aGVsbG8=' })).status, 503)
  checks.push({ name: 'unconfigured_real_recognition_is_explicitly_blocked', passed: true })
  const report = { checked_at: new Date().toISOString(), state: 'passed', fixture_only: true, real_model_calls: 0, checks }
  await writeFile(new URL('evidence/history-import-tests.json', root), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally { inhibitor.kill() }
