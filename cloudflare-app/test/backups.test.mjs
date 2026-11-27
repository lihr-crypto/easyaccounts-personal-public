import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {fileURLToPath} from 'node:url'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {exportBackup,previewBackup,restoreBackup,validateBackup} from '../src/backups.mjs'
import {hash} from '../src/money.mjs'
const bundled=await build({entryPoints:[fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'})
async function fixture(t){
 const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'backup-generated'},bindings:{AUTH_MODE:'none'}});t.after(()=>mf.dispose())
 const db=await mf.getD1Database('DB');await db.exec(executableSchema(await schemaSql()))
 await db.exec("INSERT INTO users(id,username,salt,password_hash) VALUES(1,'private-user','private-salt','private-password-hash'); INSERT INTO sessions(token_hash,username,expires) VALUES('private-token','private-user',9999999999999); INSERT INTO accounts(id,name,money) VALUES(1,'Generated account',10000); INSERT INTO actions(id,name,handle) VALUES(15,'收入',0),(16,'支出',1); INSERT INTO categories(id,name,action_id) VALUES(105,'Generated food',16),(131,'Generated income',15)")
 const call=async(path,method='GET',body,origin)=>{const res=await mf.dispatchFetch('https://backup.local/api'+path,{method,headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,body:await res.json()}}
 await call('/quick/flows','POST',{requestId:'generated-backup-flow',direction:'expense',typeId:105,money:'650',fDate:'2026-10-15',note:'Generated note'})
 await call('/budgets/2026-10','POST',{revision:0,total:'5000',categories:[{category_id:105,limit:'5000',note:'Generated budget'}],allocations:[{name:'Generated savings',kind:'savings',amount:'1000'}],source_note:'Generated source'})
 await call('/annual-budgets/2026','POST',{revision:0,categories:[{category_id:105,limit:'12000'}],source_note:'Generated annual source'})
 const dump=async()=>{const {backup}=await exportBackup(db);return backup.data}
 return {db,mf,call,dump}
}
async function householdFixture(t,memberKey='primary'){
 const base=await fixture(t),{db}=base
 await db.exec(`INSERT INTO household_ledger(id,member_key) VALUES(1,'${memberKey}');
 INSERT INTO household_users(member_key,username,salt,password_hash) VALUES('${memberKey}','${memberKey}-household-user','household-salt','household-password-hash');
 INSERT INTO household_sessions(token_hash,member_key,expires) VALUES('${'a'.repeat(64)}','${memberKey}',9999999999999);
 INSERT INTO categories(id,name,action_id,archived) VALUES(106,'Generated legacy food',16,1);
 INSERT INTO family_categories(key,category_id,group_name) VALUES('travel',105,'variable'),('salary',131,'income');
 INSERT INTO category_budget_policies(category_id,period) VALUES(105,'year');
 INSERT INTO family_category_aliases(source_id,target_id) VALUES(106,105);
 INSERT INTO family_funding(month,revision,salary_budget,nisa_budget,nisa_actual) VALUES('2026-10',1,280000,20000,NULL);
 INSERT INTO family_plan_state(id,member_key,year,start_month,guard) VALUES(1,'${memberKey}',2026,'2026-10',1);`)
 return base
}
const clone=value=>JSON.parse(JSON.stringify(value))
async function requestFor(db,backup,id='generated-restore-request'){
 const p=await previewBackup(db,backup);return {backup,expectedSnapshot:p.snapshot,backupHash:p.backupHash,requestId:id,confirmed:true}
}

test('导出只含业务白名单，预览只读且带真实数量和净资产',async t=>{
 const {db,call,dump}=await fixture(t),before=await dump(),out=await call('/backups/export')
 assert.equal(out.status,200);assert.equal(out.body.backup.format,'easyaccounts-personal');assert.equal(out.body.backup.version,4);assert.equal(out.body.backup.memberKey,null)
 assert.equal(out.body.backup.data.flows.length,1);assert.equal(out.body.backup.data.accounts[0].money,9350)
 const raw=JSON.stringify(out.body.backup);for(const secret of ['private-user','private-salt','private-password-hash','private-token','password_hash','sessions','household_users','household_sessions','household_ledger','login_limits','backup_restore_requests'])assert(!raw.includes(secret))
 const preview=await call('/backups/preview','POST',{backup:out.body.backup});assert.equal(preview.status,200);assert.equal(preview.body.preview.incoming.counts.flows,1);assert.equal(preview.body.preview.incoming.netAssets,'9350.00')
 assert.equal(preview.body.snapshot,out.body.snapshot);assert.deepEqual(await dump(),before)
})

test('错误版本/币种/列/重复编号/日期/引用/循环和预算结构在预览拒绝且不写入',async t=>{
 const {db,call,dump}=await fixture(t),base=(await exportBackup(db)).backup,before=await dump()
 const changes=[b=>b.version=5,b=>b.currency='CNY',b=>b.exportedAt='2026-02-31T00:00:00.000Z',b=>b.data.users=[],b=>b.data.flows[0].sql='DROP TABLE flows',b=>b.data.flows.push(clone(b.data.flows[0])),b=>b.data.flows[0].account_id=999,b=>b.data.flows[0].fdate='2026-02-31',b=>b.data.categories[0].parent=b.data.categories[0].id,b=>b.data.budgets[0].data='null',b=>b.data.flows[0].money=1000000000001,b=>b.data.flows[0].handle=0,b=>b.data.annual_budgets[0].data=JSON.stringify({categories:[{category_id:105,limit:'12000',note:{invalid:true}}]}),b=>b.data.budgets[0].data=JSON.stringify({total:'1',categories:[{category_id:105,limit:'5000'}]}),b=>b.data.annual_budgets[0].data=JSON.stringify({categories:[],source_note:{invalid:true}})]
 for(const change of changes){const b=clone(base);change(b);assert.equal((await call('/backups/preview','POST',{backup:b})).status,400)}
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0);assert.deepEqual(await dump(),before)
 assert.throws(()=>validateBackup({...base,data:{...base.data,templates:Array.from({length:12},(_,i)=>({id:i+1,data:JSON.stringify({note:'x'.repeat(900000)})}))}}),/10 MiB/)
})

