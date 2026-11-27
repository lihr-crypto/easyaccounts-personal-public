import test from 'node:test'
import assert from 'node:assert/strict'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {getProjects} from '../src/projects.mjs'
import {annualOverview,annualSettings,projectBudgetDetail,saveAnnualBudget} from '../src/annual-budget.mjs'

const schema=await schemaSql()

async function applySchema(db){
  const executable=executableSchema(schema).replace(/^PRAGMA foreign_keys=ON;\s*/,'')
  const statements=executable.split(/;\s*\n/).map(statement=>statement.trim()).filter(Boolean)
  for(const statement of statements)await db.prepare(statement+';').run()
}

async function fixture(t){
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-07-30',d1Databases:{DB:'annual-budget-test'}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB')
  await applySchema(db)
  for(const statement of [
    "INSERT INTO accounts(id,name,money,account_type) VALUES(1,'现金',100000,0),(2,'银行',100000,0)",
    "INSERT INTO actions(id,name,handle,exempt,exempt_mode) VALUES(15,'收入',0,0,0),(16,'支出',1,0,0),(17,'转账',2,0,0),(18,'豁免收入',0,1,0),(19,'豁免支出',1,1,0)",
    "INSERT INTO categories(id,name,action_id,parent) VALUES(10,'日常消费',16,-1),(11,'餐饮',NULL,10),(12,'工资',15,-1),(13,'转账',17,-1),(14,'豁免收入',18,-1),(15,'豁免支出',19,-1),(20,'旅行',16,-1),(21,'旅行叶子',NULL,20),(22,'分析禁用',16,-1)",
    'UPDATE categories SET analysis_disabled=1 WHERE id=22'
  ])await db.prepare(statement).run()
  const projects=await getProjects(db)
  assert(projects.length>=2,'fixture must expose at least two normal expense projects')
  return {db,projects}
}

