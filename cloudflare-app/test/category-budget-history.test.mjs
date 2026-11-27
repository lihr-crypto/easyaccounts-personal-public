import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
const script=(await build({entryPoints:[new URL('../src/worker.mjs',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser'})).outputFiles[0].text
test('删除记账分类保留历史月度及年度预算、流水和余额，仍可保存原预算项目',async t=>{
 const mf=new Miniflare({modules:true,script,compatibilityDate:'2026-07-30',d1Databases:{DB:'category-budget-history'},bindings:{AUTH_MODE:'none'}})
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB');await db.exec(executableSchema(await schemaSql()))
 await db.exec("INSERT INTO accounts(id,name,money) VALUES(1,'Generated cash',100000);\nINSERT INTO actions(id,name,handle) VALUES(15,'收入',0),(16,'支出',1);\nINSERT INTO categories(id,name,action_id) VALUES(11,'餐饮',16),(12,'交通',16);")
 const call=async(path,method='GET',body)=>{const r=await mf.dispatchFetch('https://history.local/api'+path,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data}
 const categories=[{category_id:11,limit:'10000'},{category_id:12,limit:'10000'}]
 await call('/budgets/2026-10','POST',{revision:0,total:'20000',categories,allocations:[],source_note:'preserve history'})
 await call('/annual-budgets/2026','POST',{revision:0,categories})
 await call('/quick/flows','POST',{requestId:'history-category-12345',typeId:11,money:'650',fDate:'2026-10-15',direction:'expense',note:''})
 const capture=async()=>Promise.all(['accounts','flows','budgets','annual_budgets','asset_snapshots'].map(table=>db.prepare('SELECT * FROM '+table).all().then(x=>x.results)))
 const before=await capture()
 await call('/quick/categories/11','DELETE',{revision:0})
 assert.deepEqual(await capture(),before,'删除分类不能改写任何财务记录')
 assert.equal((await call('/quick/options')).expense_categories.some(row=>row.id===11),false)
 const monthly=await call('/budget-projects/11?month=2026-10');assert.equal(monthly.remaining,'9350.00');assert.equal(monthly.transactions.length,1)
 const annual=await call('/annual-budgets/2026'),old=annual.categories.find(row=>row.id===11)
 assert.equal(old.archived,true);assert.equal(old.spent,'650.00');assert.equal(old.remaining,'9350.00');assert.equal(annual.total.remaining,'19350.00')
 await call('/annual-budgets/2026','POST',{revision:annual.revision,categories:annual.settings.categories})
 const overview=await call('/overview/2026-10')
 await call('/budgets/2026-10','POST',overview.budget.settings)
 assert.equal((await call('/budget-projects/11?year=2026')).remaining,'9350.00')
})
