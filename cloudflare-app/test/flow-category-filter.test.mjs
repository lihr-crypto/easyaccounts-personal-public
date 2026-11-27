import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {fileURLToPath} from 'node:url'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {getProjectChoices} from '../src/projects.mjs'

const bundled=await build({entryPoints:[fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'})

async function fixture(t){
  const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'flow-category-filter'},bindings:{AUTH_MODE:'none'}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB')
  await db.exec(executableSchema(await schemaSql()))
  await db.exec("INSERT INTO accounts(id,name,money,account_type) VALUES(1,'现金',10000,0),(2,'银行',200000,0);\nINSERT INTO actions(id,name,handle,exempt,exempt_mode) VALUES(15,'收入',0,0,0),(16,'支出',1,0,0),(18,'豁免收入',0,1,0);\nINSERT INTO categories(id,name,action_id,parent) VALUES (10,'日常支出',16,-1),(11,'当前支出',NULL,10),(12,'备用支出',NULL,10),(20,'当前收入',15,-1),(30,'豁免收入',18,-1),(40,'归档分组',16,-1),(41,'归档分组叶子',NULL,40);")
  const call=async(path,method='GET',body)=>{
    const response=await mf.dispatchFetch('https://flow-filter.local/api'+path,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})})
    return {status:response.status,body:await response.json()}
  }
  return {db,call}
}

const quickFlow=(requestId,typeId,fDate,money,direction='expense')=>({requestId,typeId,fDate,money,direction,note:''})

