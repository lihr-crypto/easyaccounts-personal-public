import {requireValue,decimal,dateValid,monthValid} from './money.mjs'
import {getProjectChoices} from './projects.mjs'
import {saveFlow,updateFlow,flowRows,stats} from './ledger.mjs'
const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'})
const dateRange=month=>({start:month+'-01',end:new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10)})
export async function quickOptions(db,month=today().slice(0,7),{includeArchived=false}={}){
  requireValue(monthValid(month),'月份无效')
  const [expense_categories,income_categories,rows,dayRows,account]=await Promise.all([
    getProjectChoices(db,1,{includeArchived}),getProjectChoices(db,0,{includeArchived}),flowRows(db,dateRange(month)),flowRows(db,{start:today(),end:today()}),
    db.prepare('SELECT id FROM accounts WHERE disabled=0 AND account_type=0 ORDER BY id LIMIT 1').first(),
  ])
  return {ok:true,currency:'JPY',month,expense_categories,income_categories,can_write:!!account,summary:{month_spent:decimal(stats(rows).spent),today_spent:decimal(stats(dayRows).spent)}}
}
async function canonical(db,body,record){
  requireValue(['expense','income'].includes(body.direction),'请选择收入或支出')
  requireValue(Number.isSafeInteger(body.typeId),'请选择分类')
  requireValue(body.accountId===undefined&&body.accountToId===undefined,'此入口不需要选择账户')
  const actionId=record?.request_id?record.action_id:(await db.prepare('SELECT COALESCE(c.action_id,p.action_id) AS action_id FROM categories c LEFT JOIN categories p ON p.id=c.parent WHERE c.id=?').bind(body.typeId).first())?.action_id
  const action=actionId&&await db.prepare('SELECT * FROM actions WHERE id=?').bind(actionId).first()
  requireValue(action&&[0,1].includes(action.handle)&&!action.exempt&&action.handle===(body.direction==='income'?0:1),'请选择普通收入或支出分类')
  const accountId=record?.account_id??(await db.prepare('SELECT id FROM accounts WHERE disabled=0 AND account_type=0 ORDER BY id LIMIT 1').first())?.id
  requireValue(accountId,'账本尚无可用的普通账户，请先完成账本配置',409)
  return {money:body.money,fDate:body.fDate,accountId,actionId,typeId:body.typeId,note:body.note||'',collect:!!record?.collect}
}
export async function createQuickFlow(db,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'记账内容无效')
  requireValue(typeof body.requestId==='string'&&/^[A-Za-z0-9_-]{12,100}$/.test(body.requestId),'缺少稳定的记账请求编号')
  const old=await db.prepare('SELECT * FROM flows WHERE request_id=?').bind(body.requestId).first()
  const result=await saveFlow(db,{...await canonical(db,body,old),collect:false},body.requestId)
  const saved=await db.prepare('SELECT revision FROM flows WHERE id=?').bind(result.flowId).first()
  return {id:result.flowId,revision:saved.revision,duplicate:result.duplicate,deleted:!!result.deleted}
}
export async function quickFlowDetail(db,id){
  const row=await db.prepare('SELECT f.*,c.name AS category_name,a.disabled AS account_disabled FROM flows f JOIN categories c ON c.id=f.type_id JOIN accounts a ON a.id=f.account_id WHERE f.id=? AND f.disabled=0').bind(id).first()
  requireValue(row,'流水不存在或已删除',404)
  const alias=await db.prepare('SELECT a.target_id,c.name FROM family_category_aliases a JOIN categories c ON c.id=a.target_id WHERE a.source_id=?').bind(row.type_id).first()
  if(alias){row.type_id=alias.target_id;row.category_name=alias.name}
  const normal=[0,1].includes(row.handle)&&!row.exempt
  const eligible=normal&&(await getProjectChoices(db,row.handle)).some(project=>project.id===row.type_id)
  return {id,revision:row.revision,money:decimal(row.money),fDate:row.fdate,typeId:row.type_id,note:row.note,direction:normal?(row.handle===0?'income':'expense'):null,can_edit:!!eligible&&!row.account_disabled,category_name:row.category_name}
}
export async function updateQuickFlow(db,id,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'记账内容无效')
  const record=await db.prepare('SELECT * FROM flows WHERE id=? AND disabled=0').bind(id).first()
  requireValue(record,'流水不存在或已删除',409)
  requireValue([0,1].includes(record.handle)&&!record.exempt,'历史转账或豁免流水仅保留查看，未改写原记录',409)
  // An edit keeps its original source account but may choose another normal category/action.
  const data=await canonical(db,body,{account_id:record.account_id,collect:record.collect})
  const result=await updateFlow(db,id,{...data,revision:body.revision})
  return {id:result.flowId,revision:result.revision,duplicate:result.duplicate}
}
export async function assetOverview(db,year){
  requireValue(Number.isInteger(year)&&year>=1900&&year<=2099,'年份无效')
  const totals=await db.prepare('SELECT COALESCE(SUM(MAX(money,0)),0) AS assets,-COALESCE(SUM(MIN(money,0)),0) AS liabilities,COALESCE(SUM(exempt_money),0) AS exempt_amount,COALESCE(SUM(money-exempt_money),0) AS net_assets FROM accounts WHERE disabled=0').first()
  const snapshots=(await db.prepare('SELECT * FROM asset_snapshots WHERE day>=? AND day<=? ORDER BY day').bind(year+'-01-01',year+'-12-31').all()).results
  const monthly=new Map();for(const row of snapshots)monthly.set(row.day.slice(0,7),row)
  const month=today().slice(0,7),monthStats=stats(await flowRows(db,dateRange(month)))
  const convert=row=>({...row,assets:decimal(row.assets),liabilities:decimal(row.liabilities),exempt_amount:decimal(row.exempt_amount),net_assets:decimal(row.net_assets)})
  return {ok:true,currency:'JPY',year,as_of:today(),...convert(totals),month,month_balance:decimal(monthStats.income-monthStats.spent),snapshots:snapshots.map(convert),monthly_snapshots:[...monthly.values()].reverse().map(convert)}
}
