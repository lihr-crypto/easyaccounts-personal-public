import { DatabaseSync } from 'node:sqlite'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { ApiError, requireValue } from './errors.mjs'
import { normalizeImage } from './recognition.mjs'
import { createHistoryStore, historyContext } from './history.mjs'
import { createBudgetStore } from './budgets.mjs'
import { currencyInfo, storedMoney } from './currency.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const clean = value => String(value ?? '').normalize('NFKC').trim()
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
export const money = storedMoney

export function createBridge({ dbPath = ':memory:', token, api, recognizer = null, historyRecognizer = null, baseCurrency='CNY', backupStatus = async () => null, now = Date.now, timezone = 'Asia/Tokyo' }) {
  const currency=currencyInfo(baseCurrency)
  requireValue(typeof token === 'string' && token.length >= 24, '请配置足够长的连接码')
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,data TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'ready',
      payload TEXT,submitted_data TEXT,flow_id INTEGER,review_hash TEXT,review_used INTEGER NOT NULL DEFAULT 0,expires INTEGER NOT NULL);`)
  db.exec('CREATE TABLE IF NOT EXISTS bridge_profile(id INTEGER PRIMARY KEY CHECK(id=1),currency TEXT NOT NULL)')
  const profile=db.prepare('SELECT currency FROM bridge_profile WHERE id=1').get()
  if(profile)requireValue(profile.currency===baseCurrency,'币种与现有草稿数据库不匹配，请使用独立账本')
  else {
    const drafts=Number(db.prepare('SELECT COUNT(*) AS count FROM drafts').get().count)
    const hasBudgets=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='budgets'").get()
    const settings=hasBudgets?Number(db.prepare('SELECT COUNT(*) AS count FROM budgets').get().count):0
    requireValue(baseCurrency==='CNY'||(drafts===0&&settings===0),'不能将已有人民币草稿或预算改成日元，请新建账本')
    db.prepare('INSERT INTO bridge_profile(id,currency) VALUES(1,?)').run(baseCurrency)
  }
  const cookieName=baseCurrency==='JPY'?'shortcut_session_jpy':'shortcut_session'
  const response = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
  const sign = data => { const payload = Buffer.from(JSON.stringify(data)).toString('base64url'); return `${payload}.${createHmac('sha256', token).update(payload).digest('base64url')}` }
  const cookie = (scope, request) => ({ 'Set-Cookie': `${cookieName}=${sign({ draft: scope, exp: now() + 86_400_000 })}; HttpOnly; SameSite=Strict; Path=/shortcut/; Max-Age=86400${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}` })
  function auth(request) {
    const bearer = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
    if (equal(bearer, token)) return '*'
    const encoded = request.headers.get('Cookie')?.split(';').map(item=>item.trim()).find(item=>item.startsWith(cookieName+'='))?.slice(cookieName.length+1)
    if (encoded) {
      const [payload, signature] = encoded.split('.')
      if (equal(signature, createHmac('sha256', token).update(payload ?? '').digest('base64url'))) {
        try { const data = JSON.parse(Buffer.from(payload, 'base64url')); if (data.exp > now() && typeof data.draft === 'string') return data.draft } catch {}
      }
    }
    throw new ApiError(401, '请先输入连接码')
  }
  function draft(id, scope) {
    requireValue(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id), '草稿编号无效')
    requireValue(scope === '*' || scope === id, '此连接只能操作当前草稿', 403)
    const row = db.prepare('SELECT * FROM drafts WHERE id=?').get(id)
    requireValue(row, '草稿不存在', 404)
    requireValue(row.expires > now() || ['pending', 'saved'].includes(row.state) || JSON.parse(row.data).history_batch_id, '草稿已过期，请重新识别', 410)
    return row
  }
  function publicDraft(row) {
    const source = JSON.parse(row.data)
    return { draft_id: row.id, client_id: row.id, state: row.state, flow_id: row.flow_id, ...source,
      ...(row.submitted_data ? { ...JSON.parse(row.submitted_data), warnings: [] } : {}) }
  }
  const historyStore = createHistoryStore({ db, now, publicDraft })
  const budgets = createBudgetStore(db,now,baseCurrency)
  async function options() {
    const [accounts, roots, actions] = await Promise.all([
      api.request('/account/getAccount'), api.request('/type/getType'), api.request('/action/getAction'),
    ])
    const actionIds = Object.fromEntries([['expense', '支出'], ['income', '收入'], ['transfer', '内部转账']].map(([mode, name]) => [mode, actions.find(action => action.hname === name)?.id]))
    const categories = []
    function walk(nodes, actionId = null, prefix = '') {
      for (const node of nodes ?? []) {
        if (node.disable || node.archive) continue
        const inherited = node.action?.id ?? actionId
        const name = prefix ? `${prefix} / ${node.tname}` : node.tname
        if (node.childrenTypes?.length) walk(node.childrenTypes, inherited, name)
        else categories.push({ id: node.id, name, shortName: node.tname, group:prefix, actionId: inherited, analysisDisabled: node.analysisDisable === true })
      }
    }
    walk(roots)
    return { accounts: accounts.map(item => ({ id: item.id, name: item.name, accountType: item.accountType ?? 0 })), categories, actionIds, currency:baseCurrency,currency_name:currency.name,fraction_digits:currency.fractionDigits }
  }
  function canonical(body, opts) {
    requireValue(body.confirmed === true, '核对后请确认保存')
    requireValue(body.currency === baseCurrency, `当前账本按${currency.name}记录，请先确认币种或完成换算`)
    requireValue(['expense', 'income', 'transfer'].includes(body.type), '请选择交易类型')
    const actionId = opts.actionIds[body.type]
    requireValue(Number.isInteger(actionId), '账本缺少相应的收支操作')
    const accountId = Number(body.account_id), typeId = Number(body.category_id)
    requireValue(opts.accounts.some(item => item.id === accountId), '请选择有效的付款账户')
    const category = opts.categories.find(item => item.id === typeId)
    requireValue(category && (category.actionId === null || category.actionId === actionId), '请选择与交易类型一致的分类')
    const date = clean(body.date || body.datetime?.slice(0, 10))
    requireValue(validDate(date), '请确认有效的交易日期')
    const accountToId = body.type === 'transfer' ? Number(body.account_to_id) : 0
    if (body.type === 'transfer') requireValue(accountToId !== accountId && opts.accounts.some(item => item.id === accountToId), '请选择不同的转入账户')
    const merchant = clean(body.merchant), note = clean(body.note)
    requireValue(merchant && merchant.length <= 160, '请填写商户或交易说明')
    const combined = [merchant, note].filter(Boolean).join(' · ')
    requireValue(combined.length <= 100, '商户与备注合计不能超过 100 字，请缩短说明')
    return { money: money(body.amount,baseCurrency), fDate: date, actionId, accountId, accountToId, typeId, note: combined, from: 'Shortcut', images: [], collect: false }
  }
  async function handle(request) {
    try {
      const url = new URL(request.url)
      const origin = request.headers.get('Origin')
      requireValue(!origin || origin === url.origin, '只允许从本记账页面提交', 403)
      const path = url.pathname.replace(/^\/api/, '')
      if (path === '/health' && request.method === 'GET') return response({ ok: true,currency:baseCurrency,currency_name:currency.name,fraction_digits:currency.fractionDigits, recognition_ready: Boolean(recognizer), history_recognition_ready: Boolean(historyRecognizer), demo_available: true })
      let body = {}
      if (request.method === 'POST') {
        let raw = await request.text()
        requireValue(Buffer.byteLength(raw) <= 12 * 1024 * 1024, '请求内容过大', 413)
        try { body = JSON.parse(raw) } catch { throw new ApiError(400, '请求格式无效') }
        requireValue(body && typeof body === 'object' && !Array.isArray(body), '请求格式无效')
      }
      if (path === '/session' && request.method === 'POST') {
        requireValue(equal(body.token, token), '连接码不正确', 401)
        return response({ ok: true }, 200, cookie('*', request))
      }
      if (path === '/redeem' && request.method === 'POST') {
        requireValue(typeof body.code === 'string' && body.code.length < 128, '确认链接无效', 401)
        const row = db.prepare('SELECT * FROM drafts WHERE review_hash=? AND review_used=0').get(sha(body.code))
        requireValue(row && row.expires > now(), '确认链接已使用或过期，请重新打开草稿', 401)
        const changed = db.prepare('UPDATE drafts SET review_used=1 WHERE id=? AND review_used=0').run(row.id)
        requireValue(changed.changes === 1, '确认链接已使用', 401)
        let scope = row.id
        try { if (auth(request) === '*') scope = '*' } catch {}
        return response({ ok: true, draft_id: row.id }, 200, cookie(scope, request))
      }
      const scope = auth(request)
      const overviewMatch = path.match(/^\/overview\/((?:19|20)\d{2}-\d{2})$/)
      if (overviewMatch && request.method === 'GET') {
        requireValue(scope==='*', '请使用连接码查看资产与预算',403)
        const month = overviewMatch[1]; budgets.get(month)
        const [stats,opts,backup] = await Promise.all([api.request(`/personal/overview/${month}`),options(),backupStatus()])
        requireValue(stats?.month===month && stats.currency===baseCurrency, '资产统计币种不匹配，请检查账本配置',502)
        const budget = budgets.summary(stats)
        for(const row of budget.categories) {
          const category=opts.categories.find(item=>item.id===row.id)
          row.name=category?.name||row.name; row.excluded=category?.analysisDisabled===true
          row.short_name=category?.shortName||row.name;row.group=category?.group||''
        }
        const ordering=new Map(opts.categories.map((item,index)=>[item.id,index]))
        budget.categories.sort((a,b)=>(ordering.get(a.id)??Number.MAX_SAFE_INTEGER)-(ordering.get(b.id)??Number.MAX_SAFE_INTEGER))
        return response({ok:true,...stats,budget,backup,currency_name:currency.name,fraction_digits:currency.fractionDigits,recognition_ready:Boolean(recognizer),history_recognition_ready:Boolean(historyRecognizer)})
      }
      const budgetMatch = path.match(/^\/budgets\/((?:19|20)\d{2}-\d{2})$/)
      if(budgetMatch && request.method==='POST') {
        requireValue(scope==='*', '请使用连接码设置预算',403)
        const opts=await options()
        return response({ok:true,...budgets.save(budgetMatch[1],body,opts.categories.filter(item=>!item.analysisDisabled && (item.actionId===null || item.actionId===opts.actionIds.expense)))})
      }
      if (path === '/options' && request.method === 'GET') return response({ ok: true, can_create: scope === '*', ...await options() })
      if(path==='/drafts/manual'&&request.method==='POST') {
        requireValue(scope==='*','请使用连接码创建账目',403)
        const id=randomUUID(),date=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now()))
        const data={merchant:'',amount:'',datetime:date,type:'expense',currency:baseCurrency,category:'',note:'',manual:true,demo:false}
        db.prepare('INSERT INTO drafts(id,data,expires) VALUES(?,?,?)').run(id,JSON.stringify(data),now()+86400000)
        return response({ok:true,...publicDraft(draft(id,scope))})
      }
      if (path === '/history/recognize' && request.method === 'POST') {
        requireValue(scope === '*', '请使用连接码导入历史账单', 403)
        const context = historyContext(body)
        const image = body.demo === true ? null : normalizeImage(body.image)
        requireValue(body.demo !== true || !body.image, '示例请求不应附带截图')
        const source = image ? historyStore.sourceHash(image, context) : baseCurrency==='JPY'?'demo-history-v1-JPY':'demo-history-v1'
        const existing = historyStore.find(source)
        if (existing) return response({ ok: true, reused: true, ...historyStore.read(existing) })
        requireValue(body.demo === true || historyRecognizer, '历史截图识别服务尚未连接，可先体验示例', 503)
        const result = body.demo === true ? { transactions: [
          { merchant: '虚拟早餐店', amount: '12.50', datetime: '2024-06-02', date_text: '2024年6月2日', category: '餐饮', type: 'expense', currency: 'CNY' },
          { merchant: '虚拟早餐店', amount: '12.50', datetime: '2024-06-02', date_text: '2024年6月2日', category: '餐饮', type: 'expense', currency: 'CNY', note: '相同日期和金额也可能是两笔真实消费，请核对' },
          { merchant: '虚拟工资', amount: '5000.00', datetime: '', date_text: '6月1日，年份未显示', category: '工资', type: 'income', currency: 'CNY' },
        ] } : await historyRecognizer(image, await options(), context)
        if(body.demo===true&&baseCurrency==='JPY')for(const [index,row] of result.transactions.entries()){row.currency='JPY';row.amount=index===2?'250000':'650'}
        // Another request may have recognized the same image while the model was running.
        return response({ ok: true, ...historyStore.save(source, body.demo === true ? '历史账单演示' : body.filename, result, context, body.demo === true) })
      }
      if (path === '/history/batches' && request.method === 'GET') {
        requireValue(scope === '*', '请使用连接码查看历史导入批次', 403)
        return response({ ok: true, batches: historyStore.list() })
      }
      const batchMatch = path.match(/^\/history\/batches\/([a-f0-9-]{36})$/)
      if (batchMatch && request.method === 'GET') {
        requireValue(scope === '*', '请使用连接码查看历史导入批次', 403)
        return response({ ok: true, ...historyStore.read(batchMatch[1]) })
      }
      if (path === '/recognize' && request.method === 'POST') {
        requireValue(scope === '*', '请使用连接码创建新的草稿', 403)
        const opts = await options()
        let value
        if (body.demo === true) {
          requireValue(!body.image && !body.base64, '示例请求不应附带截图')
          const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now()))
          value = { merchant: '虚拟咖啡店', amount: baseCurrency==='JPY'?'450':'28.50', datetime: date, category: '餐饮', note: '示例草稿，可以修改后试用', type: 'expense', currency:baseCurrency }
        } else {
          requireValue(recognizer, '截图识别服务尚未连接，可先体验示例草稿', 503)
          value = await recognizer(normalizeImage(body.image || body.base64), opts)
        }
        const id = randomUUID(), reviewCode = randomBytes(24).toString('base64url')
        const data = { merchant: clean(value.merchant).slice(0, 160), amount: clean(value.amount), datetime: clean(value.datetime),
          category: clean(value.category), note: clean(value.note ?? value.description).slice(0, 300),
          currency: clean(value.currency), type: ['expense', 'income', 'transfer'].includes(value.type) ? value.type : '', demo: body.demo === true }
        db.prepare('INSERT INTO drafts(id,data,review_hash,expires) VALUES (?,?,?,?)').run(id, JSON.stringify(data), sha(reviewCode), now() + 86_400_000)
        const row = draft(id, scope)
        return response({ ok: true, ...publicDraft(row), books: opts.accounts.map(item => item.name),
          review_url: `${url.origin}/shortcut/?draft=${id}#review=${reviewCode}` })
      }
      const match = path.match(/^\/drafts\/([a-f0-9-]{36})$/)
      if (match && request.method === 'GET') return response({ ok: true, ...publicDraft(draft(match[1], scope)), duplicate_ids: historyStore.duplicates(match[1]) })
      if (match && request.method === 'DELETE') {
        const row = draft(match[1], scope)
        requireValue(['ready', 'cancelled'].includes(row.state), '已经提交的草稿不能取消；保存结果未确认时请先重试', 409)
        db.prepare("UPDATE drafts SET state='cancelled' WHERE id=?").run(row.id)
        return response({ ok: true, state: 'cancelled' })
      }
      if (path === '/transactions' && request.method === 'POST') {
        let row = draft(body.draft_id || body.client_id, scope)
        requireValue(row.state !== 'cancelled', '草稿已取消，请重新识别', 409)
        requireValue(body.confirmed === true, '核对后请确认保存')
        if (!row.payload && JSON.parse(row.data).history_batch_id) {
          requireValue(body.history_balance_confirmed === true, '历史账单会改变账户余额，请先确认期初余额和导入口径')
          if (historyStore.duplicates(row.id).length) requireValue(body.duplicate_confirmed === true, '存在疑似重复账单，请确认这是一笔需要单独保留的交易')
        }
        const flow = row.payload && body.retry === true ? JSON.parse(row.payload) : canonical(body, await options())
        const payload = JSON.stringify(flow)
        row = draft(row.id, scope)
        requireValue(row.state !== 'cancelled', '草稿已取消，请重新识别', 409)
        requireValue(!row.payload || row.payload === payload, '该草稿已提交，重试时请保留相同内容', 409)
        const sourceCurrency = JSON.parse(row.data).currency
        if (!row.payload && sourceCurrency && sourceCurrency !== baseCurrency) requireValue(body.converted === true, `请明确确认已将金额换算为${currency.name}`)
        const submitted = row.submitted_data || JSON.stringify({ merchant: clean(body.merchant), amount: flow.money,
          datetime: flow.fDate, date: flow.fDate, currency:baseCurrency, type: body.type, note: clean(body.note),
          account_id: flow.accountId, account_to_id: flow.accountToId, category_id: flow.typeId })
        db.prepare("UPDATE drafts SET state='pending',payload=?,submitted_data=? WHERE id=?").run(payload, submitted, row.id)
        let result
        try {
          result = await api.request('/flow/addExternalFlow', { method: 'POST', payload: { requestId: row.id, flow } })
        } catch (error) {
          if (error.status >= 400 && error.status < 500) db.prepare("UPDATE drafts SET state='ready',payload=NULL,submitted_data=NULL WHERE id=? AND state='pending'").run(row.id)
          else throw new ApiError(503, '保存结果暂未确认，请用同一草稿重试', true)
          throw error
        }
        db.prepare("UPDATE drafts SET state='saved',flow_id=? WHERE id=?").run(result.flowId, row.id)
        return response({ ok: true, flow_id: result.flowId, duplicate: result.duplicate, deleted: result.deleted })
      }
      return response({ ok: false, error: '入口不存在' }, 404)
    } catch (error) {
      return response({ ok: false, error: error instanceof ApiError ? error.message : '服务暂时不可用，请保留草稿后重试', pending: Boolean(error.pending) }, error instanceof ApiError ? error.status : 500)
    }
  }
  return { handle, close: () => db.close(), options }
}
