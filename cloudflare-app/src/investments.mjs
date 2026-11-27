import {requireValue,yen,decimal,dateValid,text} from './money.mjs'

export const HOLDING_CATEGORIES=Object.freeze(['nisa_tsumitate','nisa_growth','employee_stock','point_invest','other'])
export const HOLDING_REGIONS=Object.freeze(['us','japan','global','other'])
// Every threshold is the user's own rule. Nothing is assumed when a value is missing.
const YEN_SETTINGS=['monthly_fixed_expense','annual_expense']
const INTEGER_SETTINGS={target_multiple:[1,100],cash_floor_months:[1,120],cash_goal_months:[1,120],country_limit_pct:[1,100],employer_limit_pct:[1,100],leverage_limit_pct:[1,100]}
const SETTING_KEYS=[...YEN_SETTINGS,...Object.keys(INTEGER_SETTINGS)]
const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'})
const isObject=value=>value&&typeof value==='object'&&!Array.isArray(value)
const sum=(rows,pick)=>rows.reduce((total,row)=>total+pick(row),0)
const percent=(part,whole)=>whole>0?Math.round(part/whole*1000)/10:null
const money=value=>value===null?null:decimal(value)

export const emptySettings=()=>Object.fromEntries(SETTING_KEYS.map(key=>[key,null]))

export function normaliseSettings(input){
  requireValue(isObject(input),'投资规则格式无效')
  requireValue(Object.keys(input).every(key=>SETTING_KEYS.includes(key)),'投资规则包含不支持的字段')
  const settings=emptySettings()
  for(const key of YEN_SETTINGS){
    const value=input[key]
    if(value===null||value===undefined||value==='')continue
    settings[key]=yen(value)
    requireValue(settings[key]>=0,'金额不能为负数')
  }
  for(const [key,[min,max]] of Object.entries(INTEGER_SETTINGS)){
    const value=input[key]
    if(value===null||value===undefined||value==='')continue
    const number=typeof value==='string'&&/^\d{1,3}$/.test(value.trim())?Number(value):value
    requireValue(Number.isSafeInteger(number)&&number>=min&&number<=max,`规则数值必须是 ${min} 到 ${max} 的整数`)
    settings[key]=number
  }
  if(settings.cash_floor_months!==null&&settings.cash_goal_months!==null)requireValue(settings.cash_goal_months>=settings.cash_floor_months,'现金防线的理想月数不能小于底线月数')
  return settings
}

function rule(value,limit,measurable){
  if(!measurable)return {value_pct:null,limit_pct:limit,status:'empty'}
  if(limit===null)return {value_pct:value,limit_pct:null,status:'unset'}
  return {value_pct:value,limit_pct:limit,status:value>limit?'breach':'ok'}
}

/**
 * Pure calculation shared by the API and its tests.
 * `accounts` are enabled ledger accounts; `holdings` carry `market_value`
 * (the latest valuation, or the cost when none has been recorded yet).
 */
