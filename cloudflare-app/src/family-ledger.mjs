import {familyPlan,EXPENSE_PLAN,FAMILY_MEMBERS,calculateSavings} from './family-plan.mjs'
import {includedInBudget,hiddenRental} from './budget-policy.mjs'
import {requireValue,monthValid,yen} from './money.mjs'

const legacyPatterns={travel:/旅行|回国/,furniture:/家具|家电|收纳|装饰/,discretionary:/自由|服装|音乐|演唱|电影|社交|桌游|爱好|礼物/,medical:/医疗/,groceries:/买菜|外食|日用品/,utilities:/水电|燃气/,rent:/租房|房租/,subscriptions:/订阅|健身/,phone:/通信/,transit:/交通/}
const keyFor=name=>Object.entries(legacyPatterns).find(([,pattern])=>pattern.test(name))?.[0]
const stableRows=rows=>JSON.stringify(rows)
const nonnegative=value=>{const result=yen(value);requireValue(result>=0,'金额必须为非负整日元');return result}

export async function canonicalizeFamilyRows(db,rows){
  const aliases=(await db.prepare('SELECT a.source_id,a.target_id,c.name FROM family_category_aliases a JOIN categories c ON c.id=a.target_id').all()).results
  const map=new Map(aliases.map(a=>[a.source_id,a]))
  return rows.map(row=>{const alias=map.get(row.type_id);return alias?{...row,type_id:alias.target_id,tname:alias.name}:row})
}

