import test from 'node:test'
import assert from 'node:assert/strict'
import {Miniflare} from 'miniflare'
import {build} from 'esbuild'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {hash} from '../src/money.mjs'

const script=(await build({entryPoints:[new URL('../src/worker.mjs',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser'})).outputFiles[0].text
const schema=executableSchema(await schemaSql())
async function fixture(t,household){
  const mf=new Miniflare({modules:true,script,compatibilityDate:'2026-07-30',d1Databases:{DB:'password-owner',DB_PARTNER:'password-partner'},bindings:{AUTH_MODE:household?'household':'password',HOUSEHOLD_OWNER:'primary',HOUSEHOLD_SETUP_ENABLED:'true',SETUP_TOKEN:'generated-password-setup',SETUP_TOKEN_PRIMARY:'generated-password-setup'}})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database('DB'),partner=await mf.getD1Database('DB_PARTNER')
  await db.exec(schema);await partner.exec(schema)
  const call=async(path,body,token)=>{
    const response=await mf.dispatchFetch('https://password.local/api'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Cookie:`ledger_session=${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})})
    return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')}
  }
  return {db,call}
}

for(const household of [true,false])test(`${household?'家庭':'原个人'}登录签发一年会话，旧会话期限不变`,async t=>{
  const {db,call}=await fixture(t,household)
  const credentials={username:'generated-session-user',password:'generated-password-12345'}
  const registration={...credentials,setupToken:'generated-password-setup',...(household?{member:'primary'}:{})}
  const yearMs=365*24*60*60*1000
  const table=household?'household_sessions':'sessions'
  const beforeRegister=Date.now()
  const registered=await call('/auth/register',registration)
  const afterRegister=Date.now()
  assert.equal(registered.status,200)
  assert.match(registered.cookie,/\bMax-Age=31536000\b/)
  assert.match(registered.cookie,/\bHttpOnly\b/)
  assert.match(registered.cookie,/\bSecure\b/)
  assert.match(registered.cookie,/\bSameSite=Strict\b/)
  const oldHash=await hash(registered.body.data.token)
  const old=await db.prepare(`SELECT expires FROM ${table} WHERE token_hash=?`).bind(oldHash).first()
  assert(old.expires>=beforeRegister+yearMs&&old.expires<=afterRegister+yearMs)
  const oldExpiry=Date.now()+3600000
  await db.prepare(`UPDATE ${table} SET expires=? WHERE token_hash=?`).bind(oldExpiry,oldHash).run()
  const beforeLogin=Date.now()
  const loggedIn=await call('/auth/login',credentials)
  const afterLogin=Date.now()
  assert.equal(loggedIn.status,200)
  assert.match(loggedIn.cookie,/\bMax-Age=31536000\b/)
  const newHash=await hash(loggedIn.body.data.token)
  const fresh=await db.prepare(`SELECT expires FROM ${table} WHERE token_hash=?`).bind(newHash).first()
  assert(fresh.expires>=beforeLogin+yearMs&&fresh.expires<=afterLogin+yearMs)
  assert.equal((await db.prepare(`SELECT expires FROM ${table} WHERE token_hash=?`).bind(oldHash).first()).expires,oldExpiry)
  assert.equal((await call('/me',null,loggedIn.body.data.token)).status,200)
})

for(const household of [true,false])for(const [label,password] of [
  ['单字符','7'],
  ['空格、中文和符号',' 码 🔐 \t '],
  ['超过原上限','long password '.repeat(300)],
])test(`${household?'家庭首次初始化':'原个人模式'}接受${label}密码并按原文登录`,async t=>{
  const {db,call}=await fixture(t,household)
  const registration={username:'generated-user',password,setupToken:'generated-password-setup',...(household?{member:'primary'}:{})}
  for(const invalid of ['',null,123]){
    const result=await call('/auth/register',{...registration,password:invalid})
    assert.equal(result.status,400,JSON.stringify(result.body))
  }
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM accounts').first()).n,0,'无效密码不能触发初始化')
  const registered=await call('/auth/register',registration)
  assert.equal(registered.status,200,JSON.stringify(registered.body))
  const loggedIn=await call('/auth/login',{username:registration.username,password})
  assert.equal(loggedIn.status,200,JSON.stringify(loggedIn.body))
  assert.equal((await call('/me',null,loggedIn.body.data.token)).status,200)
  assert.equal((await call('/auth/login',{username:registration.username,password:''})).status,400)
  if(password.trim()!==password)assert.equal((await call('/auth/login',{username:registration.username,password:password.trim()})).status,401,'登录不应悄悄修剪密码')
})
