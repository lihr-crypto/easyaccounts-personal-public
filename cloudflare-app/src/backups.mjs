import {requireValue,hash,dateValid,monthValid,yen,text} from './money.mjs'
import {EXPENSE_PLAN} from './family-plan.mjs'
import {HOLDING_CATEGORIES,HOLDING_REGIONS,normaliseSettings} from './investments.mjs'

export const MAX_BACKUP_BYTES=10*1024*1024
const encoder=new TextEncoder(),MAX_BIND_BYTES=1500000,MAX_ROWS=50000
// D1 counts one db.batch invocation as one Worker query, regardless of the
// number of prepared statements inside it. Capture therefore keeps one
// per-table/per-row SELECT batch, avoiding a large aggregate JSON value. The
// mutation list still has a conservative local cap; it is not the D1 query cap.
const MAX_MUTATION_STATEMENTS=64,RESTORE_FIXED_STATEMENTS=24
const MEMBER_KEYS=Object.freeze({primary:true,partner:true})
const FAMILY_GROUPS=Object.freeze(Object.fromEntries([
  ...EXPENSE_PLAN.map(item=>[item.key,item.group]),
  ['salary','income']
]))
const schema={
  accounts:{key:'id',fields:{id:'id',name:'text',money:'int',exempt_money:'int',account_type:'accountType',note:'text',card:'text',disabled:'flag',created_at:'text'}},
  actions:{key:'id',fields:{id:'id',name:'text',handle:'handle',exempt:'flag',exempt_mode:'mode',disabled:'flag'}},
  categories:{key:'id',fields:{id:'id',name:'text',action_id:'id?',parent:'int',archived:'flag',disabled:'flag',analysis_disabled:'flag'}},
  category_preferences:{key:'category_id',fields:{category_id:'id',name:'text',icon:'text',position:'int',revision:'nonnegative'}},
  category_creation_requests:{key:'request_id',fields:{request_id:'text',direction:'direction',name:'text',icon:'text',category_id:'id?'}},
  category_budget_policies:{key:'category_id',fields:{category_id:'id',period:'period',enabled:'flag',revision:'nonnegative'}},
  drafts:{key:'id',fields:{id:'text',state:'state',created_at:'nonnegative',legacy_json:'json?',expires:'nonnegative?'}},
  flows:{key:'id',fields:{id:'id',request_id:'text',payload_hash:'text',money:'id',fdate:'date',account_id:'id',account_to_id:'id?',action_id:'id',type_id:'id',handle:'handle',exempt:'flag',exempt_mode:'mode',note:'text',collect:'flag',disabled:'flag',source:'text',revision:'nonnegative'}},
  budgets:{key:'month',fields:{month:'month',revision:'nonnegative',data:'json',updated:'nonnegative'}},
  annual_budgets:{key:'year',fields:{year:'year',revision:'nonnegative',data:'json',updated:'nonnegative'}},
  tags:{key:'id',fields:{id:'id',name:'text',color:'text'}},
  templates:{key:'id',fields:{id:'id',data:'json'}},
  asset_snapshots:{key:'day',fields:{day:'date',assets:'int',liabilities:'int',exempt_amount:'int',net_assets:'int',updated:'nonnegative'}},
  family_categories:{key:'key',fields:{key:'familyKey',category_id:'id',group_name:'familyGroup'}},
  family_category_aliases:{key:'source_id',fields:{source_id:'id',target_id:'id'}},
  family_funding:{key:'month',fields:{month:'month',revision:'positiveRevision',salary_budget:'safeYen',nisa_budget:'safeYen',nisa_actual:'safeYen?'}},
  family_plan_state:{key:'id',fields:{id:'id',member_key:'memberKey',year:'year',start_month:'month',guard:'guard'}},
  invest_settings:{key:'id',fields:{id:'guard',revision:'positiveRevision',data:'json',updated:'nonnegative'}},
  holdings:{key:'id',fields:{id:'id',name:'text',code:'text',category:'holdingCategory',region:'holdingRegion',leveraged:'flag',units:'text',cost:'nonnegative',currency:'jpy',principal_in_ledger:'flag',archived:'flag',revision:'positiveRevision',updated:'nonnegative'}},
  holding_valuations:{key:'id',fields:{id:'id',holding_id:'id',day:'date',market_value:'nonnegative',updated:'nonnegative'}},
}
const legacyTables=['accounts','actions','categories','category_preferences','category_creation_requests','category_budget_policies','drafts','flows','budgets','annual_budgets','tags','templates','asset_snapshots']
const familyTables=['family_categories','family_category_aliases','family_funding','family_plan_state']
// Insert order follows the foreign key: holdings before their valuations.
const investTables=['invest_settings','holdings','holding_valuations']
const tables=[...legacyTables,...familyTables,...investTables]
const familyDeleteOrder=['holding_valuations','holdings','invest_settings','family_category_aliases','family_categories','family_plan_state','family_funding','flows','category_preferences','category_creation_requests','category_budget_policies','categories','actions','drafts','accounts','budgets','annual_budgets','tags','templates']

