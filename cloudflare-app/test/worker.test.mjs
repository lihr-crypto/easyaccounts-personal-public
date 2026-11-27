import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
const root=new URL('../',import.meta.url)
const bundled=await build({entryPoints:[fileURLToPath(new URL('src/worker.mjs',root))],bundle:true,write:false,format:'esm',platform:'browser'})
const schema=await schemaSql()
const setupToken='generated-local-setup-token-only'
async function fixture(t,authMode){
  const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'ledger'},bindings:{SETUP_TOKEN:setupToken,...(authMode===undefined?{}:{AUTH_MODE:authMode})}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB')
  const lines=executableSchema(schema)
  await db.exec(lines)
  const call=async(path,method='GET',body,token,origin)=>{
    const response=await mf.dispatchFetch('http://ledger.local/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:token}:{}),...(origin?{Origin:origin}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})})
    return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')}
  }
  let token
  if(authMode==='none'){
    await db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES(1,?,?,?)').bind('original-owner','fixture-salt','fixture-hash').run()
  }else{
    const register=await call('/auth/register','POST',{username:'localuser',password:'generated-password-12345',setupToken})
    assert.equal(register.status,200,JSON.stringify(register.body))
    token=register.body.data.token
  }
  await db.exec("INSERT INTO accounts(id,name,money,account_type) VALUES(1,'现金',10000,0),(2,'银行',200000,0),(3,'信用卡',-20000,1);\nINSERT INTO actions(id,name,handle,exempt,exempt_mode) VALUES(15,'收入',0,0,0),(16,'支出',1,0,0),(17,'还款',2,0,0),(18,'豁免收入',0,1,0);\nINSERT INTO categories(id,name,action_id,parent) VALUES(10,'日常生活',16,-1),(11,'餐饮',NULL,10),(12,'工资',15,-1),(13,'还款',17,-1),(14,'豁免',18,-1);")
  return {db,call,token,mf}
}
const expense=(requestId='local-request-123456')=>({requestId,money:'650',fDate:'2026-10-15',accountId:1,actionId:16,typeId:11,note:'生成的隔离测试'})
test('免登录模式可直接读写，忽略旧令牌且保留校验、跨站拦截和原账号',async t=>{
  const {call,db,mf}=await fixture(t,'none')
  for(const path of ['/overview/2026-10','/options','/flow/getFlowListMain/3/0/2026-10','/drafts'])assert.equal((await call(path)).status,200,path)
  assert.equal((await call('/overview/2026-10','GET',undefined,'expired-token')).status,200)
  assert.equal((await call('/home/getVersion')).body.data.auth.enable,false)
  assert.equal((await call('/auth/register','POST',{})).status,405)
  assert.equal((await call('/auth/login','POST',{})).status,405)
  assert.equal((await call('/auth/logout','POST',{})).status,200)
  assert.equal((await call('/flow/addFlow','POST',{...expense(),money:'1.5'})).status,400)
  assert.equal((await call('/flow/addFlow','POST',expense(),undefined,'https://elsewhere.example')).status,403)
  const created=await call('/flow/addFlow','POST',expense(),undefined,'http://ledger.local')
  assert.equal(created.status,200)
  const id=created.body.data.id
  const edit=await call('/flow/updateFlow/'+id,'PUT',{...expense(),money:'750',revision:1})
  assert.equal(edit.status,200)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9250)
  assert.equal((await call('/flow/deleteFlow/'+id,'DELETE')).status,200)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
  assert.deepEqual(await db.prepare('SELECT * FROM users').first(),{id:1,username:'original-owner',salt:'fixture-salt',password_hash:'fixture-hash'})
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n,0)
  const config=await mf.dispatchFetch('https://ledger.local/config.js')
  assert.equal(config.status,200);assert.equal(config.headers.get('cache-control'),'no-store')
  assert.match(await config.text(),/"loginRequired":false/)
})
test('只有明确配置 none 才免登录，错误配置或查询参数不会关闭登录',async t=>{
  const {call,mf}=await fixture(t,'false')
  assert.equal((await call('/overview/2026-10?AUTH_MODE=none')).status,401)
  assert.equal((await call('/overview/2026-10','GET',undefined,'expired-token')).status,401)
  const config=await mf.dispatchFetch('http://ledger.local/config.js')
  assert.match(await config.text(),/"loginRequired":true/)
})
test('手机版统计接受实际日期范围，月末后流水不混入且拒绝无效日期',async t=>{
  const {call,token}=await fixture(t)
  await call('/flow/addFlow','POST',expense('analysis-20261015'),token)
  await call('/flow/addFlow','POST',{...expense('analysis-20261016'),money:'200',fDate:'2026-10-16'},token)
  const query=body=>call('/analysis/v2/getAnalysisTypeList','POST',body,token)
  const daily=await query({start:'2026-10-01',end:'2026-10-15'})
  assert.equal(daily.status,200);assert.equal(daily.body.data.totalOut,'650.00')
  assert.equal((await query({start:'2026-10',end:'2026-10'})).body.data.totalOut,'850.00')
  assert.equal((await query({start:'2026-02-30',end:'2026-10-15'})).status,400)
  assert.equal((await query({start:'2026-10-16',end:'2026-10-15'})).status,400)
})
test('D1 日元记账拒绝小数和缺失编号，并发重试只扣款一次',async t=>{
  const {call,token,db}=await fixture(t)
  assert.equal((await call('/flow/addFlow','POST',{...expense(),money:'650.50'},token)).status,400)
  assert.equal((await call('/flow/addFlow','POST',{...expense(),requestId:undefined},token)).status,400)
  const concurrent=await Promise.all(Array.from({length:6},()=>call('/flow/addFlow','POST',expense(),token)))
  assert(concurrent.every(r=>r.status===200),JSON.stringify(concurrent))
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9350)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n,1)
  assert.equal((await call('/flow/addFlow','POST',{...expense(),money:'900'},token)).status,409)
})
test('还款、豁免与收入保留原记账语义，删除和已删除请求重放不重复改余额',async t=>{
  const {call,token,db}=await fixture(t)
  const saved=await call('/flow/addFlow','POST',expense(),token)
  await call('/flow/addFlow','POST',{...expense('local-transfer-12345'),money:'5000',accountId:2,accountToId:3,actionId:17,typeId:13},token)
  await call('/flow/addFlow','POST',{...expense('local-income-1234567'),money:'250000',accountId:2,actionId:15,typeId:12},token)
  await call('/flow/addFlow','POST',{...expense('local-exempt-1234567'),money:'1000',actionId:18,typeId:14},token)
  const summary=(await call('/overview/2026-10','GET',undefined,token)).body
  assert.equal(summary.code,0,'原 Vue 的 Axios 适配器必须识别成功响应')
  assert.equal(summary.spent,'650.00');assert.equal(summary.income,'250000.00');assert.equal(summary.excluded_transactions,2)
  assert.equal(summary.liabilities,'15000.00');assert.equal(summary.exempt_amount,'1000.00')
  assert.equal((await call('/flow/deleteFlow/'+saved.body.data.id,'DELETE',{},token)).status,200)
  await call('/flow/deleteFlow/'+saved.body.data.id,'DELETE',{},token)
  const replay=await call('/flow/addFlow','POST',expense(),token)
  assert.equal(replay.body.data.deleted,true)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,11000)
})
test('预算与投资储蓄保持独立，过期页面及非法分类不能覆盖或写入流水',async t=>{
  const {call,token,db}=await fixture(t)
  const budget={revision:0,total:'190000',categories:[{category_id:11,limit:'29000',note:'月度餐饮'}],allocations:[{name:'NISA',kind:'investment',amount:'30000'},{name:'基本储蓄',kind:'savings',amount:'30000'}]}
  assert.equal((await call('/budgets/2026-10','POST',budget,token)).status,200)
  assert.equal((await call('/budgets/2026-10','POST',budget,token)).status,409)
  assert.equal((await call('/budgets/2026-11','POST',{...budget,total:'1.50'},token)).status,400)
  assert.equal((await call('/budgets/2026-11','POST',{...budget,categories:[{category_id:10,limit:'100'}]},token)).status,400)
  const summary=(await call('/overview/2026-10','GET',undefined,token)).body
  assert.equal(summary.budget.total.remaining,'190000.00')
  assert.equal(summary.budget.allocation_plan.planned_total,'250000.00')
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n,0)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
})
test('认证、跨站写入、单用户初始化和未适配入口均明确拒绝',async t=>{
  const {call,token,db}=await fixture(t)
  assert.equal((await call('/account/getAccount')).status,401)
  assert.equal((await call('/account/getAccount','GET',undefined,'wrong-token')).status,401)
  assert.equal((await call('/flow/addFlow','POST',expense(),token,'https://untrusted.example')).status,403)
  assert.equal((await call('/auth/register','POST',{username:'another',password:'generated-password-12345',setupToken})).status,409)
  assert.equal((await call('/flow/makeExcel/2026-10','GET',undefined,token)).status,501)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n,0)
})
test('草稿预览不入账，确认才保存且日期、叶子分类和合法账户必填',async t=>{
  const {call,token,db}=await fixture(t)
  const draft=(await call('/drafts/manual','POST',{},token)).body.draft_id
  assert.equal((await call('/drafts','GET',undefined,token)).body.drafts[0].draft_id,draft)
  const payload={draft_id:draft,confirmed:true,merchant:'便利店',amount:'650',currency:'JPY',date:'2026-10-15',type:'expense',account_id:1,category_id:11}
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows').first()).n,0)
  for(const patch of [{confirmed:false},{date:'2026-02-30'},{category_id:10},{account_id:999},{currency:'CNY'}])assert.equal((await call('/transactions','POST',{...payload,...patch},token)).status,400)
  assert.equal((await call('/transactions','POST',payload,token)).status,200)
  assert.equal((await call('/transactions','POST',{draft_id:draft,confirmed:true,retry:true},token)).body.duplicate,true)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9350)
  assert.equal((await call('/drafts','GET',undefined,token)).body.drafts.length,0)
})
test('原版分类查询保留编号与分组，直接数据库写入也拒绝小数日元',async t=>{
  const {call,token,db}=await fixture(t)
  const groups=(await call('/type/getTypeByActionId/16','GET',undefined,token)).body.data
  assert.equal(groups[0].id,10);assert.equal(groups[0].childrenTypes[0].id,11)
  assert.equal((await call('/type/getTypeSingle/11','GET',undefined,token)).body.data.id,11)
  const details=await call('/flow/getFlow/999','GET',undefined,token);assert.equal(details.status,404)
  await assert.rejects(db.prepare('UPDATE accounts SET money=0.001 WHERE id=1').run())
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
})
test('初始化码与登录限流保护私人账本，退出后旧会话不能访问',async t=>{
  const {call,token}=await fixture(t)
  assert.equal((await call('/auth/register','POST',{username:'another',password:'generated-password-12345',setupToken:'wrong'})).status,403)
  for(let i=0;i<5;i++)assert.equal((await call('/auth/login','POST',{username:'localuser',password:'wrong-password-12345'})).status,401)
  assert.equal((await call('/auth/login','POST',{username:'localuser',password:'generated-password-12345'})).status,429)
  assert.equal((await call('/auth/logout','POST',{},token)).status,200)
  assert.equal((await call('/account/getAccount','GET',undefined,token)).status,401)
})
test('各类收支与四种转账豁免在保存、删除后准确恢复两个账户',async t=>{
  const {call,token,db}=await fixture(t)
  const variants=[[0,0,0],[1,0,0],[0,1,0],[1,1,0],[2,0,0],[2,1,1],[2,1,2],[2,1,3]]
  for(let index=0;index<variants.length;index++){
    const [handle,exempt,mode]=variants[index],actionId=30+index,typeId=50+index
    await db.prepare('INSERT INTO actions(id,name,handle,exempt,exempt_mode) VALUES(?,?,?,?,?)').bind(actionId,'生成测试',handle,exempt,mode).run()
    await db.prepare('INSERT INTO categories(id,name,action_id) VALUES(?,?,?)').bind(typeId,'生成分类',actionId).run()
    const response=await call('/flow/addFlow','POST',{...expense('exemption-variant-'+index),actionId,typeId,accountToId:handle===2?2:undefined},token)
    assert.equal(response.status,200,JSON.stringify(response.body))
    const cash=await db.prepare('SELECT money,exempt_money FROM accounts WHERE id=1').first(),bank=await db.prepare('SELECT money,exempt_money FROM accounts WHERE id=2').first()
    assert.equal(cash.money,10000+(handle===0?650:-650))
    assert.equal(bank.money,200000+(handle===2?650:0))
    assert.equal(cash.exempt_money,handle===2?([1,3].includes(mode)?-650:0):(exempt?(handle===0?650:-650):0))
    assert.equal(bank.exempt_money,handle===2&&[2,3].includes(mode)?650:0)
    await call('/flow/deleteFlow/'+response.body.data.id,'DELETE',{},token)
    assert.deepEqual(await db.prepare('SELECT money,exempt_money FROM accounts WHERE id=1').first(),{money:10000,exempt_money:0})
    assert.deepEqual(await db.prepare('SELECT money,exempt_money FROM accounts WHERE id=2').first(),{money:200000,exempt_money:0})
  }
})
test('原版 Axios 的空 DELETE 请求可删除，非法 JSON 不产生流水',async t=>{
  const {call,token,db,mf}=await fixture(t)
  const saved=await call('/flow/addFlow','POST',expense(),token)
  const removed=await mf.dispatchFetch('http://ledger.local/api/flow/deleteFlow/'+saved.body.data.id,{method:'DELETE',headers:{Authorization:token}})
  assert.equal(removed.status,200)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
  const invalid=await mf.dispatchFetch('http://ledger.local/api/flow/addFlow',{method:'POST',headers:{Authorization:token,'Content-Type':'application/json'},body:'{invalid'})
  assert.equal(invalid.status,400)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM flows WHERE disabled=0').first()).n,0)
})
test('编辑金额、账户和月份原子回退旧余额，重试不重复扣款',async t=>{
  const {call,token,db}=await fixture(t)
  const id=(await call('/flow/addFlow','POST',expense(),token)).body.data.id
  assert.equal((await call('/flow/getFlow/'+id,'GET',undefined,token)).body.data.revision,1)
  const replacement={...expense(),money:'900',accountId:2,fDate:'2026-11-01',revision:1}
  const saved=await call('/flow/updateFlow/'+id,'PUT',replacement,token);assert.equal(saved.status,200)
  assert.equal(saved.body.data.revision,2)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=2').first()).money,199100)
  assert.equal((await call('/overview/2026-10','GET',undefined,token)).body.spent,'0.00')
  assert.equal((await call('/overview/2026-11','GET',undefined,token)).body.spent,'900.00')
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',replacement,token)).body.data.duplicate,true)
  assert.equal((await call('/flow/addFlow','POST',expense(),token)).body.data.duplicate,true)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=2').first()).money,199100)
  await call('/flow/deleteFlow/'+id,'DELETE',undefined,token)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=2').first()).money,200000)
})
test('编辑并发重试和过期版本受保护，小数或分组分类不能保存',async t=>{
  const {call,token,db}=await fixture(t)
  const id=(await call('/flow/addFlow','POST',expense(),token)).body.data.id
  const body={...expense(),money:'750',revision:1}
  const results=await Promise.all(Array.from({length:4},()=>call('/flow/updateFlow/'+id,'PUT',body,token)))
  assert(results.every(row=>row.status===200),JSON.stringify(results))
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9250)
  assert.equal((await db.prepare('SELECT revision FROM flows WHERE id=?').bind(id).first()).revision,2)
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',{...body,money:'800'},token)).status,409)
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',{...body,money:'800.25',revision:2},token)).status,400)
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',{...body,typeId:10,revision:2},token)).status,400)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9250)
})
test('编辑收支方向、转账与豁免后，删除仍恢复最初余额',async t=>{
  const {call,token,db}=await fixture(t)
  const id=(await call('/flow/addFlow','POST',{...expense(),money:'1000',actionId:18,typeId:14},token)).body.data.id
  assert.deepEqual(await db.prepare('SELECT money,exempt_money FROM accounts WHERE id=1').first(),{money:11000,exempt_money:1000})
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',{...expense(),money:'200',revision:1},token)).status,200)
  assert.deepEqual(await db.prepare('SELECT money,exempt_money FROM accounts WHERE id=1').first(),{money:9800,exempt_money:0})
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',{...expense(),money:'500',accountId:2,accountToId:3,actionId:17,typeId:13,revision:2},token)).status,200)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=2').first()).money,199500)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=3').first()).money,-19500)
  assert.equal((await call('/overview/2026-10','GET',undefined,token)).body.spent,'0.00')
  await call('/flow/deleteFlow/'+id,'DELETE',undefined,token)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=2').first()).money,200000)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=3').first()).money,-20000)
})
test('删除与编辑竞争不会复活流水或遗留额外扣款',async t=>{
  const {call,token,db}=await fixture(t)
  const id=(await call('/flow/addFlow','POST',expense(),token)).body.data.id
  const results=await Promise.all([call('/flow/updateFlow/'+id,'PUT',{...expense(),money:'750',revision:1},token),call('/flow/deleteFlow/'+id,'DELETE',undefined,token)])
  assert([200,409].includes(results[0].status));assert.equal(results[1].status,200)
  assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,10000)
  assert.equal((await db.prepare('SELECT disabled FROM flows WHERE id=?').bind(id).first()).disabled,1)
  assert.equal((await call('/flow/updateFlow/'+id,'PUT',{...expense(),money:'900',revision:1},token)).status,409)
})