/** One explicit, atomic setup. Not exposed as a public HTTP endpoint. */
export async function initializeFamilyLedger(db,memberKey,{year=2026,startMonth='2026-11'}={}){
  const plan=familyPlan(memberKey,year)
  requireValue(monthValid(startMonth)&&Number(startMonth.slice(0,4))===plan.year,'预算开始月份无效')
  const previous=await db.prepare('SELECT * FROM family_plan_state WHERE id=1').first()
  if(previous){requireValue(previous.member_key===memberKey&&previous.year===year&&previous.start_month===startMonth,'此账本已配置其他方案',409);return {duplicate:true}}
  const owner=await db.prepare('SELECT member_key FROM household_ledger WHERE id=1').first()
  requireValue(!owner||owner.member_key===memberKey,'账本归属不匹配',409)
  const snapshot=(await db.batch(['categories','actions','budgets','annual_budgets'].map(table=>db.prepare(`SELECT * FROM ${table} ORDER BY ${table==='budgets'?'month':table==='annual_budgets'?'year':'id'}`)))).map(r=>r.results)
  const [categories,actions,budgets,annual]=snapshot
  const effective=c=>actions.find(a=>a.id===(c.action_id??categories.find(p=>p.id===c.parent)?.action_id))
  const parent=c=>categories.find(p=>p.id===c.parent)
  const ordinary=categories.filter(c=>!c.disabled&&!c.analysis_disabled&&!parent(c)?.disabled&&!parent(c)?.analysis_disabled&&effective(c)&&!effective(c).disabled&&!effective(c).exempt&&!categories.some(child=>child.parent===c.id&&!child.disabled))
  for(const c of ordinary.filter(c=>effective(c).handle===1&&!c.archived&&!parent(c)?.archived))requireValue(keyFor(c.name),'存在未确认的支出分类，请先核对映射：'+c.name,409)
  const newActions=[];let actionId=Math.max(0,...actions.map(a=>a.id))
  const actionFor=handle=>actions.find(a=>a.handle===handle&&!a.exempt&&!a.disabled)?.id??(()=>{const id=++actionId;newActions.push({id,name:handle===0?'收入':'支出',handle});return id})()
  const incomeAction=actionFor(0),expenseAction=actionFor(1)
  let categoryId=Math.max(0,...categories.map(c=>c.id))
  const mapped=[],aliases=[],archive=[]
  for(const [index,item] of [...EXPENSE_PLAN,{key:'salary',name:'工资',icon:'income',group:'income',budgetPeriod:'month'}].entries()){
    const handle=item.key==='salary'?0:1
    const matches=ordinary.filter(c=>effective(c).handle===handle&&(handle===0?/工资|薪资/.test(c.name):keyFor(c.name)===item.key))
    const existing=matches.find(c=>c.name===item.name&&!c.archived)||matches.find(c=>!c.archived)||matches[0]
    const row={...item,id:existing?.id??++categoryId,action_id:handle===0?incomeAction:expenseAction,position:index}
    mapped.push(row)
    for(const c of matches.filter(c=>c.id!==row.id)){aliases.push({source_id:c.id,target_id:row.id});archive.push(c.id)}
  }
  // Archive newly empty group headers, but retain groups that still contain
  // unmoved categories such as other income and bonuses.
  const detached=new Set(mapped.map(c=>c.id)),merged=new Set(archive)
  for(const group of categories){
    const children=categories.filter(c=>c.parent===group.id&&!c.disabled)
    if(children.length&&children.every(c=>c.archived||detached.has(c.id)||merged.has(c.id)))archive.push(group.id)
  }
  const snapshotCondition=['categories','actions','budgets','annual_budgets'].map((table,index)=>{
    const key=table==='budgets'?'month':table==='annual_budgets'?'year':'id'
    const columns=snapshot[index].length?Object.keys(snapshot[index][0]):[key]
    return `(SELECT COUNT(*) FROM ${table})=${snapshot[index].length} AND NOT EXISTS(SELECT 1 FROM json_each(?) e LEFT JOIN ${table} t ON t.${key}=json_extract(e.value,'$.${key}') WHERE t.${key} IS NULL OR NOT(${columns.map(c=>`t.${c} IS json_extract(e.value,'$.${c}')`).join(' AND ')}))`
  }).join(' AND ')
  const categoryRows=mapped.map(c=>({id:c.id,name:c.name,action_id:c.action_id}))
  const preferences=mapped.map(c=>({id:c.id,name:c.name,icon:c.icon,position:c.position}))
  const policies=mapped.filter(c=>c.group!=='income').map(c=>({id:c.id,period:c.budgetPeriod}))
  const months=Array.from({length:13-Number(startMonth.slice(5))},(_,i)=>`${year}-${String(Number(startMonth.slice(5))+i).padStart(2,'0')}`)
  const monthlyRows=months.map(month=>({month,revision:(budgets.find(b=>b.month===month)?.revision??0)+1,data:JSON.stringify({total:String(plan.categories.filter(c=>c.group==='fixed').reduce((n,c)=>n+c.monthlyProvision,0)),categories:plan.categories.filter(c=>c.group==='fixed').map(c=>({category_id:mapped.find(m=>m.key===c.key).id,limit:String(c.monthlyProvision),note:''})),allocations:[],source_note:''}),updated:Date.now()}))
  const annualData=JSON.stringify({categories:plan.categories.map(c=>({category_id:mapped.find(m=>m.key===c.key).id,limit:String(c.annualLimit),note:''})),source_note:''})
  const statements=[
    db.prepare(`INSERT INTO family_plan_state(id,member_key,year,start_month,guard) VALUES(1,?,?,?,CASE WHEN ${snapshotCondition} THEN 1 ELSE 0 END)`).bind(memberKey,year,startMonth,...snapshot.map(stableRows)),
    db.prepare('INSERT OR IGNORE INTO household_ledger(id,member_key) VALUES(1,?)').bind(memberKey),
    db.prepare("INSERT INTO actions(id,name,handle) SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.handle') FROM json_each(?)").bind(JSON.stringify(newActions)),
    db.prepare("INSERT OR IGNORE INTO accounts(id,name,money) SELECT 1,'日元账本',0 WHERE NOT EXISTS(SELECT 1 FROM accounts)") ,
    db.prepare("INSERT INTO categories(id,name,action_id) SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.action_id') FROM json_each(?) WHERE NOT EXISTS(SELECT 1 FROM categories c WHERE c.id=json_extract(value,'$.id'))").bind(JSON.stringify(categoryRows)),
    db.prepare("UPDATE categories SET name=json_extract(e.value,'$.name'),action_id=json_extract(e.value,'$.action_id'),parent=-1,archived=0 FROM json_each(?) e WHERE categories.id=json_extract(e.value,'$.id')").bind(JSON.stringify(categoryRows)),
    db.prepare("UPDATE categories SET archived=1 WHERE id IN(SELECT value FROM json_each(?))").bind(JSON.stringify(archive)),
    db.prepare("INSERT INTO category_preferences(category_id,name,icon,position,revision) SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.icon'),json_extract(value,'$.position'),1 FROM json_each(?) WHERE 1 ON CONFLICT(category_id) DO UPDATE SET name=excluded.name,icon=excluded.icon,position=excluded.position,revision=category_preferences.revision+1").bind(JSON.stringify(preferences)),
    db.prepare("INSERT INTO family_categories(key,category_id,group_name) SELECT json_extract(value,'$.key'),json_extract(value,'$.id'),json_extract(value,'$.group') FROM json_each(?)").bind(JSON.stringify(mapped)),
    db.prepare("INSERT INTO family_category_aliases(source_id,target_id) SELECT json_extract(value,'$.source_id'),json_extract(value,'$.target_id') FROM json_each(?)").bind(JSON.stringify(aliases)),
    db.prepare("INSERT INTO category_budget_policies(category_id,period) SELECT json_extract(value,'$.id'),json_extract(value,'$.period') FROM json_each(?) WHERE 1 ON CONFLICT(category_id) DO UPDATE SET period=excluded.period").bind(JSON.stringify(policies)),
    db.prepare("INSERT INTO category_budget_policies(category_id,period) SELECT a.source_id,p.period FROM family_category_aliases a JOIN category_budget_policies p ON p.category_id=a.target_id WHERE 1 ON CONFLICT(category_id) DO UPDATE SET period=excluded.period"),
    db.prepare("INSERT INTO budgets(month,revision,data,updated) SELECT json_extract(value,'$.month'),json_extract(value,'$.revision'),json_extract(value,'$.data'),json_extract(value,'$.updated') FROM json_each(?) WHERE 1 ON CONFLICT(month) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated=excluded.updated").bind(JSON.stringify(monthlyRows)),
    db.prepare('INSERT INTO annual_budgets(year,revision,data,updated) VALUES(?,?,?,?) ON CONFLICT(year) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated=excluded.updated').bind(year,(annual.find(a=>a.year===year)?.revision??0)+1,annualData,Date.now()),
    db.prepare("INSERT INTO family_funding(month,revision,salary_budget,nisa_budget,nisa_actual) SELECT value,1,?,?,NULL FROM json_each(?)").bind(plan.salaryBudget,plan.nisaBudget,JSON.stringify(months)),
  ]
  try{await db.batch(statements)}catch(error){
    const committed=await db.prepare('SELECT * FROM family_plan_state WHERE id=1').first()
    if(committed?.member_key===memberKey&&committed.year===year&&committed.start_month===startMonth)return {duplicate:true}
    throw Object.assign(new Error('分类或预算在准备期间发生变化，未完成初始化，请重新核对'),{status:409,cause:error})
  }
  return {duplicate:false,memberKey,year,startMonth}
}

