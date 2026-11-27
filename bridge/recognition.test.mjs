import test from 'node:test'
import assert from 'node:assert/strict'
import { createCloudflareRecognizer, createCloudflareHistoryRecognizer } from './recognition.mjs'
const config = { accountId: '0'.repeat(32), apiToken: 'fake-test-token' }
const options = { categories: [{ name: '餐饮' }] }
test('真实服务适配器能解析 Cloudflare 和 OpenAI 格式，凭据只放请求头', async () => {
  for (const result of [{ response: '```json\n{"amount":"12.50"}\n```' }, { choices: [{ message: { content: '{"amount":"12.50"}' } }] }]) {
    const recognize = createCloudflareRecognizer({ ...config, fetchImpl: async (url, request) => {
      assert.equal(request.headers.Authorization, 'Bearer fake-test-token')
      assert.ok(!request.body.includes('fake-test-token'))
      assert.match(url, /\/ai\/run\/@cf\/qwen\//)
      return Response.json({ success: true, result })
    } })
    assert.equal((await recognize('aGVsbG8=', options)).amount, '12.50')
  }
})
test('历史提示词只在用户提供年份时使用它，服务结果仍是待核对草稿', async () => {
  const recognize = createCloudflareHistoryRecognizer({ ...config, fetchImpl: async (url, request) => {
    const body = JSON.parse(request.body), prompt = body.messages[0].content[1].text
    assert.match(prompt, /2024 年/)
    assert.match(prompt, /忽略月度或每日收支汇总/)
    assert.equal(body.max_completion_tokens, 4096)
    return Response.json({ result: { response: '{"transactions":[{"datetime":"2024-06-02","amount":"12.50"}]}' } })
  } })
  assert.equal((await recognize('aGVsbG8=', options, { year: '2024', currency: 'CNY' })).transactions[0].datetime, '2024-06-02')
})
test('远程失败和不完整 JSON 不返回虚构的识别成功', async () => {
  for (const response of [new Response('bad', { status: 503 }), new Response('bad'), Response.json({ success: false }), Response.json({ result: { response: '{"amount":' } })]) {
    const recognize = createCloudflareRecognizer({ ...config, fetchImpl: async () => response })
    await assert.rejects(recognize('aGVsbG8=', options), error => error.status === 502)
  }
  assert.equal(createCloudflareRecognizer({}), null)
})
