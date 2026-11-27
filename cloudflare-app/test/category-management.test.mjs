import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {fileURLToPath} from 'node:url'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {getProjectChoices,createProjectCategory} from '../src/projects.mjs'

const bundled=await build({entryPoints:[fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'})

async function fixture(t){
  const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'category-management'},bindings:{AUTH_MODE:'none'}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB')
  await db.exec(executableSchema(await schemaSql()))
  await db.exec("INSERT INTO accounts(id,name,money,account_type) VALUES(1,'现金',10000,0)")
  await db.exec("INSERT INTO actions(id,name,handle,exempt,exempt_mode) VALUES (15,'收入',0,0,0),(16,'支出',1,0,0),(17,'转账',2,0,0),(18,'豁免收入',0,1,0)")
  await db.exec("INSERT INTO categories(id,name,action_id,parent) VALUES (10,'日常生活',16,-1),(11,'餐饮',NULL,10),(12,'工资',15,-1),(13,'还款',17,-1),(14,'豁免',18,-1)")
  const call=async(path,method='GET',body)=>{
    const response=await mf.dispatchFetch('https://category.local/api'+path,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})})
    return {status:response.status,body:await response.json()}
  }
  return {db,call}
}

test('默认分类按完整名称显示，不自动拆成主副标题，图标及原始记录保持不变',async t=>{
  const {call,db}=await fixture(t)
  await db.exec("INSERT INTO categories(id,name,action_id) VALUES (51,'买菜 / 二人外食 / 日用品',16),(52,'家具 / 家电 / 收纳 / 装饰',16),(53,'音乐会 / 演唱会 / 电影',16),(54,'社交（桌游 / 吃饭 / ktv）',16),(55,'工资 / 津贴 / 其他报酬',15)")
  const before=(await db.prepare('SELECT id,name FROM categories WHERE id>=51 ORDER BY id').all()).results
  const options=await call('/quick/options')
  assert.equal(options.status,200)
  const choices=[...options.body.expense_categories,...options.body.income_categories]
  for(const original of before){
    const displayed=choices.find(row=>row.id===original.id)
    assert.equal(displayed.label,original.name)
    assert.equal(displayed.subtitle,'')
  }
  assert.equal(choices.find(row=>row.id===51).icon,'shopping')
  assert.equal(choices.find(row=>row.id===52).icon,'sofa')
  assert.deepEqual((await db.prepare('SELECT id,name FROM categories WHERE id>=51 ORDER BY id').all()).results,before)
})

test('同请求在首次幂等读取后完成提交，同名检查仍返回已创建分类',async t=>{
  const {call,db}=await fixture(t)
  const body={direction:'expense',name:'并发已提交',icon:'circle',requestId:'category-race-committed'}
  const first=await call('/quick/categories','POST',body)
  assert.equal(first.status,200)
  let staleRead=true
  const connection={
    prepare(sql){
      if(staleRead&&sql.startsWith('SELECT * FROM category_creation_requests')){
        staleRead=false
        return {bind(){return {first:async()=>null}}}
      }
      return db.prepare(sql)
    },
    batch:statements=>db.batch(statements),
  }
  assert.equal((await createProjectCategory(connection,body)).id,first.body.category.id)
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name='并发已提交'").first()).n,1)
})

test('新增收入和支出分类支持稳定请求幂等，并拒绝同向重名',async t=>{
  const {call,db}=await fixture(t)
  const expense=await call('/quick/categories','POST',{direction:'expense',name:'摄影',icon:'circle',requestId:'category-expense-1'})
  assert.equal(expense.status,200,JSON.stringify(expense.body))
  assert.equal(expense.body.code,0);assert.equal(expense.body.ok,true)
  assert.equal(expense.body.category.name,'摄影');assert.equal(expense.body.category.icon,'circle')
  assert.equal(expense.body.category.actionId,16);assert.equal(expense.body.category.revision,1)
  const replay=await call('/quick/categories','POST',{direction:'expense',name:'摄影',icon:'circle',requestId:'category-expense-1'})
  assert.equal(replay.status,200);assert.equal(replay.body.category.id,expense.body.category.id)
  const concurrent=await Promise.all(Array.from({length:4},()=>call('/quick/categories','POST',{direction:'expense',name:'并发分类',icon:'circle',requestId:'category-concurrent-1'})))
  assert(concurrent.every(response=>response.status===200),JSON.stringify(concurrent))
  assert.equal(new Set(concurrent.map(response=>response.body.category.id)).size,1)
  const income=await call('/quick/categories','POST',{direction:'income',name:'稿费',icon:'income',requestId:'category-income-1'})
  assert.equal(income.status,200);assert.equal(income.body.category.actionId,15)
  const conflict=await call('/quick/categories','POST',{direction:'expense',name:'摄影',icon:'card',requestId:'category-expense-1'})
  assert.equal(conflict.status,409)
  const duplicate=await call('/quick/categories','POST',{direction:'expense',name:'摄影',icon:'card',requestId:'category-expense-2'})
  assert.equal(duplicate.status,409)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM category_creation_requests').first()).n,3)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM categories WHERE name=\'摄影\'').first()).n,1)
})

