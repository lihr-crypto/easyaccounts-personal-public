import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {fileURLToPath} from 'node:url'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
const bundled=await build({entryPoints:[fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'})
const names=['买菜 / 外食 / 日用品','日常交通','医疗','自由支出','订阅 / 健身房','家具 / 家电 / 收纳','水电燃气','通信费','租房','旅行 / 回国','音乐会 / 电影','社交']
async function fixture(t){
 const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'quick-test'},bindings:{AUTH_MODE:'none'}})
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB');await db.exec(executableSchema(await schemaSql()))
 await db.exec("INSERT INTO accounts(id,name,money,account_type) VALUES(1,'cash',10000,0),(2,'bank',200000,0),(3,'card',-20000,1);\nINSERT INTO actions(id,name,handle,exempt) VALUES(15,'收入',0,0),(16,'支出',1,0),(17,'还款',2,0),(18,'豁免收入',0,1);\nINSERT INTO categories(id,name,action_id,parent) VALUES(10,'日常',16,-1),(31,'工资',15,-1),(32,'还款',17,-1),(33,'豁免',18,-1);")
 for(let i=0;i<names.length;i++)await db.prepare('INSERT INTO categories(id,name,action_id,parent) VALUES(?,?,NULL,10)').bind(11+i,names[i]).run()
 const call=async(path,method='GET',body,origin)=>{const r=await mf.dispatchFetch('https://quick.local/api'+path,{method,headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,body:await r.json()}}
 return {db,call}
}
const entry=(id='quick-generated-123456')=>({requestId:id,money:'650',fDate:'2026-10-15',typeId:11,note:'',direction:'expense'})
test('快捷选项给出十二项目和真实汇总，不泄露账户选择也不默认生成年度方案',async t=>{
 const {call,db}=await fixture(t)
 const options=await call('/quick/options?month=2026-10')
 assert.equal(options.status,200);assert.equal(options.body.expense_categories.length,12);assert.equal(options.body.income_categories.length,1)
 assert.equal(options.body.expense_categories[0].id,11);assert.equal(options.body.can_write,true);assert.equal(options.body.accounts,undefined)
 const annual=await call('/annual-budgets/2026');assert.equal(annual.body.project_count,11);assert.equal(annual.body.complete,false);assert.equal(annual.body.total.limit,null)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM annual_budgets').first()).n,0)
})
test('无账户选择的快捷记账拒绝转账与小数，并发重试只记录一次',async t=>{
 const {call,db}=await fixture(t)
 assert.equal((await call('/quick/flows','POST',null)).status,400)
 assert.equal((await call('/quick/categories/11','PUT',null)).status,400)
 for(const body of [{...entry(),money:'650.5'},{...entry(),accountId:2},{...entry(),typeId:32}])assert.equal((await call('/quick/flows','POST',body)).status,400)
 assert.equal((await call('/quick/flows','POST',entry(),'https://outside.example')).status,403)
 const replies=await Promise.all(Array.from({length:5},()=>call('/quick/flows','POST',entry())))
 assert(replies.every(r=>r.status===200));assert.equal(new Set(replies.map(r=>r.body.data.id)).size,1)
 assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9350)
 assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=2').first()).money,200000)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n,1)
 const income=await call('/quick/flows','POST',{...entry('quick-income-123456'),money:'1000',typeId:31,direction:'income'})
 assert.equal(income.status,200);assert.equal((await call('/assets?year=2026')).body.net_assets,'190350.00')
})
test('快捷编辑保留原账户，旧创建重放和删除重放不会恢复旧金额或再次扣款',async t=>{
 const {call,db}=await fixture(t),created=await call('/quick/flows','POST',entry()),id=created.body.data.id
 const edit=await call('/quick/flows/'+id,'PUT',{...entry(),money:'750',revision:1})
 assert.equal(edit.status,200);assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9250)
 assert.equal((await call('/quick/flows','POST',entry())).body.data.duplicate,true)
 assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9250)
 assert.equal((await call('/quick/flows/'+id,'PUT',{...entry(),money:'900',revision:1})).status,409)
 await call('/flow/collectFlow/'+id+'/1','PUT')
 assert.equal((await call('/quick/flows','POST',entry())).status,200)
 await db.prepare('UPDATE accounts SET disabled=1 WHERE id=1').run()
 assert.equal((await call('/quick/flows','POST',entry())).status,200,'默认账户改变不应更换已保存请求的账户')
 await db.prepare('UPDATE accounts SET disabled=0 WHERE id=1').run()
 await call('/flow/deleteFlow/'+id,'DELETE')
 assert.equal((await call('/quick/flows','POST',entry())).body.data.deleted,true)
 assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
})
test('类别名称图标原子保存、保留编号并防止旧编辑覆盖，旧接口改名也推进版本',async t=>{
 const {call,db}=await fixture(t)
 const first=await call('/quick/categories/11','PUT',{revision:0,name:'三餐',icon:'shopping'})
 assert.equal(first.status,200);assert.equal(first.body.category.id,11);assert.equal(first.body.category.revision,1)
 const income=await call('/quick/categories/31','PUT',{revision:0,name:'月薪',icon:'card'})
 assert.equal(income.status,200);assert.equal(income.body.category.id,31);assert.equal(income.body.category.icon,'card')
 const incomeAgain=await call('/quick/categories/31','PUT',{revision:1,name:'工资收入',icon:'income'})
 assert.equal(incomeAgain.status,200);assert.equal((await call('/quick/options')).body.income_categories[0].name,'工资收入')
 assert.equal((await call('/quick/categories/32','PUT',{revision:0,name:'转账',icon:'card'})).status,404)
 const race=await Promise.all([call('/quick/categories/11','PUT',{revision:1,name:'食材',icon:'shopping'}),call('/quick/categories/11','PUT',{revision:1,name:'日常餐饮',icon:'card'})])
 assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
 await call('/type/updateType/11','PUT',{tname:'旧界面改名',parent:10,actionId:16})
 const updated=(await call('/quick/options')).body.expense_categories.find(row=>row.id===11)
 assert.equal(updated.name,'旧界面改名');assert.equal(updated.revision,3)
 assert.equal((await call('/quick/categories/11','PUT',{revision:2,name:'过期',icon:'shopping'})).status,409)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM categories').first()).n,16)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n,0)
})
test('资产读取不虚构历史，后续交易在实际变更当天原子记录快照',async t=>{
 const {call,db}=await fixture(t)
 await db.prepare('DELETE FROM asset_snapshots').run()
 assert.deepEqual((await call('/assets?year=2026')).body.snapshots,[])
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM asset_snapshots').first()).n,0)
 const created=await call('/quick/flows','POST',{...entry(),fDate:'2026-01-02'})
 const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'})
 let snapshot=await db.prepare('SELECT * FROM asset_snapshots').first()
 assert.equal(snapshot.day,today);assert.equal(snapshot.net_assets,189350)
 await call('/flow/deleteFlow/'+created.body.data.id,'DELETE')
 snapshot=await db.prepare('SELECT * FROM asset_snapshots').first();assert.equal(snapshot.net_assets,190000)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM asset_snapshots').first()).n,1)
 await db.prepare('UPDATE accounts SET exempt_money=100 WHERE id=1').run()
 const assets=(await call('/assets?year=2026')).body
 assert.equal(assets.net_assets,'189900.00');assert.equal(assets.exempt_amount,'100.00')
})
test('年度预算 HTTP 接口按项目统计，类别详情与真实支出一致',async t=>{
 const {call}=await fixture(t),categories=Array.from({length:12},(_,i)=>({category_id:11+i,limit:'10000'}))
 assert.equal((await call('/annual-budgets/2026','POST',{revision:0,categories})).status,200)
 await call('/quick/flows','POST',entry())
 const annual=(await call('/annual-budgets/2026')).body
 assert.equal(annual.complete,true);assert.equal(annual.total.limit,'110000.00');assert.equal(annual.total.spent,'650.00');assert.equal(annual.total.remaining,'109350.00')
 const detail=(await call('/budget-projects/11?year=2026')).body
 assert.equal(detail.remaining,'9350.00');assert.equal(detail.transactions.length,1);assert.equal(detail.months.find(row=>row.month==='2026-10').spent,'650.00')
 assert.equal((await call('/budget-projects/11?year=2026&month=2026-10')).status,400)
})