const exactKeys=(value,keys)=>{
  requireValue(value&&typeof value==='object'&&!Array.isArray(value),'备份格式无效')
  const actual=Object.keys(value)
  requireValue(actual.length===keys.length&&actual.every(key=>keys.includes(key)),'备份字段不匹配，不能导入未知数据')
}
const validMemberKey=value=>value===null||(typeof value==='string'&&Object.hasOwn(MEMBER_KEYS,value))
function validValue(value,rule){
  if(rule.endsWith('?')){if(value===null)return true;rule=rule.slice(0,-1)}
  if(['int','id','nonnegative','positiveRevision','safeYen','flag','handle','mode','accountType','year','guard'].includes(rule)){
    if(!Number.isSafeInteger(value))return false
    if(rule==='id')return value>0
    if(rule==='nonnegative')return value>=0
    if(rule==='positiveRevision')return value>=1
    if(rule==='safeYen'){try{return yen(value)>=0}catch{return false}}
    if(rule==='flag'||rule==='accountType')return value===0||value===1
    if(rule==='handle')return value>=0&&value<=2
    if(rule==='mode')return value>=0&&value<=3
    if(rule==='year')return value>=1900&&value<=2099
    if(rule==='guard')return value===1
    return true
  }
  if(rule==='memberKey')return typeof value==='string'&&Object.hasOwn(MEMBER_KEYS,value)
  if(rule==='familyKey')return typeof value==='string'&&Object.hasOwn(FAMILY_GROUPS,value)
  if(rule==='familyGroup')return typeof value==='string'&&['variable','fixed','income'].includes(value)
  if(typeof value!=='string'||value.length>MAX_BIND_BYTES)return false
  if(rule==='date')return dateValid(value)
  if(rule==='month')return monthValid(value)
  if(rule==='direction')return ['income','expense'].includes(value)
  if(rule==='period')return ['month','year'].includes(value)
  if(rule==='state')return ['pending','saved','cancelled'].includes(value)
  if(rule==='holdingCategory')return HOLDING_CATEGORIES.includes(value)
  if(rule==='holdingRegion')return HOLDING_REGIONS.includes(value)
  if(rule==='jpy')return value==='JPY'
  if(rule==='json'){try{JSON.parse(value);return true}catch{return false}}
  return rule==='text'
}

