import {applyCurrency} from './currency-ui.mjs'
const $ = id => document.getElementById(id)
let busy = false, recognitionReady = false
const message = value => { $('message').textContent = value || '' }
async function api(path, method = 'GET', body) {
  const response = await fetch('/shortcut/api' + path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const data = await response.json()
  if (!response.ok || !data.ok) { if (response.status === 401) $('connect-card').hidden = false; const error = new Error(data.error || '请求失败'); error.status = response.status; throw error }
  return data
}
const element = (tag, text, className) => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node }
function setBusy(value) {
  busy = value
  $('demo-button').disabled = value
  $('screenshots').disabled = value || !recognitionReady
  $('year').disabled = value
  $('currency').disabled = value
  $('retry-button').disabled = value || !recognitionReady
}
function render(batch) {
  $('preview-card').hidden = false
  $('batch-title').textContent = batch.title
  const saved = batch.rows.filter(row => row.state === 'saved').length
  $('batch-summary').textContent = `${batch.rows.length} 笔明细，${saved} 笔已导入。请检查截图与识别条数是否一致。`
  $('rows').replaceChildren(...batch.rows.map((row, index) => {
    const item = element('article', '', 'history-row')
    const title = element('strong', `${index + 1}. ${row.merchant || '交易说明待补全'}`)
    const type = { expense: '支出', income: '收入', transfer: '转账' }[row.type] || '收支类型待核对'
    const detail = element('p', `${row.datetime || row.original_date_text || '日期待补全'} · ${type} · ${row.amount || '金额待核对'} ${row.currency || '币种待核对'}`)
    const hints = [...(row.warnings || []), row.duplicate_ids?.length ? row.state === 'saved' ? '相似项已在导入时核对' : '疑似重复，请对照其他截图' : '', row.demo ? '虚拟示例' : ''].filter(Boolean)
    item.append(title, detail)
    if (hints.length) item.append(element('p', hints.join('；'), 'history-warning'))
    const link = element('a', { ready: '核对并导入', pending: '确认上次保存结果', saved: '查看已导入账目', cancelled: '查看已取消草稿' }[row.state] || '查看草稿', 'link-button secondary')
    link.href = `/shortcut/?draft=${encodeURIComponent(row.draft_id)}`
    item.append(link)
    return item
  }))
  const url = new URL(location.href); url.searchParams.set('batch', batch.batch_id); history.replaceState(null, '', url)
}
async function list() {
  const data = await api('/history/batches')
  $('batches-card').hidden = data.batches.length === 0
  $('batches').replaceChildren(...data.batches.map(batch => {
    const link = element('a', `${batch.title} · ${batch.row_count} 笔`, 'history-batch-link')
    link.href = `/shortcut/history?batch=${encodeURIComponent(batch.batch_id)}`
    return link
  }))
}
async function load() {
  const opts = await api('/options')
  applyCurrency(opts)
  if (!opts.can_create) throw new Error('请用连接码连接，以查看历史导入批次。')
  $('connect-card').hidden = true; $('upload-card').hidden = false
  const health = await api('/health'); recognitionReady = health.history_recognition_ready
  $('recognition-badge').textContent = recognitionReady ? '识别服务已配置' : '等待连接识别服务'
  setBusy(false)
  await list()
  const id = new URLSearchParams(location.search).get('batch')
  if (id) render(await api(`/history/batches/${encodeURIComponent(id)}`))
}
$('connect-form').addEventListener('submit', async event => {
  event.preventDefault(); message()
  try { await api('/session', 'POST', { token: $('connection').value.trim() }); $('connection').value = ''; await load() } catch (error) { message(error.message) }
})
$('demo-button').addEventListener('click', async () => {
  if (busy) return
  setBusy(true); message('正在生成虚拟示例…')
  try { render(await api('/history/recognize', 'POST', { demo: true })); await list(); message('已打开历史账单示例。新草稿需要核对后才会入账。') }
  catch (error) { message(error.message) } finally { setBusy(false) }
})
const queue = createRecognitionQueue({
  onProgress: progress => message(`正在提取第 ${progress.current}/${progress.total} 张：${progress.name}`),
  onResult: batch => render(batch),
  recognize: async (file, context) => {
    if (file.size > 7 * 1024 * 1024) throw new Error('超过 7 MB，请先缩小图片后重新选择')
    const image = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('图片读取失败')); reader.readAsDataURL(file) })
    return api('/history/recognize', 'POST', { image, filename: file.name, ...context })
  },
})
async function processUploads(run) {
  setBusy(true)
  try {
    const result = await run()
    $('retry-card').hidden = result.failures.length === 0
    $('failed-files').replaceChildren(...result.failures.map(item => element('li', `${item.name}：${item.error}`)))
    message(`${result.completed}/${result.total} 张已提取${result.failures.length ? `，${result.failures.length} 张待重试` : ''}。新草稿需要核对后才会入账。`)
    try { await list() } catch (error) { message(`已提取的草稿已保留，批次列表暂未刷新。${error.message}`) }
  } catch (error) { message(error.message) }
  finally { setBusy(false); $('screenshots').value = '' }
}
$('retry-button').addEventListener('click', () => { if (!busy) processUploads(() => queue.retry()) })
$('screenshots').addEventListener('change', async () => {
  const files = [...$('screenshots').files]
  if (!files.length || busy) return
  if (files.length > 10) { message('一次最多 10 张。'); $('screenshots').value = ''; return }
  const context = { year: $('year').value.trim(), currency: $('currency').value }
  if (context.year && !/^(19|20)\d{2}$/.test(context.year)) { message('年份应为四位数，例如 2024；跨年截图请分开识别。'); $('screenshots').value = ''; return }
  await processUploads(() => queue.start(files, context))
})
load().catch(error => { if (error.status !== 401) message(error.message) })
import { createRecognitionQueue } from './recognition-queue.mjs'