/** Optional first-registration bootstrap; deployments must explicitly enable it
 * after taking a complete backup and applying migrations to both databases. */
export async function prepareFamilyLedgers(env,body){
  requireValue(env.AUTH_MODE==='household'&&env.HOUSEHOLD_SETUP_ENABLED==='true','家庭初始化未启用',403)
  requireValue(['primary','partner'].includes(body?.member),'成员无效')
  const secret=env['SETUP_TOKEN_'+body.member.toUpperCase()]
  requireValue(typeof secret==='string'&&secret.length>=16&&typeof body.setupToken==='string'&&body.setupToken===secret,'初始化码无效',403)
  requireValue(typeof body.username==='string'&&/^\S{3,40}$/.test(body.username)&&typeof body.password==='string'&&body.password.length>0,'用户名或密码格式无效')
  requireValue(env.HOUSEHOLD_OWNER==='primary'&&env.DB&&env.DB_PARTNER,'双人账本绑定未配置',503)
  await initializeFamilyLedger(env.DB,'primary')
  await initializeFamilyLedger(env.DB_PARTNER,'partner')
}

export async function familyMonth(db,memberKey,month){
  requireValue(monthValid(month),'月份无效')
  const member=FAMILY_MEMBERS.find(m=>m.key===memberKey);requireValue(member,'成员无效')
  const year=Number(month.slice(0,4))
  const [funding,mapping,aliases,flows,monthly,annual]=await db.batch([
    db.prepare('SELECT * FROM family_funding WHERE month=?').bind(month),
    db.prepare(`SELECT COALESCE(m.key,'custom:'||COALESCE(policy.period,'month')||':'||c.name) AS key,c.id AS category_id,c.name,MAX(c.archived,COALESCE(parent.archived,0)) AS archived,p.icon,policy.period,COALESCE(policy.enabled,1) AS budget_enabled,
      COALESCE(m.group_name,CASE WHEN a.handle=0 THEN 'income' WHEN policy.period='year' THEN 'variable' ELSE 'fixed' END) AS group_name
      FROM categories c LEFT JOIN categories parent ON parent.id=c.parent
      JOIN actions a ON a.id=COALESCE(c.action_id,parent.action_id)
      LEFT JOIN family_categories m ON m.category_id=c.id LEFT JOIN family_category_aliases alias ON alias.source_id=c.id
      LEFT JOIN category_preferences p ON p.category_id=c.id LEFT JOIN category_budget_policies policy ON policy.category_id=c.id
      WHERE alias.source_id IS NULL AND c.disabled=0 AND c.analysis_disabled=0 AND COALESCE(parent.disabled,0)=0 AND COALESCE(parent.analysis_disabled,0)=0 AND a.disabled=0 AND a.exempt=0 AND a.handle IN(0,1)
        AND NOT EXISTS(SELECT 1 FROM categories child WHERE child.parent=c.id AND child.disabled=0)`),
    db.prepare('SELECT * FROM family_category_aliases'),
    db.prepare("SELECT f.*,c.analysis_disabled FROM flows f JOIN categories c ON c.id=f.type_id WHERE f.disabled=0 AND f.fdate>=? AND f.fdate<=?").bind(`${year}-01-01`,`${year}-12-31`),
    db.prepare('SELECT data FROM budgets WHERE month=?').bind(month),
    db.prepare('SELECT data FROM annual_budgets WHERE year=?').bind(year),
  ])
  const settings=funding.results[0],monthLimits=JSON.parse(monthly.results[0]?.data||'{"categories":[]}').categories,yearLimits=JSON.parse(annual.results[0]?.data||'{"categories":[]}').categories
  const target=id=>aliases.results.find(a=>a.source_id===id)?.target_id??id
  const ordinary=flows.results.filter(f=>!f.exempt&&!f.analysis_disabled&&[0,1].includes(f.handle))
  const inMonth=f=>f.fdate.startsWith(month)
  const salaryId=mapping.results.find(m=>m.key==='salary')?.category_id
  const salary=ordinary.filter(f=>inMonth(f)&&f.handle===0&&target(f.type_id)===salaryId).reduce((sum,f)=>sum+f.money,0)
  const expenses=ordinary.filter(f=>inMonth(f)&&f.handle===1).reduce((sum,f)=>sum+f.money,0)
  const categories=mapping.results.filter(m=>{
    if(m.group_name==='income'||!includedInBudget({name:m.name,familyKey:m.key.startsWith('custom:')?null:m.key,budgetEnabled:m.budget_enabled!==0}))return false
    const yearly=m.period==='year',limits=yearly?yearLimits:monthLimits
    return !m.archived||limits.some(c=>c.category_id===m.category_id)||ordinary.some(f=>f.handle===1&&target(f.type_id)===m.category_id&&(yearly||inMonth(f)))
  }).map(m=>{
    const period=m.period==='year'?'year':'month',limits=period==='year'?yearLimits:monthLimits
    const raw=limits.find(c=>c.category_id===m.category_id),limit=raw?yen(raw.limit):null
    const spent=ordinary.filter(f=>f.handle===1&&target(f.type_id)===m.category_id&&(period==='year'||inMonth(f))).reduce((sum,f)=>sum+f.money,0)
    return {key:m.key,id:m.category_id,name:m.name,icon:m.icon||'circle',group:m.group_name,period,archived:!!m.archived,limit,spent,remaining:limit===null?null:limit-spent}
  }).sort((a,b)=>{
    const position=row=>{const i=EXPENSE_PLAN.findIndex(c=>c.key===row.key);return i<0?EXPENSE_PLAN.length+row.id:i}
    return position(a)-position(b)
  })
  const nisa=settings?.nisa_actual??null
  let plan=null
  const plannedCategories=categories.filter(c=>!c.archived||c.limit!==null)
  if(settings&&plannedCategories.every(c=>c.limit!==null)){
    const provision=c=>c.period==='month'?c.limit:Math.floor(c.limit/12)+(Number(month.slice(5))<=c.limit%12?1:0)
    const plannedExpenses=plannedCategories.reduce((sum,c)=>sum+provision(c),0)
    plan={salary:settings.salary_budget,expenses:plannedExpenses,nisa:settings.nisa_budget,basicSavings:calculateSavings({salary:settings.salary_budget,expenses:plannedExpenses,nisa:settings.nisa_budget})}
  }
  return {...member,plan,funding:settings?{salaryBudget:settings.salary_budget,nisaBudget:settings.nisa_budget}:null,actual:{salary,expenses,nisa,basicSavings:nisa===null?null:calculateSavings({salary,expenses,nisa})},fundingRevision:settings?.revision??0,categories}
}