export function summariseInvestments(accounts,holdings,settings){
  const active=holdings.filter(row=>!row.archived)
  const market=sum(active,row=>row.market_value),cost=sum(active,row=>row.cost)
  // Principal still sitting inside ledger balances must not be counted a second time.
  const counted=sum(active.filter(row=>row.principal_in_ledger),row=>row.cost)
  const ledgerNet=sum(accounts,row=>row.money-row.exempt_money)
  const totalNet=ledgerNet-counted+market
  // One basis for both sides: an account's countable balance is money minus its exempt part.
  // Positive balances are cash, negative ones are debt, so cash - debt + counted = ledger net assets.
  const net=row=>row.money-row.exempt_money
  const cash=sum(accounts.filter(row=>net(row)>0),net)-counted
  const liabilities=-sum(accounts.filter(row=>net(row)<0),net)
  const monthly=settings.monthly_fixed_expense
  const months=monthly>0?Math.floor(Math.max(cash,0)/monthly*10)/10:null
  const regionValue=region=>sum(active.filter(row=>row.region===region),row=>row.market_value)
  // "global" and "other" are not a single country, so only named countries can be the largest one.
  const country=['us','japan'].map(region=>({region,value:regionValue(region)})).sort((a,b)=>b.value-a.value)[0]
  const employer=sum(active.filter(row=>row.category==='employee_stock'),row=>row.market_value)
  const leveraged=sum(active.filter(row=>row.leveraged),row=>row.market_value)
  const rules={
    country:{...rule(percent(country.value,market),settings.country_limit_pct,market>0),region:market>0&&country.value>0?country.region:null},
    employer:rule(percent(employer,market),settings.employer_limit_pct,market>0),
    leverage:rule(percent(leveraged,totalNet),settings.leverage_limit_pct,totalNet>0),
  }
  const target=settings.annual_expense!==null&&settings.target_multiple!==null?settings.annual_expense*settings.target_multiple:null
  return {
    totals:{market_value:decimal(market),cost:decimal(cost),gain:decimal(market-cost),gain_pct:percent(market-cost,cost),ledger_net_assets:decimal(ledgerNet),counted_principal:decimal(counted),total_net_assets:decimal(totalNet),count:active.length},
    cash:{
      amount:decimal(cash),liabilities:decimal(liabilities),monthly_fixed_expense:money(monthly),months,
      floor_months:settings.cash_floor_months,goal_months:settings.cash_goal_months,
      shortfall_to_goal:monthly>0&&settings.cash_goal_months!==null?decimal(Math.max(settings.cash_goal_months*monthly-cash,0)):null,
      status:!(monthly>0)?'unset':cash<0?'negative':settings.cash_floor_months!==null&&months<settings.cash_floor_months?'below_floor':'ok',
    },
    rules,
    breaches:Object.values(rules).filter(item=>item.status==='breach').length,
    goal:{target:money(target),progress_pct:target>0?percent(market,target):null,status:target>0?'ok':'unset'},
  }
}

const holdingDTO=row=>({
  id:row.id,revision:row.revision,name:row.name,code:row.code,category:row.category,region:row.region,leveraged:!!row.leveraged,units:row.units,
  cost:decimal(row.cost),market_value:decimal(row.market_value),gain:decimal(row.market_value-row.cost),valued:row.valued_on!==null,valued_on:row.valued_on,
  principal_in_ledger:!!row.principal_in_ledger,archived:!!row.archived,
})

const HOLDING_SQL=`SELECT h.*,
 (SELECT v.market_value FROM holding_valuations v WHERE v.holding_id=h.id ORDER BY v.day DESC LIMIT 1) AS latest_value,
 (SELECT v.day FROM holding_valuations v WHERE v.holding_id=h.id ORDER BY v.day DESC LIMIT 1) AS valued_on
 FROM holdings h`
const withMarket=row=>({...row,market_value:row.latest_value??row.cost})

export async function investmentOverview(db){
  const [accountResult,holdingResult,settingResult]=await db.batch([
    db.prepare('SELECT money,exempt_money FROM accounts WHERE disabled=0'),
    db.prepare(HOLDING_SQL+' ORDER BY h.archived,h.id'),
    db.prepare('SELECT revision,data FROM invest_settings WHERE id=1'),
  ])
  const stored=settingResult.results[0],settings=stored?normaliseSettings(JSON.parse(stored.data)):emptySettings()
  const rows=holdingResult.results.map(withMarket),summary=summariseInvestments(accountResult.results,rows,settings)
  const market=Number(summary.totals.market_value)
  return {
    ok:true,currency:'JPY',as_of:today(),settings:{revision:stored?.revision??0,...settings},...summary,
    holdings:rows.filter(row=>!row.archived).map(row=>({...holdingDTO(row),share_pct:percent(row.market_value,market)})),
    archived_holdings:rows.filter(row=>row.archived).map(holdingDTO),
  }
}