function normaliseData(data,memberKey=null){
  exactKeys(data,tables)
  requireValue(validMemberKey(memberKey),'家庭账本成员身份无效')
  const result={},totalRows={value:0}
  for(const table of tables){
    const {fields,key}=schema[table],columns=Object.keys(fields),seen=new Set()
    requireValue(Array.isArray(data[table]),'备份数据表无效：'+table)
    totalRows.value+=data[table].length;requireValue(totalRows.value<=MAX_ROWS,'备份记录过多，请使用完整数据库备份恢复',413)
    result[table]=data[table].map(row=>{
      exactKeys(row,columns)
      for(const column of columns)requireValue(validValue(row[column],fields[column]),`备份数据无效：${table}.${column}`)
      requireValue(row[key]!==''&&!seen.has(row[key]),'备份中存在重复或空编号：'+table);seen.add(row[key])
      return Object.fromEntries(columns.map(column=>[column,row[column]]))
    }).sort((a,b)=>typeof a[key]==='number'?a[key]-b[key]:a[key]<b[key]?-1:a[key]>b[key]?1:0)
  }
  const sets=Object.fromEntries(tables.map(table=>[table,new Set(result[table].map(row=>row[schema[table].key]))]))
  const ref=(table,id)=>id===null||sets[table].has(id)
  for(const row of result.categories){requireValue(ref('actions',row.action_id),'备份分类的收支类型不存在');requireValue(row.parent===-1||row.parent===0||ref('categories',row.parent),'备份父分类不存在')}
  const parents=new Map(result.categories.map(row=>[row.id,row.parent])),done=new Set()
  for(const row of result.categories){const path=new Set();let id=row.id;while(id>0&&!done.has(id)){requireValue(!path.has(id),'备份分类存在循环引用');path.add(id);id=parents.get(id)}for(const visited of path)done.add(visited)}
  const categoryNames=new Map(result.categories.map(row=>[row.id,row.name]))
  const actionById=new Map(result.actions.map(row=>[row.id,row])),categoryById=new Map(result.categories.map(row=>[row.id,row]))
  const categoryAction=id=>{const row=categoryById.get(id);return row?.action_id??categoryById.get(row?.parent)?.action_id}
  for(const row of result.category_preferences)requireValue(ref('categories',row.category_id)&&row.name===categoryNames.get(row.category_id)&&row.name.length>0&&row.name.length<=50,'备份分类偏好不匹配')
  for(const row of [...result.category_budget_policies,...result.category_creation_requests])requireValue(ref('categories',row.category_id),'备份分类引用不存在')
  for(const row of result.category_creation_requests)requireValue(row.request_id.length>=12&&row.request_id.length<=100&&row.name.length>0&&row.name.length<=50,'备份分类创建记录无效')
  const requestIds=new Set()
  for(const row of result.flows){
    requireValue(ref('accounts',row.account_id)&&ref('accounts',row.account_to_id)&&ref('actions',row.action_id)&&ref('categories',row.type_id),'备份流水引用不存在')
    requireValue(row.handle!==2||(row.account_to_id!==null&&row.account_to_id!==row.account_id),'备份历史转账记录无效')
    yen(row.money,{positive:true})
    const action=actionById.get(row.action_id)
    requireValue(action.handle===row.handle&&action.exempt===row.exempt&&action.exempt_mode===row.exempt_mode&&categoryAction(row.type_id)===row.action_id,'备份流水与收支分类配置不一致')
    requireValue(row.request_id&&!requestIds.has(row.request_id),'备份流水请求编号重复');requestIds.add(row.request_id)
  }
  for(const row of result.drafts)if(row.legacy_json!==null){
    try{const outer=JSON.parse(row.legacy_json);requireValue(typeof outer.data==='string','草稿格式无效');const inner=JSON.parse(outer.data);requireValue(inner&&typeof inner==='object'&&!Array.isArray(inner),'草稿格式无效')}catch{throw Object.assign(new Error('备份历史草稿格式无效'),{status:400})}
  }
  for(const table of ['budgets','annual_budgets'])for(const row of result[table]){
    const plan=JSON.parse(row.data),seen=new Set()
    requireValue(plan&&typeof plan==='object'&&!Array.isArray(plan)&&Array.isArray(plan.categories)&&plan.categories.length<=100,'备份预算结构无效')
    const allowed=table==='budgets'?['total','categories','allocations','source_note']:['categories','source_note']
    requireValue(Object.keys(plan).every(key=>allowed.includes(key)),'备份预算包含不支持的字段')
    text(plan.source_note??'',240)
    let configured=0
    for(const item of plan.categories){
      requireValue(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(key=>['category_id','limit','note'].includes(key))&&sets.categories.has(item.category_id)&&!seen.has(item.category_id),'备份项目预算无效')
      const action=actionById.get(categoryAction(item.category_id))
      requireValue(action?.handle===1&&!action.exempt,'备份项目不是普通支出分类')
      const amount=yen(item.limit);requireValue(amount>=0,'备份项目预算无效');configured+=amount;text(item.note??'',240);seen.add(item.category_id)
    }
    if(table==='budgets'){
      requireValue(plan.total===null||yen(plan.total)>=0,'备份月度预算无效')
      requireValue(plan.total===null||configured<=yen(plan.total),'备份分类预算合计超过总预算')
      const allocations=plan.allocations===undefined?[]:plan.allocations,names=new Set()
      requireValue(Array.isArray(allocations)&&allocations.length<=30,'备份资金分配无效')
      for(const item of allocations){
        requireValue(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(key=>['name','kind','amount','note'].includes(key)),'备份资金分配无效')
        const name=text(item.name,80);requireValue(name&&!names.has(name.toLowerCase())&&['investment','savings'].includes(item.kind)&&yen(item.amount)>=0,'备份资金分配无效');names.add(name.toLowerCase());text(item.note??'',240)
      }
    }
  }
  for(const row of result.templates){const value=JSON.parse(row.data);requireValue(value&&typeof value==='object'&&!Array.isArray(value),'备份模板结构无效')}
  for(const row of result.asset_snapshots)requireValue(row.assets>=0&&row.liabilities>=0&&BigInt(row.net_assets)===BigInt(row.assets)-BigInt(row.liabilities)-BigInt(row.exempt_amount),'备份资产快照不一致')

  const familyCategoryIds=new Set()
  for(const row of result.family_categories){
    const action=actionById.get(categoryAction(row.category_id))
    const expectedHandle=row.group_name==='income'?0:1
    requireValue(ref('categories',row.category_id)&&FAMILY_GROUPS[row.key]===row.group_name&&!familyCategoryIds.has(row.category_id)&&action?.handle===expectedHandle&&!action.exempt,'家庭分类映射无效')
    familyCategoryIds.add(row.category_id)
    if(row.group_name!=='income')requireValue(result.category_budget_policies.find(p=>p.category_id===row.category_id)?.period===(row.group_name==='variable'?'year':'month'),'家庭分类预算周期不匹配')
  }
  const aliasSources=new Set(result.family_category_aliases.map(row=>row.source_id))
  for(const row of result.family_category_aliases){
    requireValue(ref('categories',row.source_id)&&ref('categories',row.target_id)&&row.source_id!==row.target_id&&!aliasSources.has(row.target_id),'家庭分类别名必须是平面映射')
    const source=actionById.get(categoryAction(row.source_id)),target=actionById.get(categoryAction(row.target_id))
    requireValue(!familyCategoryIds.has(row.source_id)&&familyCategoryIds.has(row.target_id)&&source?.handle===target?.handle&&!source?.exempt&&!target?.exempt,'家庭分类别名方向或目标无效')
  }
  const planRows=result.family_plan_state
  if(planRows.length){
    requireValue(planRows.length===1&&planRows[0].id===1,'家庭方案状态必须为单例')
    const plan=planRows[0]
    requireValue(memberKey!==null&&plan.member_key===memberKey,'家庭方案成员与账本身份不一致')
    requireValue(plan.start_month.slice(0,4)===String(plan.year),'家庭方案开始月份年份不一致')
    for(const row of result.family_funding)requireValue(row.month.slice(0,4)===String(plan.year),'家庭资金月份年份不一致')
  }
  if(familyTables.some(table=>result[table].length))requireValue(memberKey!==null,'家庭元数据缺少账本身份')
  for(const row of result.invest_settings){
    try{normaliseSettings(JSON.parse(row.data))}catch{throw Object.assign(new Error('备份投资规则无效'),{status:400})}
  }
  for(const row of result.holdings)requireValue(row.name.length>0&&row.name.length<=50&&row.code.length<=30&&(row.units===''||/^\d{1,12}(\.\d{1,6})?$/.test(row.units)),'备份持仓无效')
  const valuationDays=new Set(),tokyoToday=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'})
  for(const row of result.holding_valuations){
    const slot=row.holding_id+'|'+row.day
    requireValue(ref('holdings',row.holding_id)&&!valuationDays.has(slot)&&row.day<=tokyoToday,'备份市值记录无效');valuationDays.add(slot)
  }
  return result
}

