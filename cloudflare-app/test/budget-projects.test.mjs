import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {initializeFamilyLedger} from '../src/family-ledger.mjs'
import {exportBackup,previewBackup,restoreBackup,validateBackup} from '../src/backups.mjs'

const script=(await build({entryPoints:[new URL('../src/worker.mjs',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser'})).outputFiles[0].text
async function fixture(t){
  const mf=new Miniflare({modules:true,script,compatibilityDate:'2026-07-30',d1Databases:{DB:'budget-owner',DB_PARTNER:'budget-partner'},bindings:{AUTH_MODE:'household',HOUSEHOLD_OWNER:'primary',HOUSEHOLD_SHARING:'combined',SETUP_TOKEN_PRIMARY:'generated-private-primary-code',SETUP_TOKEN_PARTNER:'generated-private-partner-code'}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB'),partner=await mf.getD1Database('DB_PARTNER')
  for(const [database,key] of [[db,'primary'],[partner,'partner']]){await database.exec(executableSchema(await schemaSql()));await initializeFamilyLedger(database,key)}
  const tokens={}
  const call=async(path,method='GET',body,key='primary')=>{
    const response=await mf.dispatchFetch('https://budget.local/api'+path,{method,headers:{'Content-Type':'application/json',...(tokens[key]?{Authorization:tokens[key]}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
    return {status:response.status,body:await response.json()}
  }
  for(const member of ['primary','partner']){const r=await call('/auth/register','POST',{member,username:member+'-budget-qa',password:'7',setupToken:'generated-private-'+member+'-code'},member);assert.equal(r.status,200);tokens[member]=r.body.data.token}
  const get=async(path,key)=>{const r=await call(path,'GET',undefined,key);assert.equal(r.status,200,JSON.stringify(r.body));return r.body}
  const edit=async(project,enabled,extra={})=>{const r=await call('/budget-projects/'+project.id,'PUT',{revision:project.budgetRevision,enabled,...extra});assert.equal(r.status,200,JSON.stringify(r.body));return r.body.category}
  const snapshot=async database=>Promise.all(['accounts','flows','budgets','annual_budgets','asset_snapshots','categories','household_users','household_sessions'].map(table=>database.prepare('SELECT * FROM '+table).all().then(r=>r.results)))
  return {db,partner,call,get,edit,snapshot}
}

test('租房在所有预算及合计中排除，改名后仍排除，记账分类和流水保留',async t=>{
  const {db,call,get,snapshot}=await fixture(t)
  const rent=(await get('/quick/options')).expense_categories.find(c=>c.familyKey==='rent')
  await call('/quick/categories/'+rent.id,'PUT',{revision:rent.revision,name:'改过名字的房屋项目',icon:'home'})
  const flow=await call('/quick/flows','POST',{requestId:'rent-generated-flow-123',direction:'expense',typeId:rent.id,money:'500',fDate:'2026-11-05',note:''});assert.equal(flow.status,200)
  const before=await snapshot(db)
  for(const path of ['/annual-budgets/2026','/budget-projects'])assert(!(await get(path)).categories.some(c=>c.id===rent.id))
  const overview=await get('/overview/2026-11');assert(!overview.budget.categories.some(c=>c.id===rent.id));assert.equal(overview.spent,'500.00');assert.equal(overview.budget.total.spent,'0.00')
  for(const scope of ['mine','all'])assert(!(await get('/family/overview?month=2026-11&scope='+scope)).totals.categories.some(c=>c.key==='rent'))
  assert.equal((await call('/budget-projects/'+rent.id+'?month=2026-11')).status,404)
  assert.equal((await call('/budget-projects/'+rent.id,'PUT',{revision:rent.budgetRevision,enabled:true})).status,404)
  assert((await get('/quick/options')).expense_categories.some(c=>c.id===rent.id))
  assert.deepEqual(await snapshot(db),before)
})

test('预算移除与重新加入全页生效，额度和财务历史不变，两人配置独立',async t=>{
  const {db,partner,get,edit,snapshot,call}=await fixture(t)
  let project=(await get('/budget-projects')).categories.find(p=>p.familyKey==='groceries')
  const before=await snapshot(db),other=await snapshot(partner),year=await get('/annual-budgets/2026'),month=await get('/overview/2026-11')
  project=await edit(project,false)
  const removedYear=await get('/annual-budgets/2026')
  assert(!removedYear.categories.some(c=>c.id===project.id));assert.equal(Number(year.total.configured_limit)-Number(removedYear.total.configured_limit),420000)
  const removedMonth=await get('/overview/2026-11')
  assert(!removedMonth.budget.categories.some(c=>c.id===project.id))
  assert.equal(Number(month.budget.total.limit)-Number(removedMonth.budget.total.limit),35000)
  assert.equal(Number(month.budget.allocation_plan.planned_total)-Number(removedMonth.budget.allocation_plan.planned_total),35000)
  const family=await get('/family/overview?month=2026-11&scope=all')
  assert(!family.members.find(m=>m.key==='primary').categories.some(c=>c.key==='groceries'))
  assert.equal(family.totals.categories.find(c=>c.key==='groceries').limit,45000,'合计只使用仍启用的成员预算')
  assert((await get('/budget-projects','partner')).categories.find(c=>c.familyKey==='groceries').budgetEnabled)
  assert.equal((await call('/budget-projects/'+project.id+'?month=2026-11')).status,404)
  await edit(project,true)
  assert.equal((await get('/budget-projects/'+project.id+'?month=2026-11')).limit,'35000.00')
  assert.deepEqual(await snapshot(db),before);assert.deepEqual(await snapshot(partner),other)
})

test('自建项目可选择年度，旧版本与无效分类不能覆盖设置，合计入口只读',async t=>{
  const {get,edit,call}=await fixture(t)
  const created=await call('/quick/categories','POST',{requestId:'custom-project-test-123',direction:'expense',name:'宠物照护',icon:'circle'});assert.equal(created.status,200)
  const project=created.body.category
  const annual=await edit(project,true,{period:'year'});assert.equal(annual.budgetPeriod,'year')
  assert.equal((await get('/budget-projects/'+project.id+'?month=2026-11')).period,'year')
  const removedMonth=await get('/overview/2026-11')
  assert(!removedMonth.budget.categories.some(c=>c.id===project.id))
  assert.equal((await call('/budget-projects/'+project.id,'PUT',{revision:0,enabled:false})).status,409)
  assert.equal((await call('/budget-projects/'+project.id+'?scope=all','PUT',{revision:1,enabled:false})).status,403)
  assert.equal((await call('/budget-projects/'+project.id,'PUT',{revision:1,enabled:false,member:'partner'})).status,403)
  const salary=(await get('/quick/options')).income_categories.find(c=>c.name==='工资')
  assert.equal((await call('/budget-projects/'+salary.id,'PUT',{revision:0,enabled:true})).status,404)
  await edit(annual,false)
  const row=(await get('/budget-projects')).categories.find(c=>c.id===project.id);assert.equal(row.budgetEnabled,false);assert.equal(row.budgetRevision,2)
  const raced=await Promise.all([true,false].map(enabled=>call('/budget-projects/'+project.id,'PUT',{revision:2,enabled})))
  assert.deepEqual(raced.map(r=>r.status).sort(),[200,409])
})

test('预算项目设置随 v3 备份完整恢复，v2 旧策略自动补齐且身份隔离保留',async t=>{
  const {db,get,edit}=await fixture(t)
  const project=(await get('/budget-projects')).categories.find(c=>c.familyKey==='travel')
  await edit(project,false)
  const backup=(await exportBackup(db)).backup;assert.equal(backup.version,4)
  const old=structuredClone(backup);old.version=2;for(const table of ['invest_settings','holdings','holding_valuations'])delete old.data[table]
  old.data.category_budget_policies=old.data.category_budget_policies.map(({category_id,period})=>({category_id,period}))
  const converted=validateBackup(old);assert(converted.data.category_budget_policies.every(p=>p.enabled===1&&p.revision===0))
  const malformed=structuredClone(old);malformed.data.category_budget_policies=[null]
  assert.throws(()=>validateBackup(malformed),e=>e.status===400)
  const changed=(await get('/budget-projects')).categories.find(c=>c.id===project.id);await edit(changed,true)
  const preview=await previewBackup(db,backup)
  await restoreBackup(db,{backup,expectedSnapshot:preview.snapshot,backupHash:preview.backupHash,requestId:'restore-budget-settings-123',confirmed:true})
  assert.deepEqual((await exportBackup(db)).backup.data,backup.data)
  assert.equal((await get('/budget-projects')).categories.find(c=>c.id===project.id).budgetEnabled,false)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM household_users').first()).n,2)
})

test('编辑预算项目只显示当前分类，旧归档分类仍保留历史预算与流水',async t=>{
  const {call,get,db,snapshot}=await fixture(t)
  const current=(await get('/budget-projects')).categories
  const added=await call('/quick/categories','POST',{requestId:'archived-budget-project-qa',direction:'expense',name:'历史归档项目',icon:'circle'})
  assert.equal(added.status,200)
  const category=added.body.category
  const annual=await get('/annual-budgets/2026')
  assert.equal((await call('/annual-budgets/2026','POST',{revision:annual.revision,categories:[...annual.settings.categories,{category_id:category.id,limit:'1000'}]})).status,200)
  assert.equal((await call('/quick/flows','POST',{requestId:'archived-budget-flow-qa',direction:'expense',typeId:category.id,money:'200',fDate:'2026-11-05',note:''})).status,200)
  assert.equal((await call('/quick/categories/'+category.id,'DELETE',{revision:category.revision})).status,200)
  const before=await snapshot(db)
  assert.deepEqual((await get('/budget-projects')).categories.map(c=>c.id),current.map(c=>c.id))
  const historical=(await get('/annual-budgets/2026')).categories.find(c=>c.id===category.id)
  assert.equal(historical.archived,true)
  assert.equal(historical.remaining,'800.00')
  assert.equal((await get('/budget-projects/'+category.id+'?year=2026')).transactions.length,1)
  assert.deepEqual(await snapshot(db),before)
})