test('归档保留历史流水、预算编号和余额，并阻止重复归档',async t=>{
  const {call,db}=await fixture(t)
  const created=await call('/quick/categories','POST',{direction:'expense',name:'历史分类',icon:'circle',requestId:'category-archive-1'})
  const id=created.body.category.id,revision=created.body.category.revision
  const saved=await call('/quick/flows','POST',{direction:'expense',typeId:id,requestId:'flow-category-archive',money:'700',fDate:'2026-10-16',note:'保留历史'})
  assert.equal(saved.status,200,JSON.stringify(saved.body))
  const before=await db.prepare('SELECT money FROM accounts WHERE id=1').first()
  const archived=await call('/quick/categories/'+id,'DELETE',{revision})
  assert.deepEqual(archived.body,{code:0,msg:'成功',ok:true});assert.equal(archived.status,200)
  assert.deepEqual(await db.prepare('SELECT money FROM accounts WHERE id=1').first(),before)
  assert.deepEqual(await db.prepare('SELECT type_id,disabled FROM flows WHERE id=?').bind(saved.body.data.id).first(),{type_id:id,disabled:0})
  assert.deepEqual(await db.prepare('SELECT archived,disabled,analysis_disabled FROM categories WHERE id=?').bind(id).first(),{archived:1,disabled:0,analysis_disabled:0})
  assert.equal((await call('/quick/options')).body.expense_categories.some(row=>row.id===id),false)
  const historical=(await getProjectChoices(db,1,{includeArchived:true})).find(row=>row.id===id)
  assert.equal(historical.archived,true);assert.equal(historical.name,'历史分类')
  assert.equal((await call('/quick/categories/'+id,'DELETE',{revision})).status,409)
})

test('转账、豁免和分组不能通过快捷分类归档，输入校验会拒绝无效创建',async t=>{
  const {call}=await fixture(t)
  for(const body of [
    {direction:'other',name:'错误',icon:'circle',requestId:'category-invalid-1'},
    {direction:'expense',name:'错误',icon:'missing',requestId:'category-invalid-2'},
    {direction:'expense',name:'错误',icon:'circle',requestId:'bad'},
  ])assert.equal((await call('/quick/categories','POST',body)).status,400)
  assert.equal((await call('/quick/categories/10','DELETE',{revision:0})).status,404)
  assert.equal((await call('/quick/categories/13','DELETE',{revision:0})).status,404)
  assert.equal((await call('/quick/categories/14','DELETE',{revision:0})).status,404)
})

test('完整同向排序按 CAS 更新版本，错集或过期排序整批回滚且 GET 保持顺序',async t=>{
  const {call,db}=await fixture(t)
  for(let index=0;index<25;index++){
    const response=await call('/quick/categories','POST',{direction:'expense',name:`排序${index+1}`,icon:'circle',requestId:`category-order-${index}`})
    assert.equal(response.status,200)
  }
  const initial=(await call('/quick/options')).body.expense_categories
  const items=[...initial].reverse().map((row,index)=>({id:row.id,revision:row.revision,position:index}))
  const ordered=await call('/quick/categories/order','PUT',{direction:'expense',items:items.map(({id,revision})=>({id,revision}))})
  assert.equal(ordered.status,200,JSON.stringify(ordered.body))
  assert.deepEqual(ordered.body.categories.map(row=>row.id),items.map(row=>row.id))
  assert(ordered.body.categories.every((row,index)=>row.revision===items[index].revision+1))
  const before=(await call('/quick/options')).body.expense_categories.map(row=>({id:row.id,revision:row.revision,name:row.name,icon:row.icon}))
  const stale=await call('/quick/categories/order','PUT',{direction:'expense',items:items.map(({id,revision})=>({id,revision}))})
  assert.equal(stale.status,409)
  const wrong=await call('/quick/categories/order','PUT',{direction:'expense',items:before.slice(1).map(row=>({id:row.id,revision:row.revision}))})
  assert.equal(wrong.status,409)
  const after=(await call('/quick/options')).body.expense_categories.map(row=>({id:row.id,revision:row.revision,name:row.name,icon:row.icon}))
  assert.deepEqual(after,before)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM category_preferences').first()).n,26)
})
