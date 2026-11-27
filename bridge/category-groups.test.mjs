import test from 'node:test'
import assert from 'node:assert/strict'
import {createBridge} from './core.mjs'
const token='category-group-test-token-1234567890'
test('分类分组保留叶子编号与预算，继承收支类型并排除归档项和父分组',async t=>{
  let writes=0
  const api={async request(path){
    if(path==='/account/getAccount')return []
    if(path==='/action/getAction')return [{id:16,hname:'支出'}]
    if(path==='/type/getType')return [
      {id:20,tname:'生活',action:{id:16},childrenTypes:[{id:12,tname:'日常项目',action:null}]},
      {id:10,tname:'出行',action:{id:16},childrenTypes:[{id:11,tname:'旅行',action:null}]},
      {id:30,tname:'归档旧项',archive:true,action:{id:16}},
    ]
    if(path==='/personal/overview/2026-10')return {month:'2026-10',currency:'JPY',spent:'10000.00',categories:[{id:11,name:'旅行',spent:'10000.00',count:1}]}
    writes++;throw new Error('Unexpected ledger write')
  }}
  const bridge=createBridge({token,api,baseCurrency:'JPY'});t.after(()=>bridge.close())
  const call=async(path,method='GET',body)=>{
    const response=await bridge.handle(new Request('http://test.local/api'+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}))
    return {status:response.status,body:await response.json()}
  }
  const options=(await call('/options')).body
  assert.deepEqual(options.categories.map(row=>[row.id,row.group,row.shortName,row.actionId]),[[12,'生活','日常项目',16],[11,'出行','旅行',16]])
  const payload={revision:0,total:'120000',categories:[{category_id:11,limit:'80000'},{category_id:12,limit:'40000'}],allocations:[{name:'储蓄',kind:'savings',amount:'15000'}]}
  assert.equal((await call('/budgets/2026-10','POST',payload)).status,200)
  const overview=(await call('/overview/2026-10')).body
  assert.equal(overview.budget.total.remaining,'110000.00')
  assert.equal(overview.budget.allocation_plan.planned_total,'135000.00')
  assert.deepEqual(overview.budget.categories.map(row=>[row.id,row.group,row.short_name]),[[12,'生活','日常项目'],[11,'出行','旅行']])
  for(const id of [20,30])assert.equal((await call('/budgets/2026-10','POST',{...payload,revision:1,categories:[{category_id:id,limit:'120000'}]})).status,400)
  assert.equal(writes,0)
})
