import test from 'node:test'
import assert from 'node:assert/strict'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {authenticateFamily,familyAuthRoute,isHousehold,logoutFamily,selectFamilyLedger} from '../src/family-auth.mjs'

const schema=await schemaSql()
const setup={SETUP_TOKEN_PRIMARY:'primary-setup-token-2026',SETUP_TOKEN_PARTNER:'partner-setup-token-2026'}

async function fixture(t,{owner='primary',identities=true,partner=true,mode='household'}={}){
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-07-30',d1Databases:{DB:`family-central-${Math.random()}`,DB_PARTNER:`family-partner-${Math.random()}`},bindings:{...setup,AUTH_MODE:mode,HOUSEHOLD_OWNER:owner}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB')
  const partnerDb=await mf.getD1Database('DB_PARTNER')
  await db.exec(executableSchema(schema))
  if(partner)await partnerDb.exec(executableSchema(schema))
  if(identities){
    await db.prepare('INSERT INTO household_ledger(id,member_key) VALUES(1,?)').bind(owner).run()
    if(partner)await partnerDb.prepare('INSERT INTO household_ledger(id,member_key) VALUES(1,?)').bind(owner==='primary'?'partner':'primary').run()
  }
  const env={...setup,AUTH_MODE:mode,HOUSEHOLD_OWNER:owner,DB:db,DB_PARTNER:partner?partnerDb:undefined}
  return {mf,db,partnerDb,env}
}

const request=(method='POST',ip='198.51.100.10',token)=>new Request('https://family.test/api/auth',{method,headers:{...(ip?{'CF-Connecting-IP':ip}:{}),...(token?{Authorization:token}:{})}})
const registerBody=(member,username=`${member}-user`)=>({member,username,password:'correct horse battery',setupToken:setup[`SETUP_TOKEN_${member.toUpperCase()}`]})

test('household requires explicit mode and both physical ledgers',async t=>{
  const {env}=await fixture(t)
  assert.equal(isHousehold(env),true)
  assert.equal(await selectFamilyLedger(env,'primary'),env.DB)
  assert.equal(await selectFamilyLedger(env,'partner'),env.DB_PARTNER)
  const same={...env,DB_PARTNER:env.DB}
  await assert.rejects(()=>selectFamilyLedger(same,'primary'),error=>error.status===503)
  await assert.rejects(()=>selectFamilyLedger({...env,DB_PARTNER:undefined},'primary'),error=>error.status===503)
  await assert.rejects(()=>selectFamilyLedger({...env,HOUSEHOLD_OWNER:'other'},'primary'),error=>error.status===503)
})

test('registers and logs in two members against distinct ledgers',async t=>{
  const {env,db}=await fixture(t)
  const first=await familyAuthRoute(request(),env,'/auth/register',registerBody('primary'))
  const second=await familyAuthRoute(request('POST','198.51.100.11'),env,'/auth/register',registerBody('partner'))
  assert.equal(first.member.key,'primary');assert.equal(first.member.name,'成员 A')
  assert.equal(second.member.key,'partner');assert.equal(second.member.name,'成员 B')
  assert.equal(first.token.length,64);assert.match(first.token,/^[a-f0-9]+$/)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM household_users').first()).n,2)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM household_sessions').first()).n,2)
  const login=await familyAuthRoute(request('POST','198.51.100.13'),env,'/auth/login',{username:'partner-user',password:'correct horse battery'})
  const auth=await authenticateFamily(request('GET',null,`Bearer ${login.token}`),env)
  assert.equal(auth.key,'partner');assert.equal(auth.name,'成员 B');assert.equal(auth.db,env.DB_PARTNER)
  const plain=await authenticateFamily(request('GET',null,login.token),env)
  assert.equal(plain.db,env.DB_PARTNER)
  const equalMember=await familyAuthRoute(request('POST','198.51.100.14'),env,'/auth/login',{member:'partner',username:'partner-user',password:'correct horse battery'})
  assert.equal((await authenticateFamily(request('GET',null,equalMember.token),env)).db,env.DB_PARTNER)
})

test('registration secrets, input validation, duplicate accounts and cross-member login fail closed',async t=>{
  const {env,db}=await fixture(t)
  const invalid=[
    [{member:'primary',username:'ab',password:'correct horse battery',setupToken:setup.SETUP_TOKEN_PRIMARY},400],
    [{member:'primary',username:'primary-user',password:'',setupToken:setup.SETUP_TOKEN_PRIMARY},400],
    [{member:'primary',username:'primary-user',password:'correct horse battery',setupToken:'wrong'},403],
    [{member:'primary',username:'primary-user',password:'correct horse battery'},403]
  ]
  for(const [body,status] of invalid)await assert.rejects(()=>familyAuthRoute(request(),env,'/auth/register',body),error=>error.status===status)
  await familyAuthRoute(request(),env,'/auth/register',registerBody('primary'))
  await assert.rejects(()=>familyAuthRoute(request(),env,'/auth/register',registerBody('primary','second-user')),error=>error.status===409)
  await assert.rejects(()=>familyAuthRoute(request(),env,'/auth/register',registerBody('partner','primary-user')),error=>error.status===409)
  await assert.rejects(()=>familyAuthRoute(request(),env,'/auth/login',{member:'partner',username:'primary-user',password:'correct horse battery'}),error=>error.status===401&&error.code===undefined)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM household_users').first()).n,1)
})