test('快捷选项可显式包含归档收支分类，流水分类筛选保留历史并遵守日期边界',async t=>{
  const {db,call}=await fixture(t)
  const createdExpense=await call('/quick/categories','POST',{direction:'expense',name:'动态支出',icon:'circle',requestId:'dynamic-expense-1'})
  const createdIncome=await call('/quick/categories','POST',{direction:'income',name:'动态收入',icon:'income',requestId:'dynamic-income-1'})
  assert.equal(createdExpense.status,200,JSON.stringify(createdExpense.body))
  assert.equal(createdIncome.status,200,JSON.stringify(createdIncome.body))
  const archivedExpenseId=createdExpense.body.category.id,archivedIncomeId=createdIncome.body.category.id
  const initial=await call('/quick/options?month=2026-10')
  assert.equal(initial.status,200)
  assert(initial.body.expense_categories.some(row=>row.id===archivedExpenseId))
  assert(initial.body.income_categories.some(row=>row.id===archivedIncomeId))

  const saved=[]
  for(const [id,typeId,date,money,direction] of [
    ['current-expense-20261031',11,'2026-10-31','100','expense'],
    ['archived-expense-20261031',archivedExpenseId,'2026-10-31','700','expense'],
    ['archived-income-20261031',archivedIncomeId,'2026-10-31','900','income'],
    ['archived-expense-20260930',archivedExpenseId,'2026-09-30','80','expense'],
    ['archived-expense-20261101',archivedExpenseId,'2026-11-01','90','expense'],
    ['current-income-20261031',20,'2026-10-31','600','income'],
  ]){
    const response=await call('/quick/flows','POST',quickFlow(id,typeId,date,money,direction))
    assert.equal(response.status,200,JSON.stringify(response.body))
    saved.push(response.body.data.id)
  }
  const exempt=await call('/flow/addFlow','POST',{requestId:'exempt-income-20261031',money:'50',fDate:'2026-10-31',accountId:1,actionId:18,typeId:30,note:''})
  assert.equal(exempt.status,200,JSON.stringify(exempt.body))
  const exemptId=exempt.body.data.id

  const archivedExpense=await call('/quick/categories/'+archivedExpenseId,'DELETE',{revision:createdExpense.body.category.revision})
  const archivedIncome=await call('/quick/categories/'+archivedIncomeId,'DELETE',{revision:createdIncome.body.category.revision})
  assert.equal(archivedExpense.status,200,JSON.stringify(archivedExpense.body))
  assert.equal(archivedIncome.status,200,JSON.stringify(archivedIncome.body))
  await db.prepare('UPDATE categories SET archived=1 WHERE id=40').run()

  const before={
    categories:(await db.prepare('SELECT id,archived,disabled,analysis_disabled FROM categories ORDER BY id').all()).results,
    flows:(await db.prepare('SELECT id,type_id,fdate,money,disabled FROM flows ORDER BY id').all()).results,
    accounts:(await db.prepare('SELECT id,money,exempt_money FROM accounts ORDER BY id').all()).results,
  }
  const defaults=await call('/quick/options?month=2026-10')
  assert.equal(defaults.status,200)
  assert.equal(defaults.body.expense_categories.some(row=>row.id===archivedExpenseId),false)
  assert.equal(defaults.body.income_categories.some(row=>row.id===archivedIncomeId),false)
  const optedIn=await call('/quick/options?month=2026-10&include_archived=1')
  assert.equal(optedIn.status,200)
  const optedExpense=optedIn.body.expense_categories.find(row=>row.id===archivedExpenseId)
  const optedIncome=optedIn.body.income_categories.find(row=>row.id===archivedIncomeId)
  assert.equal(optedExpense.archived,true)
  assert.equal(optedIncome.archived,true)
  const parentArchived=optedIn.body.expense_categories.find(row=>row.id===41)
  assert.equal(parentArchived.archived,true)

  const december=await call('/quick/options?month=2026-12')
  assert.equal(december.status,200)
  assert.equal(december.body.summary.month_spent,'0.00')

  const october=await call('/screen/getFlowByScreen','POST',{startDate:'2026-10-01',endDate:'2026-10-31',chooseHandle:3,types:[archivedExpenseId]})
  assert.equal(october.status,200,JSON.stringify(october.body))
  assert.deepEqual(october.body.data.flows.map(row=>row.id),[saved[1]])
  assert.equal(october.body.data.totalOut,'700.00')
  assert.equal(october.body.data.totalIn,'0.00')
  assert.equal(october.body.data.totalEarn,'-700.00')
  assert.deepEqual(october.body.data.typeList,[{typeId:archivedExpenseId,typeName:'动态支出',money:'700.00',parent:false}])

  const allOctober=await call('/screen/getFlowByScreen','POST',{startDate:'2026-10-01',endDate:'2026-10-31',chooseHandle:3})
  assert.equal(allOctober.status,200)
  assert.deepEqual(allOctober.body.data.flows.map(row=>row.id),[exemptId,saved[5],saved[2],saved[1],saved[0]])
  assert.equal(allOctober.body.data.totalOut,'800.00')
  assert.equal(allOctober.body.data.totalIn,'1500.00')
  assert.equal(allOctober.body.data.totalEarn,'700.00')
  assert.equal(allOctober.body.data.flows.find(row=>row.id===exemptId).exempt,true)
  assert.equal(allOctober.body.data.typeList.some(row=>row.typeId===30),false)

  const year=await call('/screen/getFlowByScreen','POST',{startDate:'2026-01-01',endDate:'2026-12-31',chooseHandle:3,types:[archivedExpenseId]})
  assert.equal(year.status,200)
  assert.deepEqual(year.body.data.flows.map(row=>row.id),[saved[4],saved[1],saved[3]])
  assert.equal(year.body.data.totalOut,'870.00')
  assert.equal(year.body.data.totalIn,'0.00')

  const empty=await call('/screen/getFlowByScreen','POST',{startDate:'2026-12-01',endDate:'2026-12-31',chooseHandle:3,types:[archivedExpenseId]})
  assert.equal(empty.status,200)
  assert.deepEqual(empty.body.data.flows,[])
  assert.equal(empty.body.data.totalOut,'0.00')
  assert.equal(empty.body.data.totalIn,'0.00')

  const after={
    categories:(await db.prepare('SELECT id,archived,disabled,analysis_disabled FROM categories ORDER BY id').all()).results,
    flows:(await db.prepare('SELECT id,type_id,fdate,money,disabled FROM flows ORDER BY id').all()).results,
    accounts:(await db.prepare('SELECT id,money,exempt_money FROM accounts ORDER BY id').all()).results,
  }
  assert.deepEqual(after,before)
  const choices=await getProjectChoices(db,1,{includeArchived:true})
  assert.equal(choices.find(row=>row.id===41).archived,true)
})
