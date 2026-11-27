import {applyCurrency,currencyDisplay} from './currency-ui.mjs'
import {categoryChoices} from './category-choices.mjs'
const $ = id => document.getElementById(id)
let draft = null, options = null, busy = false
let display=currencyDisplay(),manualRequested=new URLSearchParams(location.search).get('manual')==='1'
const base = '/shortcut/api'
function manualPage() {
  document.title='记一笔 · EasyAccounts'
  $('page-title').textContent='记一笔'
  $('page-intro').textContent='填写、核对，确认后保存到账本。'
}
if(manualRequested)manualPage()
function message(value = '') { $('message').textContent = value }
async function api(path, method = 'GET', body) {
  const response = await fetch(base + path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const result = await response.json()
  if (!response.ok || !result.ok) { const error = new Error(result.error || '请求失败'); error.status = response.status; error.pending = result.pending; throw error }
  return result
}
function selectChoices(id, items, chosen = '') {
  const select = $(id)
  if(id==='category'){categoryChoices(select,items,chosen,'请选择');return}
  select.replaceChildren(new Option('请选择', ''), ...items.map(item => new Option(item.name, item.id)))
  select.value = String(chosen || '')
}
function updateCategories(chosen = '') {
  const type = $('type').value
  const actionId = options.actionIds[type]
  selectChoices('category', options.categories.filter(item => item.actionId === null || item.actionId === actionId), chosen)
  $('target-field').hidden = type !== 'transfer'
  $('target').required = type === 'transfer'
  $('account-label').textContent = type === 'income' ? '入账账户' : type === 'transfer' ? '转出账户' : '付款账户'
}
function renderDraft(value) {
  draft = value
  if(value.manual){manualPage();$('capture-card').hidden=true}
  $('draft-card').hidden = false
  $('result-card').hidden = true
  $('draft-badge').textContent = ['saved', 'cancelled', 'pending'].includes(value.state) ? { saved: '已保存', cancelled: '已取消', pending: '待确认保存结果' }[value.state] : value.manual?'手工账目':value.demo ? '演示草稿' : '识别草稿'
  $('merchant').value = value.merchant || ''
  $('amount').value = display.code==='JPY'?(value.amount||'').replace(/\.0{1,2}$/,''):value.amount||''
  $('date').value = (value.datetime || '').slice(0, 10)
  $('type').value = value.type || ''
  $('note').value = value.note || ''
  selectChoices('account', options.accounts, value.account_id)
  selectChoices('target', options.accounts, value.account_to_id)
  updateCategories(value.category_id)
  $('category-hint').textContent = value.category ? `识别建议：${value.category}。请选择账本中对应的分类。` : ''
  $('currency-check').hidden = value.currency === display.code
  $('currency-check-label').textContent=`我已核对币种，按${display.name}填写或换算金额`
  $('converted').checked = false
  $('history-checks').hidden = !value.history_batch_id
  $('history-balance').checked = false
  $('duplicate-confirmed').checked = false
  $('duplicate-check').hidden = !value.duplicate_ids?.length
  $('history-back').href = `/shortcut/history?batch=${encodeURIComponent(value.history_batch_id || '')}`
  $('history-hint').textContent = [value.original_date_text ? `原日期：${value.original_date_text}` : '', value.account_hint ? `原账户：${value.account_hint}` : '', ...(value.warnings || []), value.duplicate_ids?.length ? '此笔与其他导入草稿相似，请先核对。' : '', '导入会改变账户余额；若已填写当前余额，请先根据历史收支确定期初余额。'].filter(Boolean).join(' ')
  const locked = ['pending', 'saved', 'cancelled'].includes(value.state)
  $('fields').disabled = locked
  $('cancel-button').disabled = locked
  $('save-button').disabled = ['saved', 'cancelled'].includes(value.state)
  $('save-button').textContent = value.state === 'pending' ? '重试确认保存结果' : '确认保存'
  $('draft-help').textContent = value.state === 'pending' ? '保存结果暂未确认。重试会核对同一次提交，账目不会重复增加。' : value.currency && value.currency !== display.code ? `识别币种为 ${value.currency}，请将金额换算成${display.name}后再确认。` : value.currency !== display.code ? `尚未识别到币种，请确认交易金额为${display.name}。` : '核对下面的信息，取消草稿不会增加账目。'
}
async function loadOptions() {
  options = await api('/options')
  display=applyCurrency(options);$('amount').inputMode=display.digits===0?'numeric':'decimal'
  $('connect-card').hidden = true
  $('capture-card').hidden = options.can_create === false
  const health = await api('/health')
  $('recognition-badge').textContent = health.recognition_ready ? '识别服务已配置' : '等待连接识别服务'
  $('recognition-note').textContent = health.recognition_ready ? '选择支付截图，生成待核对的草稿。截图和分类名称会发送到 Cloudflare 识别。' : '真实截图识别暂未启用。可以先用示例草稿体验账户选择和保存流程。'
  $('screenshot').disabled = !health.recognition_ready
  if(manualRequested&&options.can_create===false) {
    $('connect-card').hidden=false
    message('请使用账本连接码连接后新建手工账目。')
    return
  }
  if(manualRequested&&options.can_create) {
    manualRequested=false
    const value=await api('/drafts/manual','POST',{})
    history.replaceState(null,'',`${location.pathname}?draft=${value.draft_id}`)
    renderDraft(value);$('capture-card').hidden=true
  }
}
$('connect-form').addEventListener('submit', async event => {
  event.preventDefault(); message()
  try { await api('/session', 'POST', { token: $('connection').value.trim() }); $('connection').value = ''; await loadOptions() }
  catch (error) { message(error.message) }
})
$('type').addEventListener('change', () => updateCategories())
async function recognize(body) {
  if (busy) return
  busy = true; $('demo-button').disabled = true; message('正在生成草稿…')
  try { renderDraft(await api('/recognize', 'POST', body)); message(); $('draft-card').scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  catch (error) { message(error.message) }
  finally { busy = false; $('demo-button').disabled = false }
}
$('demo-button').addEventListener('click', () => recognize({ demo: true }))
$('screenshot').addEventListener('change', async () => {
  const file = $('screenshot').files[0]
  if (!file) return
  if (file.size > 7 * 1024 * 1024) { message('请选择小于 7 MB 的截图'); return }
  const image = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file) })
  await recognize({ image }); $('screenshot').value = ''
})
$('draft-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!draft || busy) return
  if (!$('currency-check').hidden && !['pending', 'saved'].includes(draft.state) && !$('converted').checked) { message(`请先确认币种和${display.name}金额`); return }
  if (draft.history_batch_id && draft.state === 'ready' && !$('history-balance').checked) { message('请先核对历史账单与期初余额'); return }
  if (draft.duplicate_ids?.length && draft.state === 'ready' && !$('duplicate-confirmed').checked) { message('请先核对疑似重复账单'); return }
  busy = true; $('save-button').disabled = true; $('cancel-button').disabled = true; message('正在保存…')
  const body = draft.state === 'pending' ? { draft_id: draft.draft_id, confirmed: true, retry: true } : {
    draft_id: draft.draft_id, confirmed: true, merchant: $('merchant').value, amount: $('amount').value,
    date: $('date').value, type: $('type').value, currency:display.code, converted: $('converted').checked,
    account_id: Number($('account').value), account_to_id: Number($('target').value), category_id: Number($('category').value), note: $('note').value,
    history_balance_confirmed: $('history-balance').checked, duplicate_confirmed: $('duplicate-confirmed').checked,
  }
  try {
    const result = await api('/transactions', 'POST', body)
    draft.state = 'saved'; $('fields').disabled = true
    $('result-title').textContent = result.deleted ? '这笔账目已在账本中删除' : result.duplicate ? '已确认，账目没有重复增加' : '已保存到账本'
    $('result-note').textContent = result.deleted ? '本次重试没有重新创建账目。' : '可以回到 EasyAccounts 查看流水和账户余额。'
    $('result-card').hidden = false; message()
  } catch (error) {
    if (error.pending) draft.state = 'pending'
    // Validation errors leave the user's entries in place so they can correct one field.
    if(error.status!==400||error.pending)renderDraft(await api(`/drafts/${draft.draft_id}`).catch(() => draft))
    message(error.message)
  } finally {
    busy = false
    $('save-button').disabled = draft.state === 'saved'
    $('cancel-button').disabled = draft.state !== 'ready'
  }
})
$('cancel-button').addEventListener('click', async () => {
  if (!draft || busy) return
  try { await api(`/drafts/${draft.draft_id}`, 'DELETE'); draft.state = 'cancelled'; $('fields').disabled = true; $('save-button').disabled = true; $('cancel-button').disabled = true; message('草稿已取消，账本没有新增记录。') }
  catch (error) { message(error.message) }
})
async function boot() {
  try {
    const code = new URLSearchParams(location.hash.slice(1)).get('review')
    let id = new URLSearchParams(location.search).get('draft')
    if (code) { history.replaceState(null, '', location.pathname + location.search); id = (await api('/redeem', 'POST', { code })).draft_id }
    await loadOptions()
    if (id) renderDraft(await api(`/drafts/${id}`))
  } catch (error) { if (error.status !== 401) message(error.message) }
}
boot()