test('invalid password, expired session, logout and legacy session are rejected',async t=>{
  const {env,db}=await fixture(t)
  const registered=await familyAuthRoute(request(),env,'/auth/register',registerBody('primary'))
  await assert.rejects(()=>familyAuthRoute(request(),env,'/auth/login',{username:'primary-user',password:'wrong password 123'}),error=>error.status===401&&error.code===undefined)
  await assert.rejects(()=>authenticateFamily(request('GET',null,registered.token),{...env,DB_PARTNER:undefined}),error=>error.status===503)
  await db.prepare('UPDATE household_sessions SET expires=?').bind(Date.now()-1).run()
  await assert.rejects(()=>authenticateFamily(request('GET',null,registered.token),env),error=>error.status===401&&error.code===4010)
  const fresh=await familyAuthRoute(request(),env,'/auth/login',{username:'primary-user',password:'correct horse battery'})
  await logoutFamily(request('GET',null,`Bearer ${fresh.token}`),env)
  await assert.rejects(()=>authenticateFamily(request('GET',null,fresh.token),env),error=>error.status===401&&error.code===4010)
  const another=await familyAuthRoute(request(),env,'/auth/login',{member:'primary',username:'primary-user',password:'correct horse battery'})
  await assert.rejects(()=>logoutFamily(request('GET',null,another.token),{...env,DB_PARTNER:undefined}),error=>error.status===503)
  await db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES(1,?,?,?)').bind('primary-user','legacy-salt','legacy-password').run()
  await db.prepare('INSERT INTO sessions(token_hash,username,expires) VALUES(?,?,?)').bind('legacy-token','primary-user',Date.now()+100000).run()
  await assert.rejects(()=>authenticateFamily(request('GET',null,'legacy-token'),env),error=>error.status===401&&error.code===4010)
})

test('family session remains valid beyond one day, expires at one year, and logout revokes it',async t=>{
  const {env}=await fixture(t)
  let now=Date.now()
  const issuedAt=now
  t.mock.method(Date,'now',()=>now)
  const registered=await familyAuthRoute(request(),env,'/auth/register',registerBody('primary'))
  now=issuedAt+364*24*60*60*1000
  assert.equal((await authenticateFamily(request('GET',null,registered.token),env)).key,'primary')
  now=issuedAt+365*24*60*60*1000
  await assert.rejects(()=>authenticateFamily(request('GET',null,registered.token),env),error=>error.status===401)
  const fresh=await familyAuthRoute(request(),env,'/auth/login',{username:'primary-user',password:'correct horse battery'})
  await logoutFamily(request('GET',null,fresh.token),env)
  await assert.rejects(()=>authenticateFamily(request('GET',null,fresh.token),env),error=>error.status===401)
})

test('missing or misbound identity fails closed and never selects the other database',async t=>{
  const {env,db,partnerDb}=await fixture(t)
  await familyAuthRoute(request(),env,'/auth/register',registerBody('primary'))
  await db.prepare('UPDATE household_ledger SET member_key=? WHERE id=1').bind('partner').run()
  await assert.rejects(()=>familyAuthRoute(request(),env,'/auth/login',{member:'primary',username:'primary-user',password:'correct horse battery'}),error=>error.status===503)
  await db.prepare('UPDATE household_ledger SET member_key=? WHERE id=1').bind('primary').run()
  await partnerDb.prepare('UPDATE household_ledger SET member_key=? WHERE id=1').bind('primary').run()
  await assert.rejects(()=>authenticateFamily(request('GET',null,'a'.repeat(64)),env),error=>error.status===401||error.status===503)
  await assert.rejects(()=>selectFamilyLedger(env,'partner'),error=>error.status===503)
})

test('concurrent same-member registration has one winner and login buckets throttle names and IPs',async t=>{
  const {env,db}=await fixture(t)
  const attempts=await Promise.allSettled(Array.from({length:4},()=>familyAuthRoute(request(),env,'/auth/register',registerBody('primary'))))
  assert.equal(attempts.filter(item=>item.status==='fulfilled').length,1)
  assert.equal(attempts.filter(item=>item.status==='rejected'&&item.reason.status===409).length,3)
  for(let i=0;i<10;i++)await assert.rejects(()=>familyAuthRoute(request('POST','198.51.100.50'),env,'/auth/login',{username:'wrong-user-'+i,password:'wrong password 123'}),error=>error.status===401)
  await assert.rejects(()=>familyAuthRoute(request('POST','198.51.100.50'),env,'/auth/login',{username:'wrong-user-last',password:'wrong password 123'}),error=>error.status===429)
  for(let i=0;i<5;i++)await assert.rejects(()=>familyAuthRoute(request('POST',`198.51.100.${60+i}`),env,'/auth/login',{username:'shared-user',password:'wrong password 123'}),error=>error.status===401)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM login_limits').first()).n>=2,true)
})
