import {requireValue,yen,decimal,monthValid,text} from './money.mjs'
export function budgetSettings(row,month) {
  return row?{month,revision:row.revision,allocations:[],source_note:'',...JSON.parse(row.data),updated_at:new Date(row.updated).toISOString()}:{month,revision:0,total:null,categories:[],allocations:[],source_note:'',updated_at:null}
}
export async function saveBudget(db, month, body) {
  requireValue(monthValid(month),'月份无效')
  const old=budgetSettings(await db.prepare('SELECT * FROM budgets WHERE month=?').bind(month).first(),month)
  requireValue(Number.isSafeInteger(body.revision)&&body.revision===old.revision,'预算已修改，请刷新后保存',409)
  const normal=value=>{const amount=yen(value);requireValue(amount>=0,'预算必须非负');return decimal(amount)}
  const total=body.total===null||body.total===''?null:normal(body.total)
  requireValue(Array.isArray(body.categories)&&body.categories.length<=100,'分类预算格式无效')
  const choices=(await db.prepare('SELECT c.id,c.archived FROM categories c LEFT JOIN categories p ON p.id=c.parent JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id) WHERE c.disabled=0 AND c.analysis_disabled=0 AND a.handle=1 AND a.exempt=0 AND a.disabled=0 AND NOT EXISTS(SELECT 1 FROM categories d WHERE d.parent=c.id AND d.disabled=0 AND d.archived=0)').all()).results.filter(row=>!row.archived||old.categories.some(item=>item.category_id===row.id)).map(row=>row.id)
  const seen=new Set()
  const categories=body.categories.map(item=>{
    requireValue(choices.includes(item.category_id)&&!seen.has(item.category_id),'请选择不重复的有效支出项目')
    seen.add(item.category_id)
    return {category_id:item.category_id,limit:normal(item.limit),note:text(item.note??old.categories.find(row=>row.category_id===item.category_id)?.note??'',240)}
  })
  requireValue(total===null||categories.reduce((sum,item)=>sum+yen(item.limit),0)<=yen(total),'分类预算合计超过总预算')
  const raw=body.allocations??old.allocations
  requireValue(Array.isArray(raw)&&raw.length<=30,'资金分配格式无效')
  const names=new Set()
  const allocations=raw.map(item=>{
    const name=text(item.name,80)
    requireValue(name&&!names.has(name.toLowerCase())&&['investment','savings'].includes(item.kind),'资金分配名称或类型无效')
    names.add(name.toLowerCase())
    return {name,kind:item.kind,amount:normal(item.amount),note:text(item.note||'',240)}
  })
  const data=JSON.stringify({total,categories,allocations,source_note:text(body.source_note??old.source_note,240)})
  const result=await db.prepare('INSERT INTO budgets(month,revision,data,updated) VALUES(?,?,?,?) ON CONFLICT(month) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated=excluded.updated WHERE budgets.revision=?')
    .bind(month,body.revision+1,data,Date.now(),body.revision).run()
  requireValue(result.meta.changes===1,'预算已修改，请刷新后保存',409)
  return budgetSettings(await db.prepare('SELECT * FROM budgets WHERE month=?').bind(month).first(),month)
}
export function budgetSummary(settings,stats,{annualOnlyIds=[],excludedIds=[]}={}){
  const excluded=new Set([...annualOnlyIds,...excludedIds])
  const monthlySettings=settings.categories.filter(row=>!excluded.has(row.category_id))
  const oldAnnualAllocation=settings.categories.filter(row=>excluded.has(row.category_id)).reduce((sum,row)=>sum+yen(row.limit),0)
  const monthlyTotal=settings.total===null?null:decimal(Math.max(0,yen(settings.total)-oldAnnualAllocation))
  const monthlySpent=stats.categories.filter(row=>row.handle===1&&!excluded.has(row.id)).reduce((sum,row)=>sum+row.spent,0)
  const status=(limit,used)=>limit===null?{limit:null,remaining:null,over:false}:{limit,remaining:decimal(yen(limit)-used),over:used>yen(limit)}
  const names=new Map(stats.categories.filter(c=>c.handle===1&&!excluded.has(c.id)).map(c=>[c.id,c]))
  const ids=new Set([...names.keys(),...monthlySettings.map(c=>c.category_id)])
  const categories=[...ids].map(id=>{
    const spent=names.get(id)?.spent||0,limit=settings.categories.find(c=>c.category_id===id)
    return {id,name:names.get(id)?.name||'分类预算',spent:decimal(spent),count:names.get(id)?.count||0,...status(limit?.limit??null,spent),note:limit?.note||''}
  })
  const removed=new Set(excludedIds)
  const removedLimit=settings.categories.filter(row=>removed.has(row.category_id)).reduce((sum,row)=>sum+yen(row.limit),0)
  const allocated=settings.allocations.reduce((sum,item)=>sum+yen(item.amount),0)
  return {settings,annual_only_category_ids:annualOnlyIds,excluded_category_ids:excludedIds,total:{...status(monthlyTotal,monthlySpent),spent:decimal(monthlySpent)},categories,allocation_plan:{items:settings.allocations,total:decimal(allocated),planned_total:settings.total===null?null:decimal(Math.max(0,yen(settings.total)-removedLimit)+allocated)}}
}
