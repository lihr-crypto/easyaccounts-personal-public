import { createHash } from 'node:crypto'
import { ApiError } from './errors.mjs'

export function createEasyAccountsClient({ baseUrl, username, password, fetchImpl = fetch }) {
  let token = ''
  let loginPromise = null
  async function send(path, { method = 'GET', payload, authenticated = true } = {}) {
    let response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: token } : {}) },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(30_000),
      })
    } catch { throw new ApiError(503, '暂时无法连接账本，请保留当前草稿后重试', true) }
    let body
    try { body = await response.json() } catch { throw new ApiError(503, '账本返回结果暂未确认，请重试', true) }
    return { response, body }
  }
  async function login() {
    loginPromise ??= (async () => {
      const { response, body } = await send('/auth/login', { method: 'POST', authenticated: false,
        payload: { username, password: createHash('md5').update(password).digest('hex') } })
      if (!response.ok || body.code !== 0 || !body.data?.token) throw new ApiError(503, '账本连接配置无效，请检查登录信息')
      token = body.data.token
    })().finally(() => { loginPromise = null })
    await loginPromise
  }
  return {
    async request(path, options) {
      if (!token) await login()
      let result = await send(path, options)
      if ([401, 418].includes(result.response.status) || [401, 418, 4010, 4011].includes(result.body.code)) {
        await login()
        result = await send(path, options)
      }
      if (!result.response.ok || result.body.code !== 0) {
        const status = result.response.status >= 400 ? result.response.status : result.body.code >= 400 && result.body.code < 600 ? result.body.code : 400
        throw new ApiError(status, result.body.msg || '账目保存失败', status >= 500)
      }
      return result.body.data
    },
  }
}