async function insertFlow(db,{id,money,date,action=16,type,account=1,to=null,exempt=0,exemptMode=0}){
  await db.prepare('INSERT INTO flows(request_id,payload_hash,money,fdate,account_id,account_to_id,action_id,type_id,handle,exempt,exempt_mode,note,collect,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(`annual-test-${id}`,`hash-${id}`,money,date,account,to,action,type,action===15?0:action===17?2:1,exempt,exemptMode,'',0,'test').run()
}

function badRevisionBody(categories){return {revision:0,categories}}

test('无年度方案时不从月度预算推全年，且零额度与未配置可区分',async t=>{
  const {db,projects}=await fixture(t)
  const first=projects[0].id,second=projects[1].id
  await db.prepare('INSERT INTO budgets(month,revision,data,updated) VALUES(?,?,?,?)').bind('2026-10',3,JSON.stringify({total:'999999.00',categories:[{category_id:first,limit:'700.00',note:'月度'}]}),Date.now()).run()
  const missing=await annualOverview(db,2026)
  assert.equal(missing.complete,false)
  assert.equal(missing.total.limit,null)
  assert.equal(missing.total.configured_limit,'0.00')
  assert.equal(missing.categories.find(category=>category.id===first).limit,null)
  const zero=await saveAnnualBudget(db,2026,{revision:0,categories:[{category_id:first,limit:'0',note:'零'}]})
  assert.equal(zero.categories[0].limit,'0.00')
  let partial=await annualOverview(db,2026)
  assert.equal(partial.configured_count,1)
  assert.equal(partial.categories.find(category=>category.id===first).configured,true)
  assert.equal(partial.categories.find(category=>category.id===first).limit,'0.00')
  assert.equal(partial.categories.find(category=>category.id===second).configured,false)
  const complete=await saveAnnualBudget(db,2026,{revision:1,categories:[{category_id:first,limit:'0'},{category_id:second,limit:'1000'}]})
  assert.equal(complete.revision,2)
  partial=await annualOverview(db,2026)
  assert.equal(partial.complete,true)
  assert.equal(partial.total.limit,'1000.00')
  assert.equal(partial.total.remaining,'1000.00')
  const unset=await saveAnnualBudget(db,2026,{revision:2,categories:[]})
  assert.deepEqual(unset.categories,[])
  assert.equal((await annualOverview(db,2026)).configured_count,0)
})

test('年度保存拒绝小数、负数、重复、收入、转账和分组项目，并执行 revision CAS',async t=>{
  const {db,projects}=await fixture(t)
  const valid=projects[0].id
  for(const categories of [
    [{category_id:valid,limit:'1.5'}],
    [{category_id:valid,limit:'-1'}],
    [{category_id:valid,limit:'1'},{category_id:valid,limit:'2'}],
    [{category_id:12,limit:'1'}],
    [{category_id:13,limit:'1'}],
    [{category_id:10,limit:'1'}]
  ])await assert.rejects(()=>saveAnnualBudget(db,2026,badRevisionBody(categories)),error=>error.status===400)
  await saveAnnualBudget(db,2026,{revision:0,categories:[{category_id:valid,limit:'100'}]})
  await assert.rejects(()=>saveAnnualBudget(db,2026,{revision:0,categories:[]}),error=>error.status===409)
  const concurrent=await Promise.allSettled([
    saveAnnualBudget(db,2026,{revision:1,categories:[{category_id:valid,limit:'200'}]}),
    saveAnnualBudget(db,2026,{revision:1,categories:[{category_id:valid,limit:'300'}]})
  ])
  assert.equal(concurrent.filter(result=>result.status==='fulfilled').length,1)
  assert.equal(concurrent.filter(result=>result.status==='rejected'&&result.reason.status===409).length,1)
})

test('年度统计只计入正常支出，年度详情保留月份明细和最新一百条流水',async t=>{
  const {db,projects}=await fixture(t)
  const first=projects[0].id,second=projects[1].id
  await saveAnnualBudget(db,2026,{revision:0,categories:[{category_id:first,limit:'100'},{category_id:second,limit:'1000'}]})
  await db.prepare('INSERT INTO budgets(month,revision,data,updated) VALUES(?,?,?,?)').bind('2026-10',4,JSON.stringify({categories:[{category_id:first,limit:'90.00'}]}),Date.now()).run()
  await insertFlow(db,{id:1,money:120,date:'2026-01-02',type:first})
  await insertFlow(db,{id:2,money:30,date:'2026-10-05',type:first})
  await insertFlow(db,{id:3,money:900,date:'2026-02-05',type:15,action:19,exempt:1})
  await insertFlow(db,{id:4,money:700,date:'2026-03-05',type:13,action:17,account:1,to:2})
  await insertFlow(db,{id:5,money:999,date:'2026-04-05',type:12,action:15,account:2})
  await insertFlow(db,{id:6,money:500,date:'2026-05-05',type:22})
  await insertFlow(db,{id:7,money:999,date:'2027-01-05',type:first})
  const overview=await annualOverview(db,2026)
  const category=overview.categories.find(item=>item.id===first)
  assert.equal(overview.total.spent,'150.00')
  assert.equal(category.spent,'150.00')
  assert.equal(category.count,2)
  assert.equal(category.remaining,'-50.00')
  assert.equal(category.usage,150)
  assert.equal(category.over,true)
  const annual=await projectBudgetDetail(db,first,{year:2026})
  assert.equal(annual.period,'year')
  assert.equal(annual.limit,'100.00')
  assert.equal(annual.spent,'150.00')
  assert.equal(annual.count,2)
  assert.equal(annual.transactions.length,2)
  assert.equal(annual.months.find(item=>item.month==='2026-01').spent,'120.00')
  assert.equal(annual.months.find(item=>item.month==='2026-10').spent,'30.00')
  const monthly=await projectBudgetDetail(db,first,{month:'2026-10'})
  assert.equal(monthly.limit,'90.00')
  assert.equal(monthly.spent,'30.00')
  assert.equal(monthly.months.length,1)
  await assert.rejects(()=>projectBudgetDetail(db,first,{month:'2026-10',year:2026}),error=>error.status===400)
})

test('年度保存不修改月度预算、账户或流水，并校验年份边界',async t=>{
  const {db,projects}=await fixture(t)
  const first=projects[0].id
  for(const year of [1899,2100,'20x6']){
    await assert.rejects(()=>annualSettings(db,year),error=>error.status===400)
    await assert.rejects(()=>saveAnnualBudget(db,year,{revision:0,categories:[]}),error=>error.status===400)
  }
  const before={
    accounts:(await db.prepare('SELECT id,money,exempt_money FROM accounts ORDER BY id').all()).results,
    flows:(await db.prepare('SELECT id,money,fdate,type_id,disabled FROM flows ORDER BY id').all()).results,
    budgets:(await db.prepare('SELECT month,revision,data,updated FROM budgets ORDER BY month').all()).results
  }
  await saveAnnualBudget(db,2026,{revision:0,categories:[{category_id:first,limit:'42'}]})
  const after={
    accounts:(await db.prepare('SELECT id,money,exempt_money FROM accounts ORDER BY id').all()).results,
    flows:(await db.prepare('SELECT id,money,fdate,type_id,disabled FROM flows ORDER BY id').all()).results,
    budgets:(await db.prepare('SELECT month,revision,data,updated FROM budgets ORDER BY month').all()).results
  }
  assert.deepEqual(after,before)
})
