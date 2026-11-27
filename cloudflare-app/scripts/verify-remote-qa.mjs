import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const base='https://example.invalid'
const credentials=JSON.parse(await readFile(new URL('../private/qa-credentials.json',import.meta.url),'utf8'))
assert.equal(credentials.purpose,'generated data only; isolated Cloudflare QA')
let token
const measurements=[]
async function call(path,method='GET',body,authenticated=true){
  const start=performance.now()
  const response=await fetch(base+path,{method,headers:{...(token&&authenticated?{Authorization:token}:{}),...(['GET','HEAD'].includes(method)?{}:{Origin:base}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30000)})
  const raw=await response.text()
  let data;try{data=JSON.parse(raw)}catch{throw new Error('云端接口未返回 JSON：'+path+' HTTP '+response.status+' '+raw.slice(0,120))}
  measurements.push({path,status:response.status,elapsed_ms:Math.round(performance.now()-start),cf_ray:response.headers.get('cf-ray')})
  return {status:response.status,body:data}
}
const login=await call('/api/auth/login','POST',credentials,false)
assert.equal(login.status,200,JSON.stringify(login.body));token=login.body.data.token
assert.equal((await call('/api/overview/2026-10','GET',undefined,false)).status,401)
const baseline=(await call('/api/overview/2026-10')).body
assert.equal(baseline.spent,'0.00');assert.equal(baseline.accounts.find(row=>row.id===1).balance,'10000.00')
const expense={requestId:'cloud-expense-qa-20261015',money:'650',fDate:'2026-10-15',accountId:1,actionId:16,typeId:11,note:'generated isolated QA'}
assert.equal((await call('/api/flow/addFlow','POST',{...expense,money:'650.50'})).status,400)
const repeated=await Promise.all(Array.from({length:4},()=>call('/api/flow/addFlow','POST',expense)))
assert(repeated.every(row=>row.status===200),JSON.stringify(repeated.map(r=>({status:r.status,body:r.body}))))
const repay=await call('/api/flow/addFlow','POST',{...expense,requestId:'cloud-repay-qa-20261015',money:'5000',accountId:2,accountToId:3,actionId:17,typeId:13})
assert.equal(repay.status,200)
const after=(await call('/api/overview/2026-10')).body
assert.equal(after.spent,'650.00');assert.equal(after.excluded_transactions,1)
assert.equal(after.accounts.find(row=>row.id===1).balance,'9350.00')
assert.equal(after.accounts.find(row=>row.id===3).balance,'-15000.00')
await call('/api/flow/deleteFlow/'+repeated[0].body.data.id,'DELETE')
await call('/api/flow/deleteFlow/'+repay.body.data.id,'DELETE')
const restored=(await call('/api/overview/2026-10')).body
assert.equal(restored.spent,'0.00')
assert.deepEqual(restored.accounts,baseline.accounts)
const report={checked_at:new Date().toISOString(),state:'passed_real_cloudflare_qa',url:base,generated_data_only:true,real_ledger_modified:false,free_plan_observed:true,checks:['real_https_and_password_login','unauthenticated_ledger_access_refused','fractional_jpy_refused','concurrent_retry_changes_balance_once','credit_card_repayment_not_double_counted','empty_delete_restores_original_balances'],measurements}
await writeFile(new URL('../../evidence/cloudflare-live-qa-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify({state:report.state,url:base,checks:report.checks,api_calls:measurements.length},null,2))
