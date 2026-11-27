import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createBudgetStore } from './budgets.mjs'
import { createBridge } from './core.mjs'
const choices=[{id:11},{id:12}],token='test-only-budget-token-1234567890'
function setup(t) {const db=new DatabaseSync(':memory:');t.after(()=>db.close());return createBudgetStore(db,()=>Date.UTC(2026,9,14))}
test('未设置预算时不填默认额度，零预算会正确显示超支',t=>{
  const store=setup(t)
  assert.equal(store.get('2026-10').total,null)
  store.save('2026-10',{revision:0,total:'0',categories:[]},choices)
  const result=store.summary({month:'2026-10',spent:'0.01',categories:[]})
  assert.equal(result.total.remaining,'-0.01');assert.equal(result.total.over,true)
})
test('小数预算、分类支出与跨月设置各自准确且互不影响',t=>{
  const store=setup(t)
  store.save('2026-10',{revision:0,total:'100.30',categories:[{category_id:11,limit:'50.10'}]},choices)
  const result=store.summary({month:'2026-10',spent:'70.20',categories:[{id:11,name:'餐饮',spent:'50.11',count:2}]})
  assert.equal(result.total.remaining,'30.10');assert.equal(result.categories[0].remaining,'-0.01');assert.equal(result.categories[0].over,true)
  assert.equal(store.get('2026-11').total,null)
})
test('陈旧页面不能覆盖预算，负数、超额分类及重复分类被拒绝',t=>{
  const store=setup(t)
  store.save('2026-10',{revision:0,total:'100',categories:[]},choices)
  assert.throws(()=>store.save('2026-10',{revision:0,total:'200',categories:[]},choices),error=>error.status===409)
  for(const input of [
    {total:'-1',categories:[]},
    {total:'1.234',categories:[]},
    {total:'10',categories:[{category_id:11,limit:'11'}]},
    {total:'100',categories:[{category_id:11,limit:'1'},{category_id:11,limit:'2'}]},
    {total:'100',categories:[{category_id:99,limit:'1'}]},
  ]) assert.throws(()=>store.save('2026-10',{revision:1,...input},choices))
  assert.equal(store.get('2026-10').total,'100.00');assert.equal(store.get('2026-10').revision,1)
})
test('有预算但尚无消费的分类仍显示完整可用额度',t=>{
  const store=setup(t);store.save('2026-10',{revision:0,total:null,categories:[{category_id:12,limit:'15'}]},choices)
  assert.equal(store.summary({month:'2026-10',spent:'0',categories:[]}).categories[0].remaining,'15.00')
})
test('投资与储蓄计划单独合计，不抵扣消费剩余预算',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const store=createBudgetStore(db,Date.now,'JPY')
  store.save('2026-10',{revision:0,total:'120000',categories:[{category_id:11,limit:'120000',note:'按实际消费记录'}],allocations:[{name:'NISA',kind:'investment',amount:'25000'},{name:'储蓄',kind:'savings',amount:'15000'}]},choices)
  const result=store.summary({month:'2026-10',spent:'10000',categories:[{id:11,name:'餐饮',spent:'10000',count:1}]})
  assert.equal(result.total.remaining,'110000.00');assert.equal(result.allocation_plan.total,'40000.00');assert.equal(result.allocation_plan.planned_total,'160000.00')
  assert.equal(result.categories[0].note,'按实际消费记录');assert.equal(store.get('2026-11').allocations.length,0)
})
test('旧客户端只改消费预算时保留已有资金分配和管理说明',t=>{
  const store=setup(t)
  store.save('2026-10',{revision:0,total:'100',categories:[{category_id:11,limit:'80',note:'累计用途'}],allocations:[{name:'储蓄',kind:'savings',amount:'20'}],source_note:'照片中的个人列'},choices)
  store.save('2026-10',{revision:1,total:'110',categories:[{category_id:11,limit:'90'}]},choices)
  const saved=store.get('2026-10');assert.equal(saved.allocations[0].amount,'20.00');assert.equal(saved.categories[0].note,'累计用途');assert.equal(saved.source_note,'照片中的个人列')
  store.save('2026-10',{revision:2,total:'110',categories:[],allocations:[],source_note:''},choices)
  assert.equal(store.get('2026-10').allocations.length,0)
})
test('日元资金分配拒绝小数、负数、重复名称和过期保存，预算不被部分更新',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const store=createBudgetStore(db,Date.now,'JPY')
  const valid={name:'NISA',kind:'investment',amount:'25000'}
  store.save('2026-10',{revision:0,total:'120000',categories:[],allocations:[valid]},[])
  for(const allocations of [[{...valid,amount:'25000.50'}],[{...valid,amount:'-1'}],[valid,{...valid,name:'nisa'}],[{...valid,kind:'expense'}]])assert.throws(()=>store.save('2026-10',{revision:1,total:'150000',categories:[],allocations},[]))
  assert.throws(()=>store.save('2026-10',{revision:0,total:'150000',categories:[],allocations:[]},[]),error=>error.status===409)
  assert.equal(store.get('2026-10').total,'120000.00');assert.equal(store.get('2026-10').allocations[0].amount,'25000.00')
})
test('资产与预算要求完整连接权限，保存预算不调用任何流水写入',async t=>{
  let writes=0
  const api={async request(path){
    if(path==='/account/getAccount')return [{id:1,name:'现金'}]
    if(path==='/action/getAction')return [{id:16,hname:'支出'}]
    if(path==='/type/getType')return [{id:11,tname:'餐饮',action:{id:16}},{id:12,tname:'不统计',action:{id:16},analysisDisable:true}]
    if(path==='/personal/overview/2026-10')return {month:'2026-10',currency:'CNY',spent:'12.50',categories:[{id:11,name:'餐饮',spent:'12.50',count:1}]}
    writes++;throw new Error('unexpected ledger write')
  }}
  const bridge=createBridge({token,api});t.after(()=>bridge.close())
  const call=async(path,method='GET',body,authorized=true)=>{
    const response=await bridge.handle(new Request('http://example.local/api'+path,{method,headers:{'Content-Type':'application/json',...(authorized?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})}))
    return {status:response.status,body:await response.json()}
  }
  assert.equal((await call('/overview/2026-10','GET',null,false)).status,401)
  assert.equal((await call('/budgets/2026-10','POST',{revision:0,total:'100',categories:[],allocations:[{name:'投资计划',kind:'investment',amount:'20'}]})).status,200)
  assert.equal((await call('/budgets/2026-10','POST',{revision:1,total:'100',categories:[{category_id:12,limit:'10'}]})).status,400)
  const result=await call('/overview/2026-10');assert.equal(result.body.budget.total.remaining,'87.50')
  assert.equal(result.body.budget.allocation_plan.planned_total,'120.00')
  assert.equal((await call('/overview/2026-13')).status,400)
  assert.equal(writes,0)
})
