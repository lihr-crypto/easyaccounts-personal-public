// Writes only generated data in this release's owned disposable QA database.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const owner=JSON.parse(await readFile(new URL('../private/v10-qa-ownership.json',import.meta.url)))
assert.equal(owner.created_for,'generated v10 QA only');assert.equal(owner.database_id,'00000000-0000-0000-0000-000000000000')
const base='https://example.invalid'
const health=await(await fetch(base+'/health')).json();assert.equal(health.stage,'qa');assert.equal(health.release,'v10-inline-flow-editors')
const calls=[]
async function call(path,method='GET',body){
 const response=await fetch(base+'/api'+path,{method,headers:{Origin:base,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)})
 const result=await response.json();calls.push({path,method,status:response.status});assert.equal(response.status,200,JSON.stringify(result));return result
}
const options=await call('/quick/options?month=2026-10');assert.equal(options.expense_categories.length,12)
await call('/annual-budgets/2026','POST',{revision:0,categories:[105,102,103,104,122,112].map(category_id=>({category_id,limit:category_id===112?'0':'12000',note:'generated note '+category_id})),source_note:'generated v10 QA source'})
const ids=[]
for(const [index,typeId,date,money] of [[1,105,'2026-10-15','650'],[2,105,'2026-01-15','200'],[3,102,'2026-10-15','100'],...Array.from({length:12},(_,i)=>[i+4,105,'2026-10-'+String(i+2).padStart(2,'0'),String(i+10)])]){
 const result=await call('/quick/flows','POST',{requestId:'v10-qa-fixture-'+index,typeId,fDate:date,money,direction:'expense',note:'generated v10 QA'});ids.push(result.data?.id??result.id)
}
const income=await call('/quick/flows','POST',{requestId:'v10-qa-fixture-income',typeId:131,fDate:'2026-10-16',money:'1000',direction:'income',note:'generated v10 QA income'});ids.push(income.data?.id??income.id)
const monthly=await call('/budget-projects/105?month=2026-10');assert.equal(monthly.transactions.length,13)
const annual=await call('/budget-projects/105?year=2026');assert.equal(annual.months.length,12)
const only=await call('/budget-projects/102?month=2026-10');assert.equal(only.period,'year');assert.deepEqual(only.months,[])
const report={checked_at:new Date().toISOString(),state:'passed_generated_v10_cloud_fixtures',generated_financial_data_only:true,personal_ledger_writes:0,flow_ids:ids,calls}
await writeFile(new URL('../../evidence/cloudflare-v10-live-qa-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({state:report.state,api_calls:calls.length,monthly_transactions:monthly.transactions.length}))