function parseExportedAt(value){
  requireValue(typeof value==='string'&&value.length<=40&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,'备份时间无效')
}
function emptyFamilyData(data){return {...data,...Object.fromEntries(familyTables.map(table=>[table,[]]))}}
function checkEnvelopeSize(backup,pretty=false){
  requireValue(encoder.encode(JSON.stringify(backup,null,pretty?2:undefined)).length<=MAX_BACKUP_BYTES,'备份文件超过 10 MiB，未执行恢复',413)
}

export function validateBackup(backup){
  requireValue(backup&&typeof backup==='object'&&!Array.isArray(backup),'备份格式无效')
  requireValue(backup.format==='easyaccounts-personal'&&[1,2,3,4].includes(backup.version),'不支持的备份格式或版本')
  if(backup.version===1)exactKeys(backup,['format','version','currency','exportedAt','data'])
  else exactKeys(backup,['format','version','memberKey','currency','exportedAt','data'])
  requireValue(backup.currency==='JPY','只支持日元账本备份')
  parseExportedAt(backup.exportedAt)
  const memberKey=backup.version===1?null:backup.memberKey
  requireValue(validMemberKey(memberKey),'备份家庭成员身份无效')
  let data
  if(backup.version<3){
    const policies=backup.data?.category_budget_policies
    if(Array.isArray(policies))backup={...backup,data:{...backup.data,category_budget_policies:policies.map(row=>row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length===2&&Object.hasOwn(row,'category_id')&&Object.hasOwn(row,'period')?{...row,enabled:1,revision:0}:row)}}
  }
  // Backups made before investments existed carry no investment tables; they restore as "no investments".
  const emptyInvest=Object.fromEntries(investTables.map(table=>[table,[]]))
  if(backup.version===1){
    exactKeys(backup.data,legacyTables)
    data=normaliseData({...emptyFamilyData(backup.data),...emptyInvest},null)
  }else if(backup.version<4){
    exactKeys(backup.data,[...legacyTables,...familyTables])
    data=normaliseData({...backup.data,...emptyInvest},memberKey)
  }else data=normaliseData(backup.data,memberKey)
  const normalised={format:'easyaccounts-personal',version:4,memberKey,currency:'JPY',exportedAt:backup.exportedAt,data}
  checkEnvelopeSize(normalised)
  return normalised
}