export async function saveInvestSettings(db,body){
  requireValue(isObject(body),'投资规则格式无效')
  const {revision,...input}=body
  const settings=normaliseSettings(input)
  requireValue(Number.isSafeInteger(revision)&&revision>=0,'投资规则版本无效')
  // Check and write in one statement so two pages saving at once cannot overwrite each other.
  const data=JSON.stringify(settings),now=Date.now()
  const result=revision===0
    ?await db.prepare('INSERT OR IGNORE INTO invest_settings(id,revision,data,updated) VALUES(1,1,?,?)').bind(data,now).run()
    :await db.prepare('UPDATE invest_settings SET revision=revision+1,data=?,updated=? WHERE id=1 AND revision=?').bind(data,now,revision).run()
  requireValue(result.meta.changes===1,'投资规则已在别处修改，请刷新后再保存',409)
  return investmentOverview(db)
}

function holdingInput(body){
  requireValue(isObject(body),'持仓内容无效')
  const name=text(body.name,50);requireValue(name,'请填写持仓名称')
  requireValue(HOLDING_CATEGORIES.includes(body.category),'请选择持仓类别')
  requireValue(HOLDING_REGIONS.includes(body.region),'请选择投资地区')
  const units=text(body.units??'',20);requireValue(units===''||/^\d{1,12}(\.\d{1,6})?$/.test(units),'份额必须是数字，最多 6 位小数')
  const cost=yen(body.cost);requireValue(cost>=0,'成本不能为负数')
  for(const key of ['leveraged','archived'])requireValue(body[key]===undefined||typeof body[key]==='boolean',`${key} 必须是布尔值`)
  // The form suggests a value per category; the API never guesses whether principal is inside ledger balances.
  requireValue(typeof body.principal_in_ledger==='boolean','请确认这笔本金是否还算在账户余额里')
  return {name,code:text(body.code??'',30),category:body.category,region:body.region,leveraged:Number(!!body.leveraged),units,cost,principal_in_ledger:Number(body.principal_in_ledger),archived:Number(!!body.archived)}
}

function valuationInput(body){
  requireValue(isObject(body),'市值内容无效')
  const value=yen(body.market_value);requireValue(value>=0,'市值不能为负数')
  const day=body.day??today()
  requireValue(dateValid(day)&&day<=today(),'市值日期无效或晚于今天')
  return {value,day}
}

const upsertValuation=(db,holdingId,{value,day})=>db.prepare('INSERT INTO holding_valuations(holding_id,day,market_value,updated) VALUES(?,?,?,?) ON CONFLICT(holding_id,day) DO UPDATE SET market_value=excluded.market_value,updated=excluded.updated').bind(holdingId,day,value,Date.now())

export async function createHolding(db,body){
  const input=holdingInput(body)
  requireValue(!input.archived,'新持仓不能直接归档')
  const first=body.market_value===undefined||body.market_value===null||body.market_value===''?null:valuationInput({market_value:body.market_value})
  const result=await db.prepare('INSERT INTO holdings(name,code,category,region,leveraged,units,cost,principal_in_ledger,archived,updated) VALUES(?,?,?,?,?,?,?,?,0,?)').bind(input.name,input.code,input.category,input.region,input.leveraged,input.units,input.cost,input.principal_in_ledger,Date.now()).run()
  if(first)await upsertValuation(db,result.meta.last_row_id,first).run()
  return {...await investmentOverview(db),holding_id:result.meta.last_row_id}
}

export async function updateHolding(db,id,body){
  const input=holdingInput(body)
  const result=await db.prepare('UPDATE holdings SET name=?,code=?,category=?,region=?,leveraged=?,units=?,cost=?,principal_in_ledger=?,archived=?,revision=revision+1,updated=? WHERE id=? AND revision=?').bind(input.name,input.code,input.category,input.region,input.leveraged,input.units,input.cost,input.principal_in_ledger,input.archived,Date.now(),id,body.revision??-1).run()
  if(!result.meta.changes){
    requireValue(await db.prepare('SELECT 1 FROM holdings WHERE id=?').bind(id).first(),'持仓不存在',404)
    requireValue(false,'持仓已在别处修改，请刷新后再保存',409)
  }
  return investmentOverview(db)
}

export async function saveValuation(db,id,body){
  const input=valuationInput(body)
  requireValue(await db.prepare('SELECT 1 FROM holdings WHERE id=? AND archived=0').bind(id).first(),'持仓不存在或已归档',404)
  await upsertValuation(db,id,input).run()
  return investmentOverview(db)
}
