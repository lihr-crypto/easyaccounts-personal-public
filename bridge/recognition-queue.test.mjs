import test from 'node:test'
import assert from 'node:assert/strict'
import { createRecognitionQueue } from './public/recognition-queue.mjs'

test('一张识别失败不会阻断其他图片，重试只处理失败项并保留原年份', async () => {
  const files = ['a','b','c'].map(name => ({ name }))
  const attempts = [], results = []
  let fail = true
  const hints = { year: '2024', currency: 'CNY' }
  const queue = createRecognitionQueue({ recognize: async (file, context) => {
    attempts.push([file.name, context.year]); context.year = '1999'
    if (file.name === 'b' && fail) throw new Error('临时错误')
    return { name: file.name }
  }, onResult: result => results.push(result.name) })
  const initial = await queue.start(files, hints)
  assert.equal(initial.completed, 2)
  assert.deepEqual(initial.failures, [{ name: 'b', error: '临时错误' }])
  assert.deepEqual(results, ['a','c'])
  hints.year = '2026'; fail = false
  const retried = await queue.retry()
  assert.equal(retried.completed, 3); assert.deepEqual(retried.failures, [])
  assert.deepEqual(attempts, [['a','2024'],['b','2024'],['c','2024'],['b','2024']])
})
test('认证失效时停止发送后续图片，重新连接可继续处理未完成项', async () => {
  let authorized = false, calls = 0
  const queue = createRecognitionQueue({ recognize: async file => {
    calls++
    if (!authorized) throw Object.assign(new Error('未连接'), { status: 401 })
    return file
  } })
  const first = await queue.start([{name:'a'},{name:'b'}])
  assert.equal(calls, 1); assert.equal(first.failures.length, 2)
  authorized = true
  assert.equal((await queue.retry()).completed, 2)
  assert.equal(calls, 3)
})
test('运行中不可替换队列，空选择不覆盖已有结果', async () => {
  let release
  const queue = createRecognitionQueue({ recognize: () => new Promise(resolve => { release = resolve }) })
  const running = queue.start([{name:'a'}])
  await assert.rejects(queue.start([{name:'b'}]), /识别正在进行/)
  await assert.rejects(queue.retry(), /识别正在进行/)
  release({ok:true}); await running
  await assert.rejects(queue.start([]), /1–10/)
  assert.equal(queue.snapshot().completed, 1)
})
