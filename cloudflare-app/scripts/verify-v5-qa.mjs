// Mutates ONLY the owned generated-data QA worker; never accepts a personal URL.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const base='https://example.invalid'
const owner=JSON.parse(await readFile(new URL('../private/v5-qa-ownership.json',import.meta.url),'utf8'))
const config=JSON.parse(await readFile(new URL('../private/wrangler-qa-v5.jsonc',import.meta.url),'utf8'))
assert.equal(owner.created_for,'generated v5 QA only');assert.equal(config.d1_databases[0].database_id,owner.database_id)
assert.notEqual(owner.database_id,'00000000-0000-0000-0000-000000000000')
const health=await(await fetch(base+'/health')).json();assert.equal(health.stage,'qa');assert.equal(health.release,'v5-projects')
const calls=[]
async function call(path,method='GET',body,status=200){
 const r=await fetch(base+'/api'+path,{method,headers:{...(['GET','HEAD'].includes(method)?{}:{Origin:base}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)})
 calls.push({path,method,status:r.status});const data=await r.json();assert.equal(r.status,status,path+' '+JSON.stringify(data));return data
}
const options=await call('/quick/options?month='+owner.month)
assert.equal(options.expense_categories.length,12);assert.equal(options.income_categories.length,1);assert.equal(options.accounts,undefined)
const before=(await call('/overview/'+owner.month)).budget.settings
const missing=await call('/annual-budgets/2026');assert.equal(missing.complete,false);assert.equal(missing.total.limit,null)
const payload={requestId:'qa-v5-api-'+crypto.randomUUID(),money:'650',fDate:owner.month+'-15',typeId:11,note:'generated isolated acceptance',direction:'expense'}
await call('/quick/flows','POST',{...payload,money:'650.5'},400)
await call('/quick/flows','POST',{...payload,typeId:32},400)
const saved=await Promise.all(Array.from({length:4},()=>call('/quick/flows','POST',payload)))
const id=saved[0].data.id;assert(saved.every(row=>row.data.id===id))
assert.equal((await call('/assets?year=2026')).net_assets,'189350.00')
const monthly=await call('/budget-projects/11?month='+owner.month);assert.equal(monthly.remaining,'9350.00')
await call('/quick/flows/'+id,'PUT',{...payload,money:'750',revision:1})
await call('/quick/flows/'+id,'PUT',{...payload,money:'800',revision:1},409)
await call('/quick/flows','POST',payload)
assert.equal((await call('/assets?year=2026')).net_assets,'189250.00')
const first=await call('/annual-budgets/2026','POST',{revision:missing.revision,categories:[{category_id:11,limit:'12000'},{category_id:19,limit:'0'}]})
const partial=await call('/annual-budgets/2026');assert.equal(partial.complete,false);assert.equal(partial.configured_count,2);assert.equal(partial.total.limit,null)
assert.equal((await call('/budget-projects/11?year=2026')).remaining,'11250.00')
const categories=options.expense_categories.map(row=>({category_id:row.id,limit:row.id===19?'0':'12000'}))
const full=await call('/annual-budgets/2026','POST',{revision:first.revision,categories})
const overview=await call('/annual-budgets/2026');assert.equal(overview.complete,true);assert.equal(overview.total.limit,'132000.00');assert.equal(overview.total.remaining,'131250.00')
assert.equal((await call('/screen/getFlowByScreen','POST',{startDate:'2026-01-01',endDate:'2026-12-31',types:[11]})).data.flows.length,1)
await call('/flow/deleteFlow/'+id,'DELETE')
assert.equal((await call('/assets?year=2026')).net_assets,'190000.00')
await call('/annual-budgets/2026','POST',{revision:full.revision,categories:[]})
const project=options.expense_categories.find(row=>row.id===11)
const renamed=await call('/quick/categories/11','PUT',{revision:project.revision,name:'QA餐饮',icon:'shopping'})
assert.equal(renamed.category.id,11)
await call('/quick/categories/11','PUT',{revision:project.revision,name:'过期编辑',icon:'card'},409)
await call('/quick/categories/11','PUT',{revision:renamed.category.revision,name:'买菜 / 外食',icon:'shopping'})
assert.deepEqual((await call('/overview/'+owner.month)).budget.settings,before,'年度保存和分类改名不得改月度计划')
const report={checked_at:new Date().toISOString(),state:'passed_real_cloud_v5_qa',url:base,generated_data_only:true,personal_ledger_writes:0,checks:['twelve_cards_and_implicit_account','whole_yen_and_no_transfer','concurrent_retry_once','edit_preserves_balances_and_rejects_stale','month_category_remaining','annual_unset_partial_zero_complete','annual_category_flow_filter','category_name_icon_cas','assets_snapshot_and_delete_restore','monthly_plan_allocations_and_notes_unchanged'],calls}
await writeFile(new URL('../../evidence/cloudflare-v5-live-qa-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify({state:report.state,api_calls:calls.length,personal_ledger_writes:0},null,2))