const objectSql=table=>Object.keys(schema[table].fields).flatMap(column=>[`'${column}'`,column]).join(',')
// Keep one row per result value. D1 per-value limits are then isolated to the
// offending row and can be translated to a clear 413 without a partial write.
const snapshotQueries=tables.map(table=>`SELECT '${table}' AS backup_table,json_object(${objectSql(table)}) AS backup_row FROM ${table}`)
const ownerCaptureQuery='SELECT member_key FROM household_ledger WHERE id=1'
const capacityError=error=>{
  const message=String(error?.message??error).toLowerCase()
  if(/too large|too big|toobig|too_big|size limit|value.*limit|result.*limit|exceed.*(size|limit)|maximum.*(size|length)|payload|2\s*(?:mib|mb)/.test(message))return Object.assign(new Error('备份单项超过 D1 返回容量，未执行恢复'),{status:413})
  return error
}
function checkCaptureRowSize(data){
  for(const table of tables)for(const row of data[table])requireValue(encoder.encode(JSON.stringify(row)).length<MAX_BIND_BYTES,'备份单项超过 D1 返回容量，未执行恢复',413)
}
async function capture(db){
  let batches
  try{batches=await db.batch([...snapshotQueries,ownerCaptureQuery].map(sql=>db.prepare(sql)))}catch(error){throw capacityError(error)}
  try{
    requireValue(batches.length===tables.length+1,'备份读取结果无效',503)
    const data=Object.fromEntries(tables.map(table=>[table,[]]))
    for(const {results} of batches.slice(0,-1))for(const row of results){
      try{data[row.backup_table].push(JSON.parse(row.backup_row))}catch{throw Object.assign(new Error('备份单项超过 D1 返回容量，未执行恢复'),{status:413})}
    }
    const ownerRow=batches.at(-1)?.results?.[0]
    const memberKey=ownerRow?.member_key??null
    requireValue(validMemberKey(memberKey),'当前账本家庭成员身份无效',503)
    checkCaptureRowSize(data)
    const normalised=normaliseData(data,memberKey)
    return {data:normalised,memberKey,snapshot:await hash(JSON.stringify({memberKey,data:normalised}))}
  }catch(error){throw capacityError(error)}
}

const summary=data=>({counts:Object.fromEntries(tables.map(table=>[table,data[table].length])),netAssets:String(data.accounts.filter(row=>!row.disabled).reduce((sum,row)=>sum+BigInt(row.money)-BigInt(row.exempt_money),0n))+'.00'})
function envelopeFor(current){return {format:'easyaccounts-personal',version:4,memberKey:current.memberKey,currency:'JPY',exportedAt:new Date().toISOString(),data:current.data}}
function checkCaptureCapacity(current){checkEnvelopeSize(envelopeFor(current))}

