// Synthetic financial writes are restricted to the owned disposable QA stage.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const owner=JSON.parse(await readFile(new URL('../private/v7-qa-ownership.json',import.meta.url)))
assert.equal(owner.created_for,'generated v7 QA only');assert.equal(owner.database_id,'00000000-0000-0000-0000-000000000000')
const base='https://example.invalid'
const health=await(await fetch(base+'/health')).json();assert.equal(health.stage,'qa');assert.equal(health.release,'v7-annual-only-projects')
const calls=[]
async function call(path,method='GET',body){
 const response=await fetch(base+'/api'+path,{method,headers:{Origin:base,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)})
 const result=await response.json();calls.push({path,method,status:response.status});assert.equal(response.status,200,JSON.stringify(result));return result
}
const initial=await call('/overview/2026-10'),before=initial.budget.settings
const options=await call('/quick/options?month=2026-10')
assert.equal(options.expense_categories.length,12)
assert.deepEqual(options.expense_categories.filter(row=>row.budgetPeriod==='year').map(row=>row.id).sort((a,b)=>a-b),owner.annual_only_ids)
assert.equal(initial.budget.categories.length,8);assert.equal(initial.budget.total.limit,'17000.00')
const unset=await call('/budget-projects/102?month=2026-10');assert.equal(unset.period,'year');assert.equal(unset.limit,null);assert.deepEqual(unset.months,[])
await call('/annual-budgets/2026','POST',{revision:0,categories:owner.annual_only_ids.map(category_id=>({category_id,limit:'12000'}))})
for(const [index,typeId,date,money] of [[1,owner.food_id,'2026-10-15','650'],[2,102,'2026-10-15','100'],[3,102,'2026-01-15','250']])await call('/quick/flows','POST',{requestId:'v7-qa-fixture-'+index,typeId,fDate:date,money,direction:'expense',note:'generated v7 QA'})
const overview=await call('/overview/2026-10')
assert.equal(overview.spent,'750.00');assert.equal(overview.budget.total.spent,'650.00');assert.equal(overview.budget.total.remaining,'16350.00')
assert(!overview.budget.categories.some(row=>owner.annual_only_ids.includes(row.id)))
assert.deepEqual(overview.budget.settings,before)
for(const id of owner.annual_only_ids){
 const detail=await call('/budget-projects/'+id+'?month=2026-10');assert.equal(detail.period,'year');assert.equal(detail.month,null);assert.deepEqual(detail.months,[]);assert.equal(detail.remaining,id===102?'11650.00':'12000.00')
}
const annual=await call('/annual-budgets/2026');assert.equal(annual.categories.find(row=>row.id===102).spent,'350.00')
const report={checked_at:new Date().toISOString(),state:'passed_real_cloud_v7_annual_only',generated_financial_data_only:true,personal_ledger_writes:0,checks:['four_ids_have_durable_annual_policy','eight_monthly_budget_projects','monthly_expense_report_still_includes_annual_projects','monthly_budget_remaining_excludes_annual_projects','old_monthly_settings_and_notes_unchanged','missing_annual_cap_not_inferred','annual_remaining_includes_january_and_october','old_month_link_resolves_to_year_without_month_breakdown'],calls}
await writeFile(new URL('../../evidence/cloudflare-v7-live-qa-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({state:report.state,api_calls:calls.length,personal_ledger_writes:0}))
