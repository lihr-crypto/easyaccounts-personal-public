import { readFile, writeFile, chmod } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createEasyAccountsClient } from '../bridge/easyaccounts.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const env = Object.fromEntries((await readFile(join(root, '.env'), 'utf8')).split('\n').filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)]
}))
const api = createEasyAccountsClient({ baseUrl: `http://127.0.0.1:${env.TRIAL_PORT}/api`, username: env.TRIAL_USERNAME, password: env.TRIAL_PASSWORD })
const dockerEnv = { ...process.env, DOCKER_CONFIG: join(root, '.docker'), DOCKER_HOST: `unix://${process.env.HOME}/.colima/easyaccounts/docker.sock` }
const inhibitor = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); inhibitor.unref()
process.on('exit', () => inhibitor.kill())
const flowCount = async () => Number((await promisify(execFile)('/usr/bin/python3', ['-c', 'import sys; sys.path.insert(0,"scripts"); from backup_common import sql; print(sql("easyaccounts-trial-db-1","SELECT COUNT(*) FROM flow;"))'], {cwd:root,env:dockerEnv})).stdout.trim())
const state = async () => ({ accounts: (await api.request('/account/getAccount')).map(item => ({ id: item.id, money: item.money, exemptMoney: item.exemptMoney, accountType: item.accountType })).sort((a,b) => a.id - b.id), flowCount: await flowCount() })
const snapshot = join(root, 'evidence/pre-bridge-state.private.json')
const resuming=process.argv.includes('--resume')
const before = resuming ? JSON.parse(await readFile(snapshot,'utf8')) : await state()
if(!Array.isArray(before.accounts) || !Number.isSafeInteger(before.flowCount)) throw new Error('Invalid pre-deployment state')
if(!resuming) {
  await writeFile(snapshot, JSON.stringify(before, null, 2)); await chmod(snapshot, 0o600)
  await promisify(execFile)('/usr/bin/python3', ['scripts/backup-full.py'], {cwd:root,env:dockerEnv})
}
const backupStatus=JSON.parse(await readFile(join(root,'data/bridge/backup-status.json'),'utf8'))
const backup=backupStatus.archive
if (!/^easyaccounts-full-[\w-]+\.tar\.gz$/.test(backup)) throw new Error('Unexpected backup filename')
await readFile(join(root,'backups',backup))
console.log(`Pre-deployment complete backup created; preserved ${before.accounts.length} accounts.`)
await promisify(execFile)('docker-compose', ['--env-file', '.env', '-f', 'compose.yaml', 'up', '-d', '--no-build', 'server', 'bridge', 'web'], { cwd: root, env: dockerEnv })
// nginx reads its mounted configuration on startup; a changed bind file alone does not reload it.
await promisify(execFile)('docker-compose', ['--env-file', '.env', '-f', 'compose.yaml', 'up', '-d', '--no-build', '--no-deps', '--force-recreate', 'web'], { cwd: root, env: dockerEnv })
const deadline = Date.now() + 180_000
let after
while (Date.now() < deadline) {
  try { after = await state(); break } catch { await new Promise(resolve => setTimeout(resolve, 2000)) }
}
if (!after || JSON.stringify(after) !== JSON.stringify(before)) throw new Error('Post-deployment account verification needs attention; backup preserved.')
const healthResponse = await fetch(`http://127.0.0.1:${env.TRIAL_PORT}/shortcut/api/health`)
const health = await healthResponse.json()
if (!health.ok) throw new Error('Bridge did not become ready')
const report = { checked_at: new Date().toISOString(), state: 'passed', existing_accounts_preserved: before.accounts.length, existing_flows_preserved: before.flowCount, backup, backup_format:'complete_snapshot', bridge_available: true, real_recognition_configured: health.recognition_ready, ledger_test_entries_added: 0 }
await writeFile(join(root, 'evidence/bridge-deployment.json'), JSON.stringify(report, null, 2) + '\n')
let ip = ''
for (const name of ['en0','en1']) {
  try { ip = (await promisify(execFile)('/usr/sbin/ipconfig', ['getifaddr', name])).stdout.trim(); if (ip) break } catch {}
}
const access = `# 我的账本与截图记账入口\n\n- Mac：http://localhost:${env.TRIAL_PORT}/\n- iPhone（与 Mac 同一局域网）：http://${ip}:${env.TRIAL_PORT}/\n- 新总览：http://${ip}:${env.TRIAL_PORT}/shortcut/home\n- 连接码：\`${env.MOBILE_TOKEN}\`\n- 快捷指令下载：http://${ip}:${env.TRIAL_PORT}/shortcut/install.shortcut\n\n快捷指令安装时填写 EasyAccounts 首页地址 http://${ip}:${env.TRIAL_PORT}/ 和上面的连接码。真实识别尚未配置时，可先在网页体验示例草稿。\n`
await writeFile(join(root, 'evidence/shortcut-access.md'), access)
await chmod(join(root, 'evidence/shortcut-access.md'), 0o600)
console.log(JSON.stringify(report, null, 2))
inhibitor.kill()