export async function saveFamilyFunding(db,month,body){
  requireValue(monthValid(month),'月份无效')
  requireValue(body&&Object.keys(body).every(k=>['revision','salaryBudget','nisaBudget','nisaActual'].includes(k)),'资金分配字段无效')
  const salary=nonnegative(body.salaryBudget),nisa=nonnegative(body.nisaBudget),actual=body.nisaActual===null?null:nonnegative(body.nisaActual)
  requireValue(Number.isSafeInteger(body.revision)&&body.revision>=1,'请先配置此月预算',409)
  const result=await db.prepare('UPDATE family_funding SET salary_budget=?,nisa_budget=?,nisa_actual=?,revision=revision+1 WHERE month=? AND revision=?').bind(salary,nisa,actual,month,body.revision).run()
  requireValue(result.meta.changes===1,'资金分配已修改，请刷新后重试',409)
  return {ok:true}
}

export function combineFamily(members){
  const sum=(key,field)=>members.some(m=>m[key]?.[field]==null)?null:members.reduce((n,m)=>n+m[key][field],0)
  const total=key=>Object.fromEntries(['salary','expenses','nisa','basicSavings'].map(f=>[f,sum(key,f)]))
  const definitions=new Map(EXPENSE_PLAN.filter(c=>!hiddenRental({name:c.name,familyKey:c.key})&&members.some(m=>m.categories.some(row=>row.key===c.key))).map(c=>[c.key,c]))
  for(const member of members)for(const category of member.categories)if(!definitions.has(category.key))definitions.set(category.key,{...category,budgetPeriod:category.period})
  const categories=[...definitions.values()].map(def=>{
    const rows=members.map(m=>m.categories.find(c=>c.key===def.key)).filter(Boolean)
    const complete=rows.length>0
    const limit=complete&&rows.every(c=>c.limit!==null)?rows.reduce((n,c)=>n+c.limit,0):null
    const spent=rows.reduce((n,c)=>n+c.spent,0)
    return {key:def.key,id:0,name:def.name,icon:def.icon,group:def.group,period:def.budgetPeriod,limit,spent,remaining:limit===null?null:limit-spent}
  })
  return {plan:members.every(m=>m.plan)?total('plan'):null,actual:total('actual'),categories}
}
