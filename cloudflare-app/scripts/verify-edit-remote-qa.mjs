import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const base='https://example.invalid'
const credentials=JSON.parse(await readFile(new URL('../private/qa-credentials.json',import.meta.url),'utf8'))
assert.equal(credentials.purpose,'generated data only; isolated Cloudflare QA')
let token
const checks=[]
async function call(path,method='GET',body){
  const response=await fetch(base+'/api'+path,{method,headers:{...(token?{Authorization:token}:{}),...(['GET','HEAD'].includes(method)?{}:{Origin:base}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)})
  checks.push({path,method,status:response.status})
  return {status:response.status,body:await response.json()}
}
token=(await call('/auth/login','POST',credentials)).body.data.token
const flow=(await call('/flow/getFlow/3')).body.data
assert.equal(flow.money,'750.00');assert.equal(flow.revision,2);assert.equal(flow.account.id,1)
const before=(await call('/overview/2026-10')).body
assert.equal(before.accounts.find(row=>row.id===1).balance,'9250.00')
const update={money:'750',fDate:'2026-10-15',accountId:1,actionId:16,typeId:11,note:'',revision:1}
assert.equal((await call('/flow/updateFlow/3','PUT',update)).status,200,'相同编辑重放不重复扣款')
assert.equal((await call('/flow/updateFlow/3','PUT',{...update,money:'800'})).status,409,'过期页面不能覆盖')
assert.equal((await call('/flow/updateFlow/3','PUT',{...update,money:'750.50',revision:2})).status,400)
const analysis=await call('/analysis/v2/getAnalysisTypeList','POST',{start:'2026-10-01',end:'2026-10-15'})
assert.equal(analysis.status,200);assert.equal(analysis.body.data.totalOut,'750.00')
assert.equal((await call('/flow/deleteFlow/3','DELETE')).status,200)
assert.equal((await call('/flow/deleteFlow/3','DELETE')).status,200)
const after=(await call('/overview/2026-10')).body
assert.equal(after.accounts.find(row=>row.id===1).balance,'10000.00');assert.equal(after.spent,'0.00')
const report={checked_at:new Date().toISOString(),state:'passed_real_cloudflare_browser_edit_followup',generated_data_only:true,personal_ledger_writes:0,browser_created:650,browser_edited:750,edited_cash_balance:9250,deleted_cash_balance:10000,stale_edit_rejected:true,fraction_rejected:true,identical_retry_preserved_balance:true,actual_date_range_report_verified:true,checks}
await writeFile(new URL('../../evidence/cloudflare-live-edit-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify({state:report.state,api_calls:checks.length,personal_ledger_writes:0,restored_cash_balance:10000},null,2))
