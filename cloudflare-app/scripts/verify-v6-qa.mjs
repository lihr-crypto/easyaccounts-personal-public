// Writes generated records only to this run's owned, disposable QA database.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const base='https://example.invalid'
const owner=JSON.parse(await readFile(new URL('../private/v6-qa-ownership.json',import.meta.url)))
const config=JSON.parse(await readFile(new URL('../private/wrangler-qa-v6.jsonc',import.meta.url)))
assert.equal(owner.created_for,'generated v6 QA only');assert.equal(config.d1_databases[0].database_id,owner.database_id)
assert.notEqual(owner.database_id,'00000000-0000-0000-0000-000000000000')
const health=await(await fetch(base+'/health')).json();assert.equal(health.stage,'qa');assert.equal(health.release,'v6-category-calendar')
const calls=[]
async function call(path,method='GET',body,status=200){
 const response=await fetch(base+'/api'+path,{method,headers:{Origin:base,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)})
 const result=await response.json();calls.push({path,method,status:response.status});assert.equal(response.status,status,path+' '+JSON.stringify(result));return result
}
const initial=await call('/quick/options?month=2026-10');assert.equal(initial.expense_categories.length,12)
const originalMonthly=(await call('/overview/2026-10')).budget.settings
const expenseBody={requestId:'qa-v6-expense-'+crypto.randomUUID(),direction:'expense',name:'QA摄影',icon:'circle'}
const created=await Promise.all(Array.from({length:3},()=>call('/quick/categories','POST',expenseBody)))
assert(created.every(row=>row.category.id===created[0].category.id));const expense=created[0].category
const income=(await call('/quick/categories','POST',{requestId:'qa-v6-income-'+crypto.randomUUID(),direction:'income',name:'QA副业',icon:'income'})).category
const options=await call('/quick/options?month=2026-10');assert.equal(options.expense_categories.length,13);assert.equal(options.income_categories.length,2)
const items=[...options.expense_categories].reverse().map(({id,revision})=>({id,revision}))
const ordered=await call('/quick/categories/order','PUT',{direction:'expense',items})
assert.deepEqual(ordered.categories.map(row=>row.id),items.map(row=>row.id))
await call('/quick/categories/order','PUT',{direction:'expense',items},409)
assert.deepEqual((await call('/quick/options')).expense_categories,ordered.categories,'过期排序不能留下部分修改')
const restored=await call('/quick/categories/order','PUT',{direction:'expense',items:[...ordered.categories].reverse().map(({id,revision})=>({id,revision}))})
const newExpense=restored.categories.find(row=>row.id===expense.id)
const incomeOrder=await call('/quick/categories/order','PUT',{direction:'income',items:[...options.income_categories].reverse().map(({id,revision})=>({id,revision}))})
await call('/quick/flows','POST',{requestId:'qa-v6-flow-'+crypto.randomUUID(),typeId:11,money:'650',fDate:'2026-10-16',direction:'expense',note:'generated QA record'})
await call('/annual-budgets/2026','POST',{revision:0,categories:[{category_id:11,limit:'12000'},{category_id:12,limit:'12000'}]})
const before=await call('/assets?year=2026')
await call('/quick/categories/'+expense.id,'DELETE',{revision:newExpense.revision})
await call('/quick/categories/'+income.id,'DELETE',{revision:incomeOrder.categories.find(row=>row.id===income.id).revision})
assert.deepEqual(await call('/assets?year=2026'),before,'分类增删不应改变财务汇总或快照')
assert.deepEqual((await call('/overview/2026-10')).budget.settings,originalMonthly)
assert.equal((await call('/budget-projects/11?month=2026-10')).remaining,'9350.00')
assert.equal((await call('/budget-projects/11?year=2026')).remaining,'11350.00')
const report={checked_at:new Date().toISOString(),state:'passed_real_cloud_v6_category_api',generated_data_only:true,personal_ledger_writes:0,checks:['income_expense_add','parallel_create_idempotency','whole_list_order_persisted','stale_order_no_partial_changes','income_order','soft_delete_preserves_assets_snapshots_and_monthly_plan','month_and_year_remaining'],calls}
await writeFile(new URL('../../evidence/cloudflare-v6-live-qa-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({state:report.state,api_calls:calls.length,personal_ledger_writes:0}))
