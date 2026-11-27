import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {executableSchema} from '../scripts/schema.mjs'
const script=(await build({entryPoints:[new URL('../src/worker.mjs',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser'})).outputFiles[0].text
const onlyAnnual=[102,103,104,122]
async function fixture(t){
 const mf=new Miniflare({modules:true,script,compatibilityDate:'2026-07-30',d1Databases:{DB:'annual-only-test'},bindings:{AUTH_MODE:'none'}})
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB')
 const directory=new URL('../migrations/',import.meta.url)
 for(const name of (await readdir(directory)).filter(name=>/^\d+\.sql$/.test(name)&&name<'0006.sql').sort())await db.exec(executableSchema(await readFile(new URL(name,directory),'utf8')))
 await db.exec("INSERT INTO accounts(id,name,money) VALUES(1,'Generated cash',100000);\nINSERT INTO actions(id,name,handle) VALUES(15,'收入',0),(16,'支出',1);\nINSERT INTO categories(id,name,action_id) VALUES(101,'餐饮',16),(102,'旅行 / 回国',16),(103,'音乐会 / 演唱会 / 电影',16),(104,'家具 / 家电 / 收纳 / 装饰',16),(122,'订阅 / 健身房',16);")
 await db.exec(executableSchema(await readFile(new URL('0006.sql',directory),'utf8')))
 for(const name of (await readdir(directory)).filter(name=>/^\d+\.sql$/.test(name)&&name>'0006.sql').sort())await db.exec(executableSchema(await readFile(new URL(name,directory),'utf8')))
 const call=async(path,method='GET',body)=>{const r=await mf.dispatchFetch('https://annual-only.local/api'+path,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data}
 return {db,call}
}
test('四项按稳定分类编号设置仅年度，改名换图标排序后仍保留',async t=>{
 const {call,db}=await fixture(t)
 assert.deepEqual((await db.prepare('SELECT category_id FROM category_budget_policies ORDER BY category_id').all()).results.map(row=>row.category_id),onlyAnnual)
 let options=await call('/quick/options')
 assert.equal(options.expense_categories.length,5)
 assert.deepEqual(options.expense_categories.filter(row=>row.budgetPeriod==='year').map(row=>row.id).sort((a,b)=>a-b),onlyAnnual)
 await call('/quick/categories/102','PUT',{revision:0,name:'环球计划',icon:'circle'})
 options=await call('/quick/options')
 await call('/quick/categories/order','PUT',{direction:'expense',items:options.expense_categories.map(({id,revision})=>({id,revision})).reverse()})
 assert.equal((await call('/quick/options')).expense_categories.find(row=>row.id===102).budgetPeriod,'year')
})
test('月度预算不扣年度项目支出，整月收支与年度余额仍包含全部消费且不改原计划',async t=>{
 const {call,db}=await fixture(t)
 const categories=[{category_id:101,limit:'10000'},...onlyAnnual.map(category_id=>({category_id,limit:'1000'}))]
 await call('/budgets/2026-10','POST',{revision:0,total:'14000',categories,allocations:[{name:'储蓄',kind:'savings',amount:'2000'}],source_note:'legacy preserved'})
 await call('/annual-budgets/2026','POST',{revision:0,categories:onlyAnnual.map(category_id=>({category_id,limit:'12000'}))})
 for(const [index,typeId] of [101,...onlyAnnual].entries())await call('/quick/flows','POST',{requestId:'annual-only-flow-'+index,typeId,money:'100',fDate:'2026-10-15',direction:'expense',note:''})
 await call('/quick/flows','POST',{requestId:'annual-only-earlier-flow',typeId:102,money:'250',fDate:'2026-01-15',direction:'expense',note:''})
 const before=(await db.prepare('SELECT * FROM budgets').all()).results
 const overview=await call('/overview/2026-10')
 assert.equal(overview.spent,'500.00','月度收支报表继续计入全部消费')
 assert.deepEqual(overview.budget.categories.map(row=>row.id),[101])
 assert.equal(overview.budget.total.limit,'10000.00');assert.equal(overview.budget.total.spent,'100.00');assert.equal(overview.budget.total.remaining,'9900.00')
 for(const id of onlyAnnual){const detail=await call('/budget-projects/'+id+'?month=2026-10');assert.equal(detail.period,'year');assert.equal(detail.month,null);assert.deepEqual(detail.months,[]);assert.equal(detail.remaining,id===102?'11650.00':'11900.00')}
 assert.equal((await call('/budget-projects/101?month=2026-10')).remaining,'9900.00')
 assert.deepEqual((await db.prepare('SELECT * FROM budgets').all()).results,before,'读取不删除或覆盖旧的月度计划')
 assert.equal((await call('/annual-budgets/2026')).categories.find(row=>row.id===102).spent,'350.00')
})
test('未设年度额度不能用旧月度额度代替，零额度会真实显示超支',async t=>{
 const {call}=await fixture(t)
 await call('/budgets/2026-10','POST',{revision:0,total:'4000',categories:onlyAnnual.map(category_id=>({category_id,limit:'1000'})),allocations:[]})
 const empty=await call('/budget-projects/102?month=2026-10');assert.equal(empty.limit,null);assert.equal(empty.remaining,null)
 await call('/annual-budgets/2026','POST',{revision:0,categories:[{category_id:102,limit:'0'}]})
 await call('/quick/flows','POST',{requestId:'annual-only-zero-flow',typeId:102,money:'500',fDate:'2026-05-15',direction:'expense',note:''})
 const detail=await call('/budget-projects/102?month=2026-10');assert.equal(detail.limit,'0.00');assert.equal(detail.remaining,'-500.00');assert.equal(detail.over,true)
})
