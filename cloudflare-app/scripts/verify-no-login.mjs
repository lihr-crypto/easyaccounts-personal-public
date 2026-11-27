// Anonymous requests only. Compare the ledger with the full pre-deploy backup; never posts financial data.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
const base='https://example.invalid'
const root=new URL('../',import.meta.url),run=promisify(execFile)
const baseline=JSON.parse(await readFile(new URL('../../evidence/cloudflare-backup-restore.private.json',import.meta.url),'utf8'))
assert.equal(baseline.state,'passed_real_cloud_export_and_isolated_local_restore')
assert.equal(baseline.database_id,'00000000-0000-0000-0000-000000000000')
const measurements=[]
async function call(path,{method='GET',body,status=200,headers={}}={}){
  const response=await fetch(base+'/api'+path,{method,headers:{...headers,...(body===undefined?{}:{'Content-Type':'application/json',Origin:base})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)})
  measurements.push({path,method,status:response.status,real_credentials_sent:false,invalid_token_fixture:!!headers.Authorization})
  assert.equal(response.status,status,path+' HTTP '+response.status)
  const result=await response.json()
  if(status===200)assert.equal(result.code,0,path)
  return result
}
const config=await fetch(base+'/config.js',{signal:AbortSignal.timeout(20000)})
assert.equal(config.status,200);assert.equal(config.headers.get('cache-control'),'no-store')
assert.match(await config.text(),/"loginRequired":false/)
const version=await call('/home/getVersion')
assert.equal(version.data.auth.enable,false)
for(const month of ['2026-10','2026-11','2026-12'])assert.equal((await call('/overview/'+month)).currency,'JPY')
await call('/options');await call('/drafts');await call('/flow/getFlowListMain/3/0/2026-10')
await call('/overview/2026-10',{headers:{Authorization:'expired-session-fixture'}})
await call('/auth/login',{method:'POST',body:{},status:405})
await call('/auth/register',{method:'POST',body:{},status:405})
// Cross-origin write rejection must still happen before any financial processing.
await call('/flow/addFlow',{method:'POST',headers:{Origin:'https://elsewhere.example'},status:403})
const tables=baseline.verified_tables
assert(tables.every(({table})=>/^[a-z_][a-z_0-9]*$/.test(table)))
const cli=fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js',root))
const raw=await run(process.execPath,[cli,'d1','execute','easyaccounts-personal-jpy','--remote','--json','--command',tables.map(({table})=>'SELECT * FROM '+table+';').join('\n')],{cwd:fileURLToPath(root),timeout:60000,maxBuffer:8*1024*1024})
const results=JSON.parse(raw.stdout);assert.equal(results.length,tables.length)
for(let index=0;index<tables.length;index++){
  const expected=tables[index],rows=results[index].results
  assert.equal(rows.length,expected.rows,expected.table+' 行数有变化')
  const digest=createHash('sha256').update(rows.map(row=>JSON.stringify(Object.keys(row).sort().map(key=>[key,row[key]]))).sort().join('\n')).digest('hex')
  assert.equal(digest,expected.sha256,expected.table+' 与发布前备份不同，请检查是否有并发操作')
}
const report={checked_at:new Date().toISOString(),state:'passed_real_cloud_no_login',url:base,anonymous_api_verified:true,expired_token_ignored:true,login_and_register_disabled:true,cross_origin_writes_blocked:true,financial_writes:0,all_predeploy_tables_unchanged:tables.map(({table,rows})=>({table,rows})),predeploy_backup:baseline.backup,measurements,browser_verified:false}
await writeFile(new URL('../../evidence/cloudflare-no-login-tests.private.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
await writeFile(new URL('../private/cloud-access.md',import.meta.url),`# 日元账本云端\n\n入口：${base}/m/budget\n\n当前版本无需登录，打开即可查看和修改账本。任何拿到链接的人都能访问账目，请按这个范围分享链接。\n\n在 iPhone Safari 打开入口，通过“分享 → 添加到主屏幕”，名称为“日元账本云端”。旧主屏幕图标仍指向 Mac，改用此新入口。云端和旧 Mac 账本没有自动双向同步；后续请固定在云端记账。\n\n原账号摘要和数据保留，免登录由 AUTH_MODE=none 明确控制；恢复登录需要改回部署配置并重新部署，不能通过公开页面修改。\n`,{mode:0o600})
console.log(JSON.stringify({state:report.state,anonymous_api_calls:measurements.length,predeploy_tables_unchanged:tables.length,financial_writes:0},null,2))