export async function exportBackup(db){
  const current=await capture(db),backup=envelopeFor(current)
  validateBackup(backup)
  checkRestoreCapacity(backup.data)
  checkEnvelopeSize(backup,true)
  return {ok:true,backup,snapshot:current.snapshot}
}

async function immutableOwner(db){
  try{
    const row=await db.prepare('SELECT member_key FROM household_ledger WHERE id=1').first()
    const memberKey=row?.member_key??null
    requireValue(validMemberKey(memberKey),'当前账本家庭成员身份无效',503)
    return memberKey
  }catch(error){if(error?.status===503)throw error;throw Object.assign(new Error('当前账本结构不支持家庭身份校验'),{status:503})}
}
function requireOwnerMatch(current,incoming){requireValue(current===incoming,'备份所属家庭成员与当前账本不一致',409)}
function ownerAssertion(memberKey){return memberKey===null?{sql:'NOT EXISTS(SELECT 1 FROM household_ledger WHERE id=1)',bindings:[]}:{sql:'(SELECT member_key FROM household_ledger WHERE id=1)=?',bindings:[memberKey]}}

export async function previewBackup(db,input){
  const backup=validateBackup(input),current=await capture(db),warnings=[]
  requireOwnerMatch(current.memberKey,backup.memberKey)
  checkCaptureCapacity(current);checkRestoreCapacity(backup.data)
  checkAssertionCapacity(current.data,backup.data)
  if(backup.data.flows.some(row=>row.disabled))warnings.push('历史已删除流水会保留删除状态')
  if(backup.data.categories.some(row=>row.archived||row.disabled))warnings.push('历史归档分类会保留归档状态')
  if(!backup.data.accounts.some(row=>!row.disabled&&row.account_type===0))warnings.push('备份中没有可用的记账账户')
  if(investTables.some(table=>current.data[table].length)&&!investTables.some(table=>backup.data[table].length))warnings.push('备份不含投资数据，恢复后现有投资记录会清空')
  return {ok:true,preview:{file:{exportedAt:backup.exportedAt,currency:'JPY'},current:summary(current.data),incoming:summary(backup.data),warnings},snapshot:current.snapshot,backupHash:await hash(JSON.stringify(backup))}
}

function chunks(rows){
  const output=[];let batch=[],bytes=2
  for(const row of rows){const length=encoder.encode(JSON.stringify(row)).length+1;requireValue(length<MAX_BIND_BYTES,'单条备份记录过大',413);if(bytes+length>=MAX_BIND_BYTES){output.push(batch);batch=[];bytes=2}batch.push(row);bytes+=length}
  if(batch.length)output.push(batch)
  return output
}
function checkRestoreCapacity(data){
  const count=RESTORE_FIXED_STATEMENTS+tables.reduce((sum,table)=>sum+chunks(data[table]).length,0)+chunks(data.accounts).length
  requireValue(count<=MAX_MUTATION_STATEMENTS,'备份过大，请使用完整数据库备份恢复',413)
}
// Counts plus exact per-row comparisons assert *all* captured business data,
// including family metadata, notes and flags. The CHECK is evaluated inside
// the restore transaction so concurrent edits cannot be partially restored.
function snapshotAssertion(data){
  const conditions=[],bindings=[]
  for(const table of tables){
    const {key,fields}=schema[table]
    conditions.push(`(SELECT COUNT(*) FROM ${table})=${data[table].length}`)
    for(const chunk of chunks(data[table])){
      const comparison=Object.keys(fields).map(column=>`t.${column} IS json_extract(e.value,'$.${column}')`).join(' AND ')
      conditions.push(`NOT EXISTS(SELECT 1 FROM json_each(?) e LEFT JOIN ${table} t ON t.${key}=json_extract(e.value,'$.${key}') WHERE t.${key} IS NULL OR NOT(${comparison}))`)
      bindings.push(JSON.stringify(chunk))
    }
  }
  return {sql:conditions.join(' AND '),bindings}
}
function checkAssertionCapacity(current,incoming){
  const before=snapshotAssertion(current),after=snapshotAssertion(incoming)
  // +4 accounts for receipt id/hash/date and the immutable owner binding;
  // +2 accounts for the final receipt update id and owner binding.
  requireValue(before.bindings.length+4<=100&&after.bindings.length+2<=100&&encoder.encode(before.sql).length<90000&&encoder.encode(after.sql).length<90000,'备份过大，请使用完整数据库备份恢复',413)
  return {before,after}
}
function inserts(db,table,rows){
  const columns=Object.keys(schema[table].fields)
  return chunks(rows).map(chunk=>db.prepare(`INSERT INTO ${table}(${columns.join(',')}) SELECT ${columns.map(column=>`json_extract(value,'$.${column}')`).join(',')} FROM json_each(?)`).bind(JSON.stringify(chunk)))
}

