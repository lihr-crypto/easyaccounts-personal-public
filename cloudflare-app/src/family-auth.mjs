import {hash} from './money.mjs'
import {passwordHash,randomToken} from './auth.mjs'
import {SESSION_MS} from './session-duration.mjs'

const LIMIT_WINDOW=15*60*1000
const USER_LIMIT=5
const IP_LIMIT=10
const TOKEN=/^[a-f0-9]{64}$/
const MEMBER_NAMES=Object.freeze({primary:'成员 A',partner:'成员 B'})

const fail=(message,status,code)=>{
  const error=Object.assign(new Error(message),{status})
  if(code!==undefined)error.code=code
  throw error
}
const unavailable=()=>fail('家庭账本配置不可用',503,5030)
const invalidMember=()=>fail('家庭成员无效',400)
const requireHousehold=env=>{if(!isHousehold(env))fail('当前账本无需家庭登录',405)}
const memberKey=value=>{
  if(typeof value!=='string'||!Object.hasOwn(MEMBER_NAMES,value))invalidMember()
  return value
}
const memberInfo=(key,username)=>({key,name:MEMBER_NAMES[key],username})

export const isHousehold=env=>env?.AUTH_MODE==='household'

function requestToken(request){
  const authorization=request?.headers?.get('Authorization')
  let token=authorization||''
  if(token.startsWith('Bearer '))token=token.slice(7)
  if(token)return token
  return request?.headers?.get('Cookie')?.match(/(?:^|;\s*)ledger_session=([^;]*)(?:;|$)/)?.[1]||''
}

function unauthorized(){fail('请登录家庭账本',401,4010)}
function credentialsRejected(){fail('用户名或密码错误',401)}

async function ledgerIdentity(db,expected){
  if(!db||typeof db.prepare!=='function')unavailable()
  try{
    const row=await db.prepare('SELECT member_key FROM household_ledger WHERE id=1').first()
    if(!row||row.member_key!==expected)unavailable()
  }catch(error){
    if(error?.status===503)throw error
    unavailable()
  }
}

function databasePair(env){
  const owner=env?.HOUSEHOLD_OWNER
  if(typeof owner!=='string'||!Object.hasOwn(MEMBER_NAMES,owner))unavailable()
  const partner=owner==='primary'?'partner':'primary'
  const ownerDb=env?.DB
  const partnerDb=env?.DB_PARTNER
  if(!ownerDb||!partnerDb||ownerDb===partnerDb)unavailable()
  return {owner,partner,ownerDb,partnerDb}
}

async function validateFamilyLedgers(env){
  requireHousehold(env)
  const pair=databasePair(env)
  await Promise.all([ledgerIdentity(pair.ownerDb,pair.owner),ledgerIdentity(pair.partnerDb,pair.partner)])
  return pair
}

/**
 * Verify both physical D1 bindings before returning either one. This is
 * deliberately strict: an absent or misbound partner never falls back to DB.
 */
export async function selectFamilyLedger(env,requestedMember){
  const requested=memberKey(requestedMember)
  const {owner,ownerDb,partnerDb}=await validateFamilyLedgers(env)
  return requested===owner?ownerDb:partnerDb
}

function validateCredentials(body){
  if(!body||typeof body!=='object'||Array.isArray(body))fail('请求内容无效',400)
  if(typeof body.username!=='string'||!/^[^\s]{3,40}$/.test(body.username))fail('用户名需为 3 至 40 个字符',400)
  if(typeof body.password!=='string'||body.password.length===0)fail('请填写密码',400)
  return {username:body.username,password:body.password,suppliedMember:body.member}
}

function setupToken(env,member,provided){
  const name=`SETUP_TOKEN_${member.toUpperCase()}`
  const expected=env?.[name]
  if(typeof expected!=='string'||expected.length<16)unavailable()
  if(typeof provided!=='string'||provided!==expected)fail('请填写正确的家庭初始化码',403)
}

function requestIp(request){return request?.headers?.get('CF-Connecting-IP')||'local'}

async function limitBuckets(db,request,username,now){
  const ip=requestIp(request)
  const userBucket=await hash(`household:user:${ip}:${username}`)
  const ipBucket=await hash(`household:ip:${ip}`)
  const upsert=bucket=>db.prepare('INSERT INTO login_limits(bucket,attempts,expires) VALUES(?,?,?) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires<? THEN 1 ELSE attempts+1 END,expires=CASE WHEN expires<? THEN excluded.expires ELSE expires END')
    .bind(bucket,1,now+LIMIT_WINDOW,now,now)
  try{
    await db.batch([upsert(userBucket),upsert(ipBucket)])
    const rows=(await db.prepare('SELECT bucket,attempts,expires FROM login_limits WHERE bucket IN (?,?)').bind(userBucket,ipBucket).all()).results||[]
    const counts=new Map(rows.map(row=>[row.bucket,row]))
    const user=counts.get(userBucket)?.attempts||0
    const ipCount=counts.get(ipBucket)?.attempts||0
    if(user>USER_LIMIT||ipCount>IP_LIMIT)fail('登录尝试过多，请 15 分钟后重试',429)
    return {userBucket,ipBucket}
  }catch(error){
    if(error?.status===429)throw error
    unavailable()
  }
}

