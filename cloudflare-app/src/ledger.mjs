import {requireValue,yen,decimal,dateValid,text,hash} from './money.mjs'
import {canonicalizeFamilyRows} from './family-ledger.mjs'
export const accountDTO = row => ({id:row.id,name:row.name,money:decimal(row.money),exemptMoney:decimal(row.exempt_money),accountType:row.account_type,note:row.note,card:row.card,createTime:row.created_at})
export const actionDTO = row => ({id:row.id,hname:row.name,handle:row.handle,exempt:!!row.exempt,exemptMode:row.exempt_mode,disable:!!row.disabled})
export async function categories(db, {all=false,actionId=null,archived=false}={}) {
  const {results:actions} = await db.prepare('SELECT * FROM actions').all()
  const {results:rows} = await db.prepare('SELECT * FROM categories ORDER BY id').all()
  const actionMap = new Map(actions.map(row=>[row.id,actionDTO(row)]))
  const mapped = rows.map(row=>({id:row.id,tname:row.name,parent:row.parent,actionId:row.action_id,action:actionMap.get(row.action_id),hasChild:rows.some(child=>child.parent===row.id),archive:!!row.archived,disable:!!row.disabled,analysisDisable:!!row.analysis_disabled,childrenTypes:[]}))
  const visible = mapped.filter(row=>all || (!row.disable && (archived?row.archive:!row.archive)))
  const roots = []
  for (const row of visible) {
    const parent=visible.find(item=>item.id===row.parent)
    if(parent){row.actionId??=parent.actionId;row.action??=parent.action;parent.childrenTypes.push(row)}
    else roots.push(row)
  }
  return actionId===null?roots:roots.filter(row=>row.actionId===actionId || row.childrenTypes.some(child=>child.actionId===actionId))
}
function normalizedFlow(body) {
  const money=yen(body.money,{positive:true})
  requireValue(dateValid(body.fDate), '请填写有效日期')
  requireValue([body.accountId,body.actionId,body.typeId].every(Number.isSafeInteger), '账户、收支和分类必填')
  requireValue(!body.images?.length, '附件尚未迁移，请先移除图片')
  return {money,fDate:body.fDate,actionId:body.actionId,accountId:body.accountId,accountToId:body.accountToId||null,typeId:body.typeId,note:text(body.note||''),collect:!!body.collect}
}
async function validAction(db,body){
  const action=await db.prepare('SELECT * FROM actions WHERE id=? AND disabled=0').bind(body.actionId).first()
  requireValue(action, '请选择有效收支类型')
  const category=await db.prepare('SELECT c.*,p.action_id AS inherited_action FROM categories c LEFT JOIN categories p ON p.id=c.parent WHERE c.id=?').bind(body.typeId).first()
  requireValue(category && !category.archived && !category.disabled && (category.action_id??category.inherited_action)===body.actionId,'请选择该收支的有效叶子分类')
  requireValue(!(await db.prepare('SELECT 1 FROM categories WHERE parent=? AND disabled=0 AND archived=0').bind(body.typeId).first()),'分组不能作为记账分类')
  if(action.handle===2) requireValue(Number.isSafeInteger(body.accountToId) && body.accountToId!==body.accountId,'请选择不同的转入账户')
  else requireValue(!body.accountToId, '普通收支不应包含转入账户')
  const accounts=(await db.prepare('SELECT * FROM accounts WHERE id IN (?,?) AND disabled=0').bind(body.accountId,body.accountToId||body.accountId).all()).results
  requireValue(accounts.length===(action.handle===2?2:1), '账户已停用或不存在')
  if(action.exempt && action.handle!==2) requireValue(accounts[0].account_type!==1, '负债账户不支持豁免收支')
  if(action.handle===2){
    requireValue(!(accounts.find(a=>a.id===body.accountId)?.account_type===1 && [1,3].includes(action.exempt_mode)),'负债账户不支持转出豁免')
    requireValue(!(accounts.find(a=>a.id===body.accountToId)?.account_type===1 && [2,3].includes(action.exempt_mode)),'负债账户不支持转入豁免')
  }
  return action
}
export async function saveFlow(db, body, requestId) {
  requireValue(typeof requestId==='string' && /^[A-Za-z0-9_-]{12,100}$/.test(requestId), '缺少稳定的记账请求编号')
  const canonical=normalizedFlow(body),money=canonical.money,digest=await hash(JSON.stringify(canonical))
  const old=await db.prepare('SELECT id,payload_hash,disabled FROM flows WHERE request_id=?').bind(requestId).first()
  if(old){requireValue(old.payload_hash===digest,'该请求已保存其他内容',409);return {flowId:old.id,duplicate:true,deleted:!!old.disabled}}
  const action=await validAction(db,canonical)
  try {
    await db.prepare('INSERT INTO flows(request_id,payload_hash,money,fdate,account_id,account_to_id,action_id,type_id,handle,exempt,exempt_mode,note,collect,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(requestId,digest,money,body.fDate,body.accountId,canonical.accountToId,body.actionId,body.typeId,action.handle,action.exempt,action.exempt_mode,canonical.note,Number(canonical.collect),'manual').run()
  } catch(error) {
    const existing=await db.prepare('SELECT id,payload_hash,disabled FROM flows WHERE request_id=?').bind(requestId).first()
    if(!existing) throw error
    requireValue(existing.payload_hash===digest,'并发请求内容冲突',409)
    return {flowId:existing.id,duplicate:true,deleted:!!existing.disabled}
  }
  const saved=await db.prepare('SELECT id FROM flows WHERE request_id=?').bind(requestId).first()
  return {flowId:saved.id,duplicate:false,deleted:false}
}
export async function updateFlow(db,id,body){
  const canonical=normalizedFlow(body)
  requireValue(Number.isSafeInteger(body.revision)&&body.revision>=1,'请重新打开流水后再保存',409)
  const record=await db.prepare('SELECT * FROM flows WHERE id=?').bind(id).first()
  requireValue(record&&!record.disabled,'流水已删除，未重新入账',409)
  const asCanonical=row=>({money:row.money,fDate:row.fdate,actionId:row.action_id,accountId:row.account_id,accountToId:row.account_to_id,typeId:row.type_id,note:row.note,collect:!!row.collect})
  const same=row=>JSON.stringify(asCanonical(row))===JSON.stringify(canonical)
  if(same(record))return {flowId:id,revision:record.revision,duplicate:true}
  requireValue(record.revision===body.revision,'流水已在其他页面修改，请刷新后再保存',409)
  const action=await validAction(db,canonical)
  let result
  try{
    result=await db.prepare('UPDATE flows SET money=?,fdate=?,account_id=?,account_to_id=?,action_id=?,type_id=?,handle=?,exempt=?,exempt_mode=?,note=?,collect=?,revision=revision+1 WHERE id=? AND revision=? AND disabled=0')
      .bind(canonical.money,canonical.fDate,canonical.accountId,canonical.accountToId,canonical.actionId,canonical.typeId,action.handle,action.exempt,action.exempt_mode,canonical.note,Number(canonical.collect),id,body.revision).run()
  }catch(error){throw Object.assign(new Error('账户、分类或收支配置已改变，未保存，请刷新后重试'),{status:409,cause:error})}
  const final=await db.prepare('SELECT * FROM flows WHERE id=?').bind(id).first()
  requireValue(final&&!final.disabled&&same(final),'流水已在其他页面修改或删除，请刷新后核对',409)
  return {flowId:id,revision:final.revision,duplicate:result.meta.changes===0}
}
export async function flowRows(db, {start='1900-01-01',end='2099-12-31',handle=3,accountId,types,actions,collect,note,order=0}={}) {
  requireValue(dateValid(start)&&dateValid(end)&&start<=end,'日期范围无效')
  const where=['f.disabled=0','f.fdate>=?','f.fdate<=?'],values=[start,end]
  if([0,1,2].includes(handle)){where.push('f.handle=?');values.push(handle)}
  if(accountId){requireValue(Number.isSafeInteger(accountId),'账户编号无效');where.push('(f.account_id=? OR f.account_to_id=?)');values.push(accountId,accountId)}
  if(types?.length){
    requireValue(Array.isArray(types)&&types.length<=100&&types.every(Number.isSafeInteger),'筛选条件无效')
    const aliases=(await db.prepare('SELECT source_id,target_id FROM family_category_aliases').all()).results
    types=[...new Set([...types,...aliases.filter(a=>types.includes(a.target_id)).map(a=>a.source_id)])]
  }
  for(const [column,array] of [['f.type_id',types],['f.action_id',actions]])if(array?.length){requireValue(Array.isArray(array)&&array.length<=100&&array.every(Number.isSafeInteger),'筛选条件无效');where.push(`${column} IN (${array.map(()=>'?').join(',')})`);values.push(...array)}
  if(collect)where.push('f.collect=1')
  if(note){where.push('f.note LIKE ?');values.push('%'+text(note)+'%')}
  const {results}=await db.prepare(`SELECT f.*,a.name AS aname,b.name AS to_name,t.name AS tname,t.analysis_disabled,c.name AS hname FROM flows f JOIN accounts a ON a.id=f.account_id LEFT JOIN accounts b ON b.id=f.account_to_id JOIN categories t ON t.id=f.type_id JOIN actions c ON c.id=f.action_id WHERE ${where.join(' AND ')} ORDER BY f.fdate ${order===1?'ASC':'DESC'},f.id DESC`).bind(...values).all()
  return canonicalizeFamilyRows(db,results)
}
export function stats(rows) {
  let income=0,spent=0,excluded=0
  const groups=new Map()
  for(const row of rows){
    if(row.handle===2 || row.exempt || row.analysis_disabled){excluded++;continue}
    if(row.handle===0)income+=row.money;else spent+=row.money
    const key=row.type_id+':'+row.handle
    const group=groups.get(key)||{id:row.type_id,name:row.tname,handle:row.handle,spent:0,count:0}
    group.spent+=row.money;group.count++;groups.set(key,group)
  }
  return {income,spent,excluded,categories:[...groups.values()]}
}
export function flowDTO(row) {return {id:row.id,revision:row.revision,typeId:row.type_id,analysisDisabled:!!row.analysis_disabled,money:decimal(row.money),fdate:row.fdate,tname:row.tname,aname:row.aname,hname:row.hname,handle:row.handle,note:row.note,collect:!!row.collect,exempt:!!row.exempt,hasImages:false,from:row.source,toAName:row.to_name}}
export function listDTO(rows){const s=stats(rows);return {flows:rows.map(flowDTO),totalIn:decimal(s.income),totalOut:decimal(s.spent),totalEarn:decimal(s.income-s.spent),typeList:s.categories.map(c=>({typeId:c.id,typeName:c.name,money:decimal(c.spent),parent:false}))}}
