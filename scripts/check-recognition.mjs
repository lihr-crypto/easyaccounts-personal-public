import { readFile } from 'node:fs/promises'
const profile=process.argv[2]||'cny'
if(!['cny','jpy'].includes(profile))throw new Error('请选择 cny 或 jpy 账本')
const source = await readFile(new URL(profile==='jpy'?'../.env.jpy':'../.env', import.meta.url), 'utf8')
const env = Object.fromEntries(source.split('\n').filter(line => line && !line.startsWith('#') && line.includes('=')).map(line => {
  const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)]
}))
if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') || !env.CLOUDFLARE_API_TOKEN) {
  console.error('请先填写 Cloudflare Account ID 和 Workers AI Token。')
  process.exit(1)
}
try {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/models/search?search=qwen3.8-27b`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }, signal: AbortSignal.timeout(20_000),
  })
  const result = await response.json()
  if (!response.ok || !result.success || !Array.isArray(result.result) || !result.result.length) throw new Error('Cloudflare 识别配置未通过，请检查账号 ID、Token 权限及模型可用性。')
  console.log('Workers AI 读取权限和模型可用性已验证；未调用模型、未上传截图。')
} catch (error) {
  console.error(error.message.includes('Cloudflare') ? error.message : '无法核对 Cloudflare 配置，请检查网络后重试。')
  process.exit(1)
}