test('恢复完整快照不重复扣账，保留备注/历史快照/归档和身份数据',async t=>{
 const {db,call,dump}=await fixture(t)
 await call('/flow/deleteFlow/1','DELETE')
 await db.prepare('UPDATE categories SET archived=1 WHERE id=105').run()
 await db.prepare('UPDATE accounts SET disabled=1 WHERE id=1').run()
 const original=(await exportBackup(db)).backup
 // Make a different current ledger without losing references during setup.
 await db.prepare('UPDATE accounts SET disabled=0,money=22222 WHERE id=1').run()
 await db.prepare('UPDATE categories SET archived=0 WHERE id=105').run()
 const body=await requestFor(db,original)
 const res=await call('/backups/restore','POST',body);assert.equal(res.status,200,JSON.stringify(res.body));assert.equal(res.body.duplicate,false)
 assert.deepEqual(await dump(),original.data)
 assert.deepEqual(await db.prepare('SELECT username,salt,password_hash FROM users').first(),{username:'private-user',salt:'private-salt',password_hash:'private-password-hash'})
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n,1)
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger'").first()).n,11)
})

test('恢复活跃流水后余额等于快照，重放不会覆盖恢复后新增的内容',async t=>{
 const {db,call,dump}=await fixture(t),backup=(await exportBackup(db)).backup
 await db.prepare('UPDATE accounts SET money=50000').run()
 const body=await requestFor(db,backup)
 assert.equal((await call('/backups/restore','POST',body)).status,200)
 assert.equal((await db.prepare('SELECT money FROM accounts WHERE id=1').first()).money,9350)
 await call('/quick/flows','POST',{requestId:'generated-after-restore',direction:'expense',typeId:105,money:'100',fDate:'2026-10-16',note:'After restore'})
 const after=await dump(),replay=await call('/backups/restore','POST',body);assert.equal(replay.status,200);assert.equal(replay.body.duplicate,true);assert.deepEqual(await dump(),after)
 const other=clone(body);other.backup.exportedAt='2026-01-01T00:00:00.000Z';other.backupHash=(await previewBackup(db,other.backup)).backupHash
 assert.equal((await call('/backups/restore','POST',other)).status,409)
})

test('预览后的新记账使恢复失效，未确认或文件变化也不能写入',async t=>{
 const {db,call,dump}=await fixture(t),backup=(await exportBackup(db)).backup,body=await requestFor(db,backup)
 assert.equal((await call('/backups/restore','POST',{...body,confirmed:false})).status,400)
 assert.equal((await call('/backups/restore','POST',{...body,backupHash:'changed'})).status,409)
 await db.prepare("UPDATE flows SET note='Changed after preview' WHERE id=1").run()
 const before=await dump();assert.equal((await call('/backups/restore','POST',body)).status,409);assert.deepEqual(await dump(),before)
 assert.equal((await call('/backups/restore','POST',body,'https://external.invalid')).status,403)
})

test('读写之间的并发修改由事务内快照断言拦截，整批回滚',async t=>{
 const {db,dump}=await fixture(t),backup=(await exportBackup(db)).backup,body=await requestFor(db,backup)
 let raced=false,batches=0
 const racing={prepare:sql=>db.prepare(sql),async batch(statements){if(++batches===2){raced=true;await db.prepare("UPDATE flows SET note='Concurrent edit' WHERE id=1").run()}return db.batch(statements)}}
 await assert.rejects(restoreBackup(racing,body),/预览后已变化/);assert(raced)
 assert.equal((await dump()).flows[0].note,'Concurrent edit');assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0)
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger'").first()).n,11)
})

