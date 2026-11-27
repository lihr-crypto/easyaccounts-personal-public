import {requireValue, hash, hex} from './money.mjs'
import {SESSION_MS} from './session-duration.mjs'
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)))
export const loginRequired = env => env.AUTH_MODE !== 'none'
export async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:100000,hash:'SHA-256'},key,256))
}
export async function authenticate(request, env) {
  if (!loginRequired(env)) return 'personal'
  if (!(await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first())) throw Object.assign(new Error('请初始化私人账本'), {status:401,code:418})
  const authorization = request.headers.get('Authorization')?.replace(/^Bearer /,'')
  const cookie = request.headers.get('Cookie')?.match(/(?:^|;\s*)ledger_session=([a-f0-9]{64})(?:;|$)/)?.[1]
  const token = authorization || cookie
  const user = token && await env.DB.prepare('SELECT username FROM sessions WHERE token_hash=? AND expires>?').bind(await hash(token),Date.now()).first()
  if (!user) throw Object.assign(new Error('请登录账本'), {status:401,code:4010})
  return user.username
}
export async function authRoute(request, env, path, body) {
  requireValue(loginRequired(env), '当前账本无需登录',405)
  requireValue(typeof body.username==='string' && /^[^\s]{3,40}$/.test(body.username), '用户名需为 3 至 40 个字符')
  requireValue(typeof body.password==='string' && body.password.length>0, '请填写密码')
  if (path==='/auth/register') {
    requireValue(env.SETUP_TOKEN && body.setupToken===env.SETUP_TOKEN, '请填写本机私有初始化码',403)
    requireValue(!(await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first()), '账本已初始化，不能注册第二个用户',409)
    const salt = randomToken(), digest = await passwordHash(body.password,salt)
    try { await env.DB.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES(1,?,?,?)').bind(body.username,salt,digest).run() }
    catch { throw Object.assign(new Error('账本已初始化'), {status:409}) }
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE username=?').bind(body.username).first()
  if (!user && !(await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first())) throw Object.assign(new Error('请先初始化'), {status:401,code:418})
  const bucket = await hash(`${request.headers.get('CF-Connecting-IP')||'local'}:${body.username}`)
  await env.DB.prepare('INSERT INTO login_limits(bucket,attempts,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires<? THEN 1 ELSE attempts+1 END,expires=CASE WHEN expires<? THEN excluded.expires ELSE expires END')
    .bind(bucket,Date.now()+15*60000,Date.now(),Date.now()).run()
  const limit = await env.DB.prepare('SELECT attempts FROM login_limits WHERE bucket=?').bind(bucket).first()
  requireValue(limit.attempts<=5, '登录尝试过多，请 15 分钟后重试',429)
  const digest = await passwordHash(body.password, user?.salt || 'invalid-user-constant-salt')
  requireValue(user && digest===user.password_hash, '用户名或密码错误',401)
  const token = randomToken()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_limits WHERE bucket=?').bind(bucket),
    env.DB.prepare('DELETE FROM sessions WHERE expires<?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions(token_hash,username,expires) VALUES(?,?,?)').bind(await hash(token),user.username,Date.now()+SESSION_MS),
  ])
  return {token}
}
