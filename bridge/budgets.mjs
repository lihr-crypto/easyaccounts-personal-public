import { requireValue } from './errors.mjs'
import { storedMoney } from './currency.mjs'
const validMonth = value => typeof value === 'string' && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(value)
const cents = value => {
  const text = String(value ?? '').trim()
  requireValue(/^-?\d{1,15}(\.\d{1,2})?$/.test(text), '金额格式无效')
  const negative = text.startsWith('-'), [whole,fraction=''] = text.replace(/^-/, '').split('.')
  return (BigInt(whole)*100n + BigInt(fraction.padEnd(2,'0'))) * (negative?-1n:1n)
}
const amount = value => `${value<0n?'-':''}${(value<0n?-value:value)/100n}.${String((value<0n?-value:value)%100n).padStart(2,'0')}`
export function createBudgetStore(db, now,currency='CNY') {
  db.exec('CREATE TABLE IF NOT EXISTS budgets(month TEXT PRIMARY KEY,revision INTEGER NOT NULL,data TEXT NOT NULL,updated INTEGER NOT NULL)')
  function get(month) {
    requireValue(validMonth(month), '月份无效')
    const row = db.prepare('SELECT * FROM budgets WHERE month=?').get(month)
    return row ? { month, revision:row.revision, allocations:[],source_note:'', ...JSON.parse(row.data), updated_at:new Date(row.updated).toISOString() } : {month,revision:0,total:null,categories:[],allocations:[],source_note:'',updated_at:null}
  }
  function save(month, body, choices) {
    requireValue(validMonth(month), '月份无效')
    requireValue(Number.isSafeInteger(body.revision) && body.revision>=0, '预算版本无效')
    const normal = value => {const text=storedMoney(value,currency,{positive:false}); const result=cents(text); requireValue(result>=0n && result<=999999999999n, '预算应为非负金额，最多两位小数'); return amount(result) }
    const previous=get(month)
    const note = value => {requireValue(typeof value==='string'&&value.length<=240,'预算说明最多 240 字');return value.trim()}
    const total = body.total===null || body.total==='' ? null : normal(body.total)
    requireValue(Array.isArray(body.categories) && body.categories.length<=100, '分类预算格式无效')
    const seen = new Set()
    const categories = body.categories.map(item => {
      requireValue(Number.isSafeInteger(item.category_id) && !seen.has(item.category_id), '分类预算不能重复')
      seen.add(item.category_id)
      requireValue(choices.some(choice=>choice.id===item.category_id), '请选择有效支出分类')
      const detail=note(item.note??previous.categories.find(row=>row.category_id===item.category_id)?.note??'')
      return {category_id:item.category_id,limit:normal(item.limit),...(detail?{note:detail}:{})}
    })
    requireValue(total===null || categories.reduce((sum,item)=>sum+cents(item.limit),0n)<=cents(total), '分类预算之和不能超过月度总预算')
    const rawAllocations=body.allocations===undefined?previous.allocations:body.allocations
    requireValue(Array.isArray(rawAllocations)&&rawAllocations.length<=30,'资金分配格式无效')
    const allocationNames=new Set()
    const allocations=rawAllocations.map(item=>{
      requireValue(item&&typeof item.name==='string'&&item.name.trim().length>0&&item.name.trim().length<=80,'请填写有效的资金分配名称')
      const name=item.name.trim(),key=name.toLowerCase()
      requireValue(!allocationNames.has(key),'资金分配名称不能重复');allocationNames.add(key)
      requireValue(['investment','savings'].includes(item.kind),'资金分配类型无效')
      const detail=note(item.note??'')
      return {name,kind:item.kind,amount:normal(item.amount),...(detail?{note:detail}:{})}
    })
    const source_note=note(body.source_note===undefined?previous.source_note:body.source_note)
    const data = JSON.stringify({total,categories,allocations,source_note})
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = get(month)
      requireValue(current.revision===body.revision, '预算已在其他页面修改，请刷新后再保存',409)
      db.prepare('INSERT INTO budgets(month,revision,data,updated) VALUES (?,?,?,?) ON CONFLICT(month) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated=excluded.updated').run(month,current.revision+1,data,now())
      db.exec('COMMIT')
    } catch(error) {db.exec('ROLLBACK');throw error}
    return get(month)
  }
  function summary(stats) {
    const settings = get(stats.month), spent=cents(stats.spent)
    const status = (limit,used) => limit===null?{limit:null,remaining:null,over:false}:{limit,remaining:amount(cents(limit)-used),over:used>cents(limit)}
    const categories = new Map(stats.categories.map(row=>[row.id,{...row, ...status(settings.categories.find(item=>item.category_id===row.id)?.limit??null,cents(row.spent))}]))
    for(const item of settings.categories) if(!categories.has(item.category_id)) categories.set(item.category_id,{id:item.category_id,name:'分类预算',spent:'0.00',count:0,...status(item.limit,0n)})
    for(const row of categories.values())row.note=settings.categories.find(item=>item.category_id===row.id)?.note||''
    const allocated=settings.allocations.reduce((sum,item)=>sum+cents(item.amount),0n)
    return {settings,total:status(settings.total,spent),categories:[...categories.values()],allocation_plan:{items:settings.allocations,total:amount(allocated),planned_total:settings.total===null?null:amount(cents(settings.total)+allocated)}}
  }
  return {get,save,summary}
}