export async function restoreBackup(db,body){
  requireValue(body?.confirmed===true,'请预览并确认后再恢复')
  requireValue(typeof body.requestId==='string'&&/^[A-Za-z0-9_-]{12,100}$/.test(body.requestId),'缺少稳定的恢复请求编号')
  const backup=validateBackup(body.backup),backupHash=await hash(JSON.stringify(backup))
  checkRestoreCapacity(backup.data)
  requireValue(body.backupHash===backupHash,'文件已改变，请重新预览',409)
  const owner=await immutableOwner(db)
  requireOwnerMatch(owner,backup.memberKey)
  const old=await db.prepare('SELECT backup_hash FROM backup_restore_requests WHERE request_id=?').bind(body.requestId).first()
  if(old){requireValue(old.backup_hash===backupHash,'恢复请求编号已用于另一份备份',409);return {ok:true,restored:true,duplicate:true}}
  const current=await capture(db)
  requireOwnerMatch(owner,current.memberKey)
  checkCaptureCapacity(current)
  requireValue(body.expectedSnapshot===current.snapshot,'账本在预览后已变化，请重新预览并下载当前备份',409)
  const trigger=await db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='flow_validate'").first()
  requireValue(trigger?.sql,'当前账本结构不支持手机恢复',503)
  const {before,after}=checkAssertionCapacity(current.data,backup.data),ownerGuard=ownerAssertion(owner)
  const beforeSql=`${ownerGuard.sql} AND ${before.sql}`
  const afterSql=`${ownerGuard.sql} AND ${after.sql}`
  const statements=[db.prepare(`INSERT INTO backup_restore_requests(request_id,backup_hash,guard,created_at) VALUES(?,?,CASE WHEN ${beforeSql} THEN 1 ELSE 0 END,?)`).bind(body.requestId,backupHash,...ownerGuard.bindings,...before.bindings,Date.now()),db.prepare('DROP TRIGGER flow_validate')]
  // Family references are deleted before categories; auth tables and the
  // immutable household_ledger are intentionally absent from this list.
  for(const table of familyDeleteOrder)statements.push(db.prepare(`DELETE FROM ${table}`))
  for(const table of tables.filter(table=>table!=='asset_snapshots'))statements.push(...inserts(db,table,backup.data[table]))
  // INSERT triggers account for flows, so reapply the backed-up balances once.
  // Restore snapshots last to remove any intermediate trigger-created history.
  for(const chunk of chunks(backup.data.accounts))statements.push(db.prepare("UPDATE accounts SET money=json_extract(e.value,'$.money'),exempt_money=json_extract(e.value,'$.exempt_money') FROM json_each(?) e WHERE accounts.id=json_extract(e.value,'$.id')").bind(JSON.stringify(chunk)))
  statements.push(db.prepare('DELETE FROM asset_snapshots'),...inserts(db,'asset_snapshots',backup.data.asset_snapshots),db.prepare(trigger.sql))
  statements.push(db.prepare(`UPDATE backup_restore_requests SET guard=CASE WHEN ${afterSql} THEN 1 ELSE 0 END WHERE request_id=?`).bind(...ownerGuard.bindings,...after.bindings,body.requestId))
  requireValue(statements.length<=MAX_MUTATION_STATEMENTS,'备份过大，请使用完整数据库备份恢复',413)
  try{await db.batch(statements)}catch(error){
    const committed=await db.prepare('SELECT backup_hash FROM backup_restore_requests WHERE request_id=?').bind(body.requestId).first()
    if(committed){requireValue(committed.backup_hash===backupHash,'恢复请求编号已用于另一份备份',409);return {ok:true,restored:true,duplicate:true}}
    if(/CHECK constraint|backup_restore_requests/.test(String(error)))throw Object.assign(new Error('账本在预览后已变化，未执行恢复，请重新预览'),{status:409})
    throw error
  }
  return {ok:true,restored:true,duplicate:false}
}