async function clearLimitBuckets(db,buckets){
  try{
    await db.batch(buckets.map(bucket=>db.prepare('DELETE FROM login_limits WHERE bucket=?').bind(bucket)))
  }catch{unavailable()}
}

async function registerFamily(env,db,member,username,password,setup){
  setupToken(env,member,setup)
  let existing
  try{existing=await env.DB.prepare('SELECT member_key FROM household_users WHERE member_key=? OR username=? LIMIT 1').bind(member,username).first()}
  catch{unavailable()}
  if(existing)fail('家庭成员或用户名已注册',409)
  const salt=randomToken()
  const digest=await passwordHash(password,salt)
  const token=randomToken()
  const tokenHash=await hash(token)
  try{
    await env.DB.batch([
      env.DB.prepare('INSERT INTO household_users(member_key,username,salt,password_hash) VALUES(?,?,?,?)').bind(member,username,salt,digest),
      env.DB.prepare('INSERT INTO household_sessions(token_hash,member_key,expires) VALUES(?,?,?)').bind(tokenHash,member,Date.now()+SESSION_MS)
    ])
  }catch{fail('家庭成员或用户名已注册',409)}
  return {token,member:memberInfo(member,username)}
}

async function loginFamily(env,username,password,suppliedMember,request){
  let user,total
  try{
    user=await env.DB.prepare('SELECT member_key,username,salt,password_hash FROM household_users WHERE username=?').bind(username).first()
    total=await env.DB.prepare('SELECT COUNT(*) AS n FROM household_users').first()
  }catch{unavailable()}
  if(!user&&Number(total?.n||0)===0)fail('请先初始化家庭成员',401,418)
  const buckets=await limitBuckets(env.DB,request,username,Date.now())
  const digest=await passwordHash(password,user?.salt||'household-invalid-user-salt')
  if(!user||digest!==user.password_hash||(
    suppliedMember!==undefined&&suppliedMember!==user.member_key
  ))credentialsRejected()
  await selectFamilyLedger(env,user.member_key)
  const token=randomToken()
  const tokenHash=await hash(token)
  try{
    await env.DB.batch([
      env.DB.prepare('DELETE FROM login_limits WHERE bucket IN (?,?)').bind(buckets.userBucket,buckets.ipBucket),
      env.DB.prepare('DELETE FROM household_sessions WHERE expires<=?').bind(Date.now()),
      env.DB.prepare('INSERT INTO household_sessions(token_hash,member_key,expires) VALUES(?,?,?)').bind(tokenHash,user.member_key,Date.now()+SESSION_MS)
    ])
  }catch{unavailable()}
  return {token,member:memberInfo(user.member_key,user.username)}
}

export async function familyAuthRoute(request,env,path,body){
  requireHousehold(env)
  if(path!=='/auth/login'&&path!=='/auth/register')fail('认证路径不存在',404)
  if(request?.method&&request.method!=='POST')fail('请求方法不允许',405)
  const {username,password,suppliedMember}=validateCredentials(body)
  if(path==='/auth/register'){
    const member=memberKey(suppliedMember)
    const db=await selectFamilyLedger(env,member)
    return registerFamily(env,db,member,username,password,body.setupToken)
  }
  await validateFamilyLedgers(env)
  return loginFamily(env,username,password,suppliedMember,request)
}

export async function authenticateFamily(request,env){
  requireHousehold(env)
  const token=requestToken(request)
  if(!TOKEN.test(token))unauthorized()
  const tokenHash=await hash(token)
  let session
  try{
    session=await env.DB.prepare('SELECT s.member_key,u.username FROM household_sessions s JOIN household_users u ON u.member_key=s.member_key WHERE s.token_hash=? AND s.expires>?').bind(tokenHash,Date.now()).first()
  }catch{unavailable()}
  if(!session)unauthorized()
  const db=await selectFamilyLedger(env,session.member_key)
  return {key:session.member_key,name:MEMBER_NAMES[session.member_key],username:session.username,db}
}

export async function logoutFamily(request,env){
  requireHousehold(env)
  const token=requestToken(request)
  if(!TOKEN.test(token))return null
  await authenticateFamily(request,env)
  try{await env.DB.prepare('DELETE FROM household_sessions WHERE token_hash=?').bind(await hash(token)).run()}
  catch{unavailable()}
  return null
}
