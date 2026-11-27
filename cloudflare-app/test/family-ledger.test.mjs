import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {initializeFamilyLedger,familyMonth,combineFamily,saveFamilyFunding,prepareFamilyLedgers} from '../src/family-ledger.mjs'
import {createQuickFlow,quickFlowDetail,quickOptions} from '../src/quick-entry.mjs'
import {annualOverview} from '../src/annual-budget.mjs'
import {flowRows} from '../src/ledger.mjs'

const script=(await build({entryPoints:[new URL('../src/worker.mjs',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser'})).outputFiles[0].text
const schema=executableSchema(await schemaSql())
const setup={SETUP_TOKEN_PRIMARY:'generated-private-primary-code',SETUP_TOKEN_PARTNER:'generated-private-partner-code'}
async function fixture(t,{bootstrap=false}={}){
  const mf=new Miniflare({modules:true,script,compatibilityDate:'2026-07-30',d1Databases:{DB:'generated-family-owner',DB_PARTNER:'generated-family-partner'},bindings:{AUTH_MODE:'household',HOUSEHOLD_OWNER:'primary',HOUSEHOLD_SHARING:'combined',HOUSEHOLD_SETUP_ENABLED:String(bootstrap),...setup}})
  t.after(()=>mf.dispose())
  const owner=await mf.getD1Database('DB'),partner=await mf.getD1Database('DB_PARTNER')
  for(const db of [owner,partner])await db.exec(schema)
  const call=async(path,method='GET',body,token)=>{
    const response=await mf.dispatchFetch('https://family.local/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Cookie:`ledger_session=${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})})
    return {status:response.status,body:await response.json(),headers:response.headers}
  }
  const initialize=async()=>{await initializeFamilyLedger(owner,'primary');await initializeFamilyLedger(partner,'partner')}
  const register=async key=>{
    const r=await call('/auth/register','POST',{member:key,username:key+'-generated',password:'generated correct horse',setupToken:setup['SETUP_TOKEN_'+key.toUpperCase()]})
    assert.equal(r.status,200,JSON.stringify(r.body));assert.match(r.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict/)
    return r.body.data.token
  }
  const category=async(db,key)=>(await db.prepare('SELECT category_id FROM family_categories WHERE key=?').bind(key).first()).category_id
  return {mf,owner,partner,call,initialize,register,category}
}

test('两人初始化按截图独立配置，11月开始且租房不出现在预算视图',async t=>{
  const {owner,partner,initialize}=await fixture(t)
  await owner.prepare('INSERT INTO budgets(month,revision,data,updated) VALUES(?,?,?,?)').bind('2026-10',4,JSON.stringify({total:'5000',categories:[],allocations:[],source_note:'generated old plan'}),1).run()
  const before=await owner.prepare("SELECT * FROM budgets WHERE month='2026-10'").first()
  await initialize()
  assert.deepEqual(await owner.prepare("SELECT * FROM budgets WHERE month='2026-10'").first(),before)
  assert.equal((await owner.prepare('SELECT COUNT(*) n FROM flows').first()).n,0)
  assert.equal((await partner.prepare('SELECT COUNT(*) n FROM flows').first()).n,0)
  const primary=await familyMonth(owner,'primary','2026-11'),partnerMonth=await familyMonth(partner,'partner','2026-11')
  assert.deepEqual(primary.plan,{salary:280000,expenses:173000,nisa:20000,basicSavings:87000})
  assert.deepEqual(partnerMonth.plan,{salary:300000,expenses:177000,nisa:20000,basicSavings:103000})
  assert.equal(primary.categories.length,9)
  assert.equal(primary.categories.some(c=>c.key==='rent'),false)
  assert.deepEqual(primary.categories.filter(c=>c.period==='year').map(c=>c.key),['travel','furniture','discretionary','medical'])
  assert.equal((await familyMonth(owner,'primary','2026-10')).plan,null)
  const raw=await owner.prepare('SELECT * FROM family_funding ORDER BY month').all()
  assert.deepEqual(raw.results.map(r=>r.month),['2026-11','2026-12'])
  assert.equal((await initializeFamilyLedger(owner,'primary')).duplicate,true)
  assert.deepEqual((await owner.prepare('SELECT * FROM family_funding ORDER BY month').all()).results,raw.results)
  await assert.rejects(initializeFamilyLedger(owner,'partner'),/其他方案|归属/)
  assert.deepEqual(combineFamily([partnerMonth,primary]).plan,{salary:580000,expenses:350000,nisa:40000,basicSavings:190000})
})

test('归并旧音乐社交统计但不重写历史流水或余额，旧预算保持可查',async t=>{
  const {owner,initialize,category}=await fixture(t)
  await owner.exec("INSERT INTO accounts(id,name,money) VALUES(1,'Generated account',10000); INSERT INTO actions(id,name,handle) VALUES(15,'收入',0),(16,'支出',1); INSERT INTO categories(id,name,action_id) VALUES(105,'自由支出',16),(106,'音乐会 / 演唱会 / 电影',16),(107,'社交（桌游 / 吃饭 / ktv）',16),(108,'日常医疗',16),(130,'工资',15),(131,'其他收入',15);")
  await owner.exec("INSERT INTO categories(id,name,action_id) VALUES(100,'日常生活',16); INSERT INTO categories(id,name,parent) VALUES(101,'买菜 / 二人外食 / 日用品',100);")
  await owner.exec("INSERT INTO categories(id,name,action_id) VALUES(120,'收入来源',15); UPDATE categories SET parent=120 WHERE id IN(130,131);")
  for(const [i,typeId] of [106,107,108].entries())await createQuickFlow(owner,{requestId:'generated-legacy-'+i,direction:'expense',typeId,money:'100',fDate:'2026-11-05',note:'Generated'})
  await createQuickFlow(owner,{requestId:'generated-legacy-salary',direction:'income',typeId:130,money:'2000',fDate:'2026-11-01',note:''})
  await createQuickFlow(owner,{requestId:'generated-other-income',direction:'income',typeId:131,money:'5000',fDate:'2026-11-01',note:''})
  const raw=(await owner.prepare('SELECT * FROM flows ORDER BY id').all()).results,balance=await owner.prepare('SELECT * FROM accounts').all()
  await initialize()
  assert.deepEqual((await owner.prepare('SELECT * FROM flows ORDER BY id').all()).results,raw)
  assert.deepEqual((await owner.prepare('SELECT * FROM accounts').all()).results,balance.results)
  const summary=await familyMonth(owner,'primary','2026-11')
  assert.equal(summary.actual.salary,2000,'其他收入不冒充工资')
  assert.equal(summary.actual.expenses,300)
  assert.equal(summary.categories.length,9,'旧的空分组和租房不会变成额外预算项目')
  assert.equal((await quickOptions(owner,'2026-11')).expense_categories.length,10)
  assert((await quickOptions(owner,'2026-11')).income_categories.some(c=>c.name==='其他收入'))
  assert.equal((await owner.prepare('SELECT archived FROM categories WHERE id=100').first()).archived,1)
  assert.equal(summary.actual.basicSavings,null,'未填写实际NISA不臆测储蓄')
  const free=await category(owner,'discretionary')
  assert.equal(summary.categories.find(c=>c.key==='discretionary').spent,200)
  assert.equal((await annualOverview(owner,2026)).categories.find(c=>c.id===free).spent,'200.00')
  assert.equal((await flowRows(owner,{types:[free]})).length,2)
  const detail=await quickFlowDetail(owner,1)
  assert.equal(detail.typeId,free);assert.equal(detail.can_edit,true)
})

test('未知活动分类与并发预算修改会阻止初始化并整批回滚',async t=>{
  const {owner}=await fixture(t)
  await owner.exec("INSERT INTO actions(id,name,handle) VALUES(16,'支出',1); INSERT INTO categories(id,name,action_id) VALUES(15,'Unreviewed generated category',16);")
  await assert.rejects(initializeFamilyLedger(owner,'primary'),/未确认/)
  assert.equal(await owner.prepare('SELECT * FROM household_ledger').first(),null)
  assert.equal(await owner.prepare('SELECT * FROM family_plan_state').first(),null)
  await owner.prepare("UPDATE categories SET name='医疗'").run()
  let writes=0
  const racing={prepare:sql=>owner.prepare(sql),async batch(statements){if(++writes===2)await owner.prepare("UPDATE categories SET name='Changed concurrently'").run();return owner.batch(statements)}}
  await assert.rejects(initializeFamilyLedger(racing,'primary'))
  assert.equal((await owner.prepare('SELECT name FROM categories').first()).name,'Changed concurrently')
  assert.equal(await owner.prepare('SELECT * FROM family_plan_state').first(),null)
  assert.equal(await owner.prepare('SELECT * FROM household_ledger').first(),null)
})

test('双人HTTP入口隔离全部账本操作，合计只读且不能指定他人',async t=>{
  const {owner,partner,call,initialize,register,category,mf}=await fixture(t)
  await initialize()
  assert.equal((await call('/quick/options')).status,401)
  const p=await register('primary'),y=await register('partner')
  for(const [token,db,money] of [[p,owner,'100'],[y,partner,'200']]){
    const r=await call('/quick/flows','POST',{requestId:'generated-same-request-key',direction:'expense',typeId:await category(db,'groceries'),money,fDate:'2026-11-01',note:'Generated personal record'},token)
    assert.equal(r.status,200,JSON.stringify(r.body))
  }
  const own=await call('/flow/getFlowListMain/3/0/2026-11','GET',null,p),other=await call('/flow/getFlowListMain/3/0/2026-11','GET',null,y)
  assert.equal(own.body.data.flows[0].money,'100.00');assert.equal(other.body.data.flows[0].money,'200.00')
  const combined=await call('/family/overview?month=2026-11&scope=all','GET',null,p)
  assert.equal(combined.status,200,JSON.stringify(combined.body));assert.equal(combined.body.totals.actual.expenses,300)
  assert.equal((await call('/quick/options?member=partner','GET',null,p)).status,403)
  const stalePage=await mf.dispatchFetch('https://family.local/api/quick/flows',{method:'POST',headers:{Cookie:`ledger_session=${y}`,'X-Ledger-Member':'primary','Content-Type':'application/json'},body:JSON.stringify({requestId:'generated-stale-tab-write',direction:'expense',typeId:await category(partner,'groceries'),money:'999',fDate:'2026-11-01',note:''})})
  assert.equal(stalePage.status,401)
  assert.equal((await partner.prepare('SELECT COUNT(*) n FROM flows').first()).n,1,'旧标签页不能把旧成员表单写进新成员账本')
  const funding={revision:1,salaryBudget:280000,nisaBudget:20000,nisaActual:0}
  assert.equal((await call('/family/funding/2026-11?scope=all','PUT',funding,p)).status,403)
  assert.equal((await call('/family/funding/2026-11','PUT',{...funding,member:'partner'},p)).status,403)
  assert.equal((await call('/family/funding/2026-11','PUT',funding,p)).status,200)
  assert.equal((await familyMonth(partner,'partner','2026-11')).actual.nisa,null)
  const config=await(await mf.dispatchFetch('https://family.local/config.js',{headers:{Cookie:`ledger_session=${y}`}})).text()
  assert.match(config,/"memberKey":"partner"/);assert.match(config,/"loginRequired":true/)
  assert.equal((await call('/auth/logout','POST',{},p)).status,200)
  assert.equal((await call('/quick/options','GET',null,p)).status,401)
  assert.equal((await call('/quick/options','GET',null,y)).status,200)
})

test('实际NISA与工资计划可修改，储蓄只减一次且保留负值，过期版本不覆盖',async t=>{
  const {owner,partner,initialize,category}=await fixture(t);await initialize()
  await createQuickFlow(owner,{requestId:'generated-savings-income',direction:'income',typeId:await category(owner,'salary'),money:'1000',fDate:'2026-11-01',note:''})
  await createQuickFlow(owner,{requestId:'generated-savings-expense',direction:'expense',typeId:await category(owner,'medical'),money:'800',fDate:'2026-11-02',note:''})
  const balance=(await owner.prepare('SELECT money FROM accounts').first()).money
  await saveFamilyFunding(owner,'2026-11',{revision:1,salaryBudget:280000,nisaBudget:20000,nisaActual:500})
  const summary=await familyMonth(owner,'primary','2026-11');assert.equal(summary.actual.basicSavings,-300)
  assert.equal((await owner.prepare('SELECT money FROM accounts').first()).money,balance,'投资分配不伪造消费或再次扣余额')
  await assert.rejects(saveFamilyFunding(owner,'2026-11',{revision:1,salaryBudget:1,nisaBudget:1,nisaActual:0}),/已修改/)
  await assert.rejects(saveFamilyFunding(owner,'2026-10',{revision:0,salaryBudget:1,nisaBudget:1,nisaActual:0}),/先配置/)
  await assert.rejects(saveFamilyFunding(owner,'2026-11',{revision:2,salaryBudget:1,nisaBudget:1,nisaActual:-1}),/非负/)
  await assert.rejects(saveFamilyFunding(owner,'2026-11',{revision:2,salaryBudget:1,nisaBudget:1,nisaActual:'1.5'}),/整数/)
  const total=combineFamily([summary,await familyMonth(partner,'partner','2026-11')])
  assert.equal(total.actual.basicSavings,null)
})

test('首次准备需显式开启与私有初始化码，准备不复制历史账目',async t=>{
  const {owner,partner}=await fixture(t)
  const env={AUTH_MODE:'household',HOUSEHOLD_OWNER:'primary',HOUSEHOLD_SETUP_ENABLED:'true',DB:owner,DB_PARTNER:partner,...setup}
  const body={member:'primary',username:'generated-primary',password:'generated correct horse',setupToken:setup.SETUP_TOKEN_PRIMARY}
  await assert.rejects(prepareFamilyLedgers({...env,HOUSEHOLD_SETUP_ENABLED:'false'},body),/未启用/)
  await assert.rejects(prepareFamilyLedgers(env,{...body,setupToken:'wrong'}),/初始化码/)
  assert.equal(await owner.prepare('SELECT * FROM household_ledger').first(),null)
  await prepareFamilyLedgers(env,body)
  assert.equal((await owner.prepare('SELECT member_key FROM household_ledger').first()).member_key,'primary')
  assert.equal((await partner.prepare('SELECT member_key FROM household_ledger').first()).member_key,'partner')
  assert.equal((await partner.prepare('SELECT COUNT(*) n FROM flows').first()).n,0)
  assert.equal((await owner.prepare('SELECT COUNT(*) n FROM household_users').first()).n,0,'财务准备不代替本人创建密码')
})

test('启用首次准备时真实注册HTTP流程先准备双方并发放独立会话',async t=>{
  const {owner,partner,call,register}=await fixture(t,{bootstrap:true})
  const invalid=await call('/auth/register','POST',{member:'primary',username:'generated-user',password:'generated correct horse',setupToken:'wrong'})
  assert.equal(invalid.status,403)
  assert.equal(await owner.prepare('SELECT * FROM household_ledger').first(),null)
  const token=await register('primary')
  assert.equal((await call('/me','GET',null,token)).body.member.key,'primary')
  const partnerToken=await register('partner')
  assert.equal((await call('/me','GET',null,partnerToken)).body.member.key,'partner')
  assert.equal((await owner.prepare('SELECT COUNT(*) n FROM flows').first()).n,0)
  assert.equal((await partner.prepare('SELECT COUNT(*) n FROM flows').first()).n,0)
})

test('同一账本并发首次准备只应用一次，不重置已提交的计划',async t=>{
  const {owner}=await fixture(t)
  const results=await Promise.all([initializeFamilyLedger(owner,'primary'),initializeFamilyLedger(owner,'primary')])
  assert.equal(results.filter(r=>!r.duplicate).length,1)
  assert.equal((await owner.prepare('SELECT revision FROM family_funding LIMIT 1').first()).revision,1)
  assert.equal((await owner.prepare('SELECT COUNT(*) n FROM family_categories').first()).n,11)
})