test('模拟写入中途失败会回滚内容、凭据和触发器',async t=>{
 const {db,dump}=await fixture(t),backup=(await exportBackup(db)).backup,body=await requestFor(db,backup),before=await dump()
 let batches=0
 const failing={prepare:sql=>db.prepare(sql),batch(statements){if(++batches===2)statements.splice(8,0,db.prepare("INSERT INTO ledger_profile(id,currency) VALUES(2,'JPY')"));return db.batch(statements)}}
 await assert.rejects(restoreBackup(failing,body))
 assert.deepEqual(await dump(),before);assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0)
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger'").first()).n,11)
})

test('并发相同恢复请求最多执行一次',async t=>{
 const {db,dump}=await fixture(t),backup=(await exportBackup(db)).backup,body=await requestFor(db,backup)
 const results=await Promise.all([restoreBackup(db,body),restoreBackup(db,body)])
 assert(results.every(r=>r.restored));assert.equal(results.filter(r=>!r.duplicate).length,1)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,1);assert.deepEqual(await dump(),backup.data)
})

test('备份中的文本只作为绑定值，不执行文件里的 SQL 字样',async t=>{
 const {db,call}=await fixture(t),backup=(await exportBackup(db)).backup
 const note="Generated '); DROP TABLE users; --"
 backup.data.flows[0].note=note
 const response=await call('/backups/restore','POST',await requestFor(db,backup,'generated-literal-sql'))
 assert.equal(response.status,200,JSON.stringify(response.body));assert.equal((await db.prepare('SELECT note FROM flows WHERE id=1').first()).note,note)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM users').first()).n,1)
})

test('家庭 v2 备份包含四张元数据表，但保留认证表和不可变 owner',async t=>{
 const {db}=await householdFixture(t),original=(await exportBackup(db)).backup
 assert.equal(original.version,4);assert.equal(original.memberKey,'primary')
 assert.deepEqual(original.data.family_categories,[{key:'salary',category_id:131,group_name:'income'},{key:'travel',category_id:105,group_name:'variable'}])
 assert.deepEqual(original.data.family_category_aliases,[{source_id:106,target_id:105}])
 assert.deepEqual(original.data.family_funding,[{month:'2026-10',revision:1,salary_budget:280000,nisa_budget:20000,nisa_actual:null}])
 assert.deepEqual(original.data.family_plan_state,[{id:1,member_key:'primary',year:2026,start_month:'2026-10',guard:1}])
 const authBefore={
   users:await db.prepare('SELECT member_key,username,salt,password_hash FROM household_users').all(),
   sessions:await db.prepare('SELECT token_hash,member_key,expires FROM household_sessions').all(),
   owner:await db.prepare('SELECT id,member_key FROM household_ledger').first(),
 }
 await db.prepare('UPDATE family_funding SET salary_budget=1,nisa_actual=2 WHERE month=?').bind('2026-10').run()
 const body=await requestFor(db,original,'family-metadata-restore')
 const restored=await restoreBackup(db,body);assert.equal(restored.duplicate,false)
 const after=(await exportBackup(db)).backup
 assert.deepEqual(after.data,original.data);assert.equal(after.memberKey,'primary')
 assert.deepEqual((await db.prepare('SELECT member_key,username,salt,password_hash FROM household_users').all()).results,authBefore.users.results)
 assert.deepEqual((await db.prepare('SELECT token_hash,member_key,expires FROM household_sessions').all()).results,authBefore.sessions.results)
 assert.deepEqual(await db.prepare('SELECT id,member_key FROM household_ledger').first(),authBefore.owner)
})

test('家庭 owner 绑定在预览和恢复前拒绝跨成员及 null 文件，且不写入 receipt',async t=>{
 const {db}=await householdFixture(t),source=(await exportBackup(db)).backup
 const cross=clone(source);cross.memberKey='partner';cross.data.family_plan_state[0].member_key='partner'
 const crossNormal=validateBackup(cross),crossBody={backup:cross,expectedSnapshot:(await exportBackup(db)).snapshot,backupHash:await hash(JSON.stringify(crossNormal)),requestId:'cross-family-restore',confirmed:true}
 await assert.rejects(()=>previewBackup(db,cross),error=>error.status===409)
 const beforeSalary=(await db.prepare('SELECT salary_budget FROM family_funding WHERE month=?').bind('2026-10').first()).salary_budget
 await assert.rejects(()=>restoreBackup(db,crossBody),error=>error.status===409)
 assert.equal((await db.prepare('SELECT salary_budget FROM family_funding WHERE month=?').bind('2026-10').first()).salary_budget,beforeSalary)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0)

 const personal=await fixture(t),personalBackup=(await exportBackup(personal.db)).backup
 const nullNormal=validateBackup(personalBackup),nullBody={backup:personalBackup,expectedSnapshot:(await exportBackup(db)).snapshot,backupHash:await hash(JSON.stringify(nullNormal)),requestId:'null-family-restore',confirmed:true}
 await assert.rejects(()=>restoreBackup(db,nullBody),error=>error.status===409)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0)
})

