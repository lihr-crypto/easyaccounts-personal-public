import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { spawnSync, spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const env = Object.fromEntries((await readFile(join(root, '.qa/.env'), 'utf8')).trim().split('\n').map(line => line.split('=')))
const owner = JSON.parse(await readFile(join(root, '.qa/owner.json'), 'utf8'))
assert.equal(env.QA_PROJECT, owner.project)
assert.match(owner.project, /^ea-shortcut-qa-[a-f0-9]{6}$/)
const origin = `http://127.0.0.1:${env.TRIAL_PORT}`
const dockerEnv = { ...process.env, DOCKER_HOST: `unix://${process.env.HOME}/.colima/easyaccounts/docker.sock`, DOCKER_CONFIG: join(root, '.docker') }
const container = `${owner.project}-db-1`
let auth = ''
const checks = []
const report = { project: owner.project, environment: 'isolated EasyAccounts/MySQL containers, generated accounts, demo drafts, no real model calls', checks }
const inhibitor = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' })
inhibitor.unref()
function sql(query) {
  const actual = spawnSync('docker', ['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', container], { env: dockerEnv, encoding: 'utf8' })
  assert.equal(actual.stdout.trim(), owner.project)
  const result = spawnSync('docker', ['exec', '-i', container, 'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N -B yd_jz'], { env: dockerEnv, input: query, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
async function raw(path, method = 'GET', body, bridge = false, authenticated = true) {
  const response = await fetch(origin + (bridge ? '/shortcut/api' : '/api') + path, {
    method, headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: bridge ? `Bearer ${env.MOBILE_TOKEN}` : auth } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000),
  })
  return { status: response.status, body: await response.json() }
}
async function ea(path, method, body) {
  const result = await raw(path, method, body)
  assert.equal(result.body.code, 0, `${path}: ${JSON.stringify(result.body)}`)
  return result.body.data
}
async function bridge(path, method, body) {
  const result = await raw(path, method, body, true)
  assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.body)}`)
  assert.equal(result.body.ok, true)
  return result.body
}
async function ready() {
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    try {
      let result = await raw('/auth/login', 'POST', { username: env.TRIAL_USERNAME, password: createHash('md5').update(env.TRIAL_PASSWORD).digest('hex') }, false, false)
      if (result.body.code === 418) result = await raw('/auth/register', 'POST', { username: env.TRIAL_USERNAME, password: createHash('md5').update(env.TRIAL_PASSWORD).digest('hex') }, false, false)
      if (result.body.code === 0) { auth = result.body.data.token; return }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
  throw new Error('QA backend did not become ready')
}
const check = (name, details = null) => { checks.push({ name, passed: true, details }); console.log(`PASS ${name}`) }
const accountMoney = async id => Number((await ea(`/account/getAccount/${id}`)).money)
const count = () => Number(sql('SELECT COUNT(*) FROM flow;'))

try {
  await ready()
  await ea('/system/config/auth', 'PUT', { loginEnable: true, singleLogin: false, tokenExpiredMinutes: 1440 })
  const resuming = count() === 7
  assert.ok(count() === 0 || resuming, 'Refusing to use an unrecognized QA ledger')
  const accounts = [ ['QA现金', '1000', 0], ['QA银行卡', '10000', 0], ['QA信用卡', '-500', 1] ]
  if (!resuming) for (const [name, money, accountType] of accounts) await ea('/account/addAccount', 'POST', { name, money, accountType, exemptMoney: '0', note: '仅供本次集成验证', card: '' })
  const accountList = await ea('/account/getAccount')
  const cash = accountList.find(item => item.name === 'QA现金').id
  const bank = accountList.find(item => item.name === 'QA银行卡').id
  const credit = accountList.find(item => item.name === 'QA信用卡').id
  const actions = Object.fromEntries((await ea('/action/getAction')).map(item => [item.hname, item.id]))
  if (!resuming) for (const [tname, actionId] of [['QA餐饮', actions['支出']], ['QA工资', actions['收入']], ['QA转账', actions['内部转账']]]) await ea('/type/addType', 'POST', { tname, actionId, parent: -1, archive: false, analysisDisable: false })
  const opts = await bridge('/options')
  const expenseCategory = opts.categories.find(item => item.name === 'QA餐饮').id
  const incomeCategory = opts.categories.find(item => item.name === 'QA工资').id
  const transferCategory = opts.categories.find(item => item.name === 'QA转账').id
  const draft = () => bridge('/recognize', 'POST', { demo: true })
  const payload = id => ({ draft_id: id, confirmed: true, merchant: '集成验证', amount: '10.00', date: new Date().toISOString().slice(0, 10), type: 'expense', currency: 'CNY', account_id: cash, category_id: expenseCategory, note: '' })

  let expense, saved, entry
  if (!resuming) {
  assert.equal((await raw('/options', 'GET', null, true, false)).status, 401)
  check('mobile_authentication_required')
  const cancelled = await draft()
  assert.equal(count(), 0)
  await bridge(`/drafts/${cancelled.draft_id}`, 'DELETE')
  assert.equal((await raw('/transactions', 'POST', payload(cancelled.draft_id), true)).status, 409)
  assert.equal(count(), 0)
  assert.equal(await accountMoney(cash), 1000)
  check('recognition_and_cancellation_do_not_write')

  expense = await draft()
  entry = payload(expense.draft_id)
  saved = await bridge('/transactions', 'POST', entry)
  assert.equal(saved.duplicate, false)
  assert.equal(await accountMoney(cash), 990)
  const duplicate = await bridge('/transactions', 'POST', entry)
  assert.equal(duplicate.duplicate, true)
  assert.equal(count(), 1)
  assert.equal(await accountMoney(cash), 990)
  assert.equal((await raw('/transactions', 'POST', { ...entry, amount: '11.00' }, true)).status, 409)
  check('same_draft_retry_and_payload_conflict', { flow_id: saved.flow_id, balance: 990 })

  const race = await draft()
  const raceResults = await Promise.all(Array.from({ length: 6 }, () => bridge('/transactions', 'POST', payload(race.draft_id))))
  assert.equal(new Set(raceResults.map(item => item.flow_id)).size, 1)
  assert.equal(count(), 2)
  assert.equal(await accountMoney(cash), 980)
  check('concurrent_same_draft_changes_balance_once')

  const independent = await Promise.all(Array.from({ length: 4 }, () => draft()))
  await Promise.all(independent.map(item => bridge('/transactions', 'POST', { ...payload(item.draft_id), amount: '1.25' })))
  assert.equal(await accountMoney(cash), 975)
  assert.equal(count(), 6)
  check('concurrent_distinct_drafts_keep_all_balance_changes')

  const incoming = await draft()
  await bridge('/transactions', 'POST', { ...payload(incoming.draft_id), type: 'income', amount: '100.00', account_id: bank, category_id: incomeCategory })
  assert.equal(await accountMoney(bank), 10100)
  } else {
    assert.equal(accountList.length, 3)
    assert.equal(await accountMoney(cash), 975)
    assert.equal(await accountMoney(bank), 10100)
    assert.equal(await accountMoney(credit), -500)
    assert.equal(Number(sql("SELECT COUNT(*) FROM flow WHERE note<>'集成验证';")), 0)
    const previous = JSON.parse(await readFile(join(root, 'evidence/bridge-integration-tests.json'), 'utf8'))
    assert.equal(previous.state, 'failed')
    assert.equal(previous.checks.length, 5)
    checks.push(...previous.checks)
    report.resumed_from = previous.checked_at
    const id = sql('SELECT request_id FROM shortcut_request ORDER BY flow_id LIMIT 1;')
    expense = { draft_id: id }
    const flowId = Number(sql('SELECT MIN(id) FROM flow;'))
    saved = { flow_id: flowId }
    entry = payload(id)
    const incomeId = sql(`SELECT r.request_id FROM shortcut_request r JOIN flow f ON f.id=r.flow_id WHERE f.action_id=${actions['收入']};`)
    assert.equal((await bridge('/transactions', 'POST', { draft_id: incomeId, confirmed: true, retry: true })).duplicate, true)
    assert.equal(await accountMoney(bank), 10100)
    check('committed_income_retry_after_client_timeout')
  }
  const repayment = await draft()
  await bridge('/transactions', 'POST', { ...payload(repayment.draft_id), type: 'transfer', amount: '200.00', account_id: bank, account_to_id: credit, category_id: transferCategory })
  assert.equal(await accountMoney(bank), 9900)
  assert.equal(await accountMoney(credit), -300)
  check('income_and_credit_card_repayment', { bank: 9900, credit: -300 })

  const rejected = await draft()
  const rejectPayload = { ...payload(rejected.draft_id), merchant: 'QA强制回滚', amount: '7.77' }
  sql("DELIMITER $$\nCREATE TRIGGER qa_reject_flow BEFORE INSERT ON flow FOR EACH ROW BEGIN IF NEW.note='QA强制回滚' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='QA rollback probe'; END IF; END$$\nDELIMITER ;\n")
  try {
    const failure = await raw('/transactions', 'POST', rejectPayload, true)
    assert.equal(failure.status, 503)
    assert.equal(await accountMoney(cash), 975)
    assert.equal(Number(sql(`SELECT COUNT(*) FROM shortcut_request WHERE request_id='${rejected.draft_id}';`)), 0)
    check('insert_failure_rolls_back_balance_and_submission_key')
  } finally { sql('DROP TRIGGER IF EXISTS qa_reject_flow;') }
  const recovered = await bridge('/transactions', 'POST', { draft_id: rejected.draft_id, confirmed: true, retry: true })
  assert.equal(recovered.duplicate, false)
  assert.equal(await accountMoney(cash), 967.23)
  check('failed_transaction_can_retry_same_draft')

  await ea(`/flow/deleteFlow/${saved.flow_id}`, 'DELETE')
  const deletedRetry = await bridge('/transactions', 'POST', { draft_id: expense.draft_id, confirmed: true, retry: true })
  assert.equal(deletedRetry.deleted, true)
  assert.equal(await accountMoney(cash), 977.23)
  check('deleted_flow_is_not_recreated_by_replay')

  const unique = randomUUID()
  const direct = { requestId: unique, flow: { money: '2.00', fDate: entry.date, actionId: actions['支出'], accountId: cash, accountToId: 0, typeId: expenseCategory, note: '直接接口验证', images: [] } }
  const directFirst = await ea('/flow/addExternalFlow', 'POST', direct)
  const directRetry = await ea('/flow/addExternalFlow', 'POST', direct)
  assert.equal(directFirst.flowId, directRetry.flowId)
  assert.equal(directRetry.duplicate, true)
  assert.equal((await raw('/flow/addExternalFlow', 'POST', { ...direct, flow: { ...direct.flow, money: '3.00' } })).status, 409)
  check('backend_ingress_is_independently_idempotent')

  await promisify(execFile)('bash', [join(root, 'scripts/bridge-qa.sh'), 'restart'], { cwd: root })
  await ready()
  let resumed
  for (let attempt = 0; attempt < 30; attempt++) {
    try { resumed = await bridge('/transactions', 'POST', { draft_id: rejected.draft_id, confirmed: true, retry: true }); break } catch { await new Promise(resolve => setTimeout(resolve, 2000)) }
  }
  assert.equal(resumed?.duplicate, true)
  assert.equal(await accountMoney(cash), 975.23)
  check('backend_and_bridge_restart_preserve_deduplication')
  report.final_balances = { cash: await accountMoney(cash), bank: await accountMoney(bank), credit: await accountMoney(credit) }
  report.final_flow_count = count()
  report.state = 'passed'
} catch (error) {
  report.state = 'failed'
  report.error = error.message
  process.exitCode = 1
} finally {
  inhibitor.kill()
  report.checked_at = new Date().toISOString()
  await writeFile(join(root, 'evidence/bridge-integration-tests.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
