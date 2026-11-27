import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createEasyAccountsClient } from '../bridge/easyaccounts.mjs'

const root = new URL('../', import.meta.url)
const env = Object.fromEntries((await readFile(new URL('.qa/.env', root), 'utf8')).trim().split('\n').map(line => line.split('=')))
assert.match(env.QA_PROJECT, /^ea-shortcut-qa-[a-f0-9]{6}$/)
const api = createEasyAccountsClient({ baseUrl: 'http://127.0.0.1:10679/api', username: env.TRIAL_USERNAME, password: env.TRIAL_PASSWORD })
const inhibitor = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); inhibitor.unref()
const checks = []
const cents = value => BigInt(Math.round(Number(value) * 100))
try {
  const account = (await api.request('/account/getAccount')).find(item => item.name === 'QA现金')
  const category = (await api.request('/type/getType')).find(item => item.tname === 'QA餐饮')
  assert.ok(account && category)
  const balance = async () => cents((await api.request(`/account/getAccount/${account.id}`)).money)
  const flow = amount => ({ money: amount, fDate: new Date().toISOString().slice(0, 10), actionId: 16, accountId: account.id, accountToId: 0, typeId: category.id, note: '并发入口验证', images: [] })
  let before = await balance()
  for (let index = 0; index < 8; index++) await Promise.all([
    api.request('/flow/addFlow', { method: 'POST', payload: flow('0.01') }),
    api.request('/flow/addExternalFlow', { method: 'POST', payload: { requestId: randomUUID(), flow: flow('0.01') } }),
  ])
  assert.equal(await balance(), before - 16n)
  checks.push({ name: 'manual_and_shortcut_additions_preserve_all_16_cents', passed: true })

  const created = await api.request('/flow/addFlow', { method: 'POST', payload: flow('1.00') })
  before = await balance()
  await Promise.all([
    api.request(`/flow/updateFlow/${created.id}`, { method: 'PUT', payload: flow('2.00') }),
    api.request('/flow/addExternalFlow', { method: 'POST', payload: { requestId: randomUUID(), flow: flow('0.01') } }),
  ])
  assert.equal(await balance(), before - 101n)
  checks.push({ name: 'manual_edit_and_shortcut_addition_preserve_both_changes', passed: true })

  before = await balance()
  await Promise.all([
    api.request(`/flow/deleteFlow/${created.id}`, { method: 'DELETE' }),
    api.request('/flow/addExternalFlow', { method: 'POST', payload: { requestId: randomUUID(), flow: flow('0.01') } }),
  ])
  assert.equal(await balance(), before + 199n)
  checks.push({ name: 'manual_delete_and_shortcut_addition_preserve_both_changes', passed: true })
  const report = { checked_at: new Date().toISOString(), state: 'passed', fixture_only: true, checks }
  await writeFile(new URL('evidence/mixed-ingress-probe.json', root), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally { inhibitor.kill() }