test('v1 旧个人备份只在未绑定账本归一化，家庭账本拒绝 v1',async t=>{
 const personal=await fixture(t),exported=(await exportBackup(personal.db)).backup
 const legacyKeys=['accounts','actions','categories','category_preferences','category_creation_requests','category_budget_policies','drafts','flows','budgets','annual_budgets','tags','templates','asset_snapshots']
 const legacy={format:'easyaccounts-personal',version:1,currency:'JPY',exportedAt:exported.exportedAt,data:Object.fromEntries(legacyKeys.map(key=>[key,exported.data[key]]))}
 assert.equal(validateBackup(legacy).version,4);assert.equal(validateBackup(legacy).memberKey,null)
 const body=await requestFor(personal.db,legacy,'legacy-v1-restore')
 assert.equal((await restoreBackup(personal.db,body)).restored,true)
 const household=await householdFixture(t)
 await assert.rejects(()=>previewBackup(household.db,legacy),error=>error.status===409)
})

test('家庭元数据校验拒绝未知 key、引用、别名链、非安全金额和年份不一致',async t=>{
 const {db}=await householdFixture(t),base=(await exportBackup(db)).backup
 const changes=[
   b=>b.data.family_categories[0].key='unknown',
   b=>b.data.family_categories[0].category_id=999,
   b=>b.data.family_category_aliases[0].target_id=106,
   b=>b.data.family_category_aliases[0].target_id=131,
   b=>b.data.family_category_aliases.push({source_id:105,target_id:131}),
   b=>b.data.family_funding[0].salary_budget=-1,
   b=>b.data.family_funding[0].revision=0,
   b=>b.data.family_funding[0].month='2025-10',
   b=>b.data.family_plan_state[0].member_key='partner',
   b=>b.data.family_plan_state[0].start_month='2025-10',
 ]
 for(const change of changes){const candidate=clone(base);change(candidate);await assert.rejects(()=>previewBackup(db,candidate),error=>error.status===400)}
})

test('家庭恢复查询预算按 D1 batch 调用计数且不超过 45',async t=>{
 const {db}=await householdFixture(t),backup=(await exportBackup(db)).backup,body=await requestFor(db,backup,'family-query-budget')
 let firstCalls=0,batchCalls=0
 const rawMap=new WeakMap()
 const wrapSelect=statement=>{
   const wrapper={
     bind(...args){const bound=statement.bind(...args);const boundWrapper={first(...rest){firstCalls++;return bound.first(...rest)}};rawMap.set(boundWrapper,bound);return boundWrapper},
     first(...args){firstCalls++;return statement.first(...args)},
   }
   rawMap.set(wrapper,statement);return wrapper
 }
 const budgeted={
   prepare(sql){const statement=db.prepare(sql);return /^\s*SELECT\b/i.test(sql)?wrapSelect(statement):statement},
   batch(statements){batchCalls++;return db.batch(statements.map(statement=>rawMap.get(statement)||statement))},
 }
 const result=await restoreBackup(budgeted,body)
 assert.equal(result.restored,true);assert(batchCalls+firstCalls<45,`inside calls=${batchCalls+firstCalls}`)
})

test('超过 10 MiB 的家庭备份在写入前拒绝且不改变认证和元数据',async t=>{
 const {db}=await householdFixture(t),before=(await exportBackup(db)).backup
 const huge=clone(before);huge.data.templates=Array.from({length:12},(_,id)=>({id:id+1,data:JSON.stringify({note:'x'.repeat(900000)})}))
 await assert.rejects(()=>previewBackup(db,huge),error=>error.status===413)
 assert.deepEqual((await exportBackup(db)).backup.data,before.data)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM household_users').first()).n,1)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0)
})

test('D1 单值容量错误明确转换为 413 且不执行恢复',async t=>{
 const {db}=await householdFixture(t),backup=(await exportBackup(db)).backup
 const failing={prepare:sql=>db.prepare(sql),batch(){throw new Error('D1_ERROR: SQLITE_TOOBIG: value too large')}}
 await assert.rejects(()=>exportBackup(failing),error=>error.status===413)
 assert.deepEqual((await exportBackup(db)).backup.data,backup.data)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backup_restore_requests').first()).n,0)
})
