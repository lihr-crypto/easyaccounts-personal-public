import {flowDTO,flowRows,stats} from './ledger.mjs'
import {getProjectChoices} from './projects.mjs'
import {includedInBudget} from './budget-policy.mjs'
import {budgetSettings} from './budget.mjs'
import {decimal,monthValid,requireValue,text,yen} from './money.mjs'

function yearValue(value){
  const year=typeof value==='number'?value:typeof value==='string'&&/^\d{4}$/.test(value)?Number(value):NaN
  requireValue(Number.isSafeInteger(year)&&year>=1900&&year<=2099,'年份无效')
  return year
}

function projectIdValue(value){
  requireValue(Number.isSafeInteger(value)&&value>0,'预算项目编号无效')
  return value
}

function projectList(value){
  if(Array.isArray(value))return value
  if(value&&Array.isArray(value.projects))return value.projects
  return []
}

function projectKey(project){return Number(project.id)}

function amount(value){
  const result=yen(value)
  requireValue(result>=0,'年度预算必须非负')
  return result
}

function percentage(spent,limit){
  return limit>0?Math.round(spent/limit*10000)/100:null
}

function monthEnd(month){
  const year=Number(month.slice(0,4)),index=Number(month.slice(5,7))
  return `${year}-${String(index).padStart(2,'0')}-${String(new Date(Date.UTC(year,index,0)).getUTCDate()).padStart(2,'0')}`
}

function monthName(year,index){return `${year}-${String(index).padStart(2,'0')}`}

function normalExpenseRows(rows,id){
  return rows.filter(row=>Number(row.type_id)===id&&row.handle===1&&!row.exempt&&!row.analysis_disabled)
}

function normalExpenseStats(rows){
  const summary=stats(rows)
  return {spent:summary.spent,count:summary.categories.filter(category=>category.handle===1).reduce((total,category)=>total+category.count,0)}
}

function settingsMap(settings){
  const categories=Array.isArray(settings?.categories)?settings.categories:[]
  return new Map(categories.map(category=>[Number(category.category_id),category]))
}

function limitValue(category){return category?amount(category.limit):null}

function budgetResult(spent,limit){
  return {
    limit:limit===null?null:decimal(limit),
    spent:decimal(spent),
    remaining:limit===null?null:decimal(limit-spent),
    usage:limit===null?null:percentage(spent,limit),
    over:limit!==null&&spent>limit
  }
}

async function projectsFor(db,includeArchived=false){return projectList(await getProjectChoices(db,1,{includeArchived}))}

export async function annualSettings(db,year){
  year=yearValue(year)
  const row=await db.prepare('SELECT year,revision,data,updated FROM annual_budgets WHERE year=?').bind(year).first()
  if(!row)return {year,revision:0,categories:[],source_note:'',updated_at:null}
  const data=JSON.parse(row.data||'{}')
  const categories=Array.isArray(data.categories)?data.categories.map(category=>({
    category_id:category.category_id,
    limit:decimal(amount(category.limit)),
    note:text(category.note??'',240)
  })):[]
  return {
    year,
    revision:row.revision,
    categories,
    source_note:text(data.source_note??'',240),
    updated_at:new Date(Number(row.updated)).toISOString()
  }
}

export async function saveAnnualBudget(db,year,body){
  year=yearValue(year)
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'年度预算格式无效')
  const old=await annualSettings(db,year)
  requireValue(Number.isSafeInteger(body.revision)&&body.revision>=0&&body.revision===old.revision,'年度预算已修改，请刷新后保存',409)
  requireValue(Array.isArray(body.categories)&&body.categories.length<=100,'年度分类预算格式无效')
  const projects=await projectsFor(db,true)
  const oldMap=settingsMap(old)
  const choices=new Set(projects.filter(project=>!project.archived||oldMap.has(projectKey(project))).map(projectKey).filter(Number.isSafeInteger))
  const seen=new Set()
  const categories=body.categories.map(item=>{
    requireValue(item&&typeof item==='object'&&!Array.isArray(item),'年度分类预算格式无效')
    requireValue(Number.isSafeInteger(item.category_id)&&choices.has(item.category_id)&&!seen.has(item.category_id),'请选择不重复的有效支出项目')
    seen.add(item.category_id)
    const configured=amount(item.limit)
    return {category_id:item.category_id,limit:decimal(configured),note:text(item.note??oldMap.get(item.category_id)?.note??'',240)}
  })
  const source_note=text(body.source_note??old.source_note,240)
  const data=JSON.stringify({categories,source_note})
  let result
  try{
    result=await db.prepare('INSERT INTO annual_budgets(year,revision,data,updated) VALUES(?,?,?,?) ON CONFLICT(year) DO UPDATE SET revision=excluded.revision,data=excluded.data,updated=excluded.updated WHERE annual_budgets.revision=?')
      .bind(year,body.revision+1,data,Date.now(),body.revision).run()
  }catch(error){
    const current=await db.prepare('SELECT revision FROM annual_budgets WHERE year=?').bind(year).first()
    if(current&&current.revision!==body.revision)throw Object.assign(new Error('年度预算已修改，请刷新后保存'),{status:409,cause:error})
    throw error
  }
  requireValue(result.meta?.changes===1,'年度预算已修改，请刷新后保存',409)
  return annualSettings(db,year)
}

export async function annualOverview(db,year){
  year=yearValue(year)
  const [settings,projects,rows]=await Promise.all([
    annualSettings(db,year),
    projectsFor(db,true),
    flowRows(db,{start:`${year}-01-01`,end:`${year}-12-31`})
  ])
  const summary=stats(rows)
  const spentByProject=new Map(summary.categories.filter(category=>category.handle===1).map(category=>[Number(category.id),category]))
  const limits=settingsMap(settings)
  const includedProjects=projects.filter(project=>includedInBudget(project)&&(!project.archived||limits.has(projectKey(project))||spentByProject.has(projectKey(project))))
  const categories=includedProjects.map(project=>{
    const id=projectKey(project),configured=limits.has(id),configuredCategory=limits.get(id),limit=configured?limitValue(configuredCategory):null
    const categoryStats=spentByProject.get(id),spent=categoryStats?.spent||0
    return {
      ...project,
      ...budgetResult(spent,limit),
      count:categoryStats?.count||0,
      configured,
      note:configuredCategory?.note||''
    }
  })
  const configuredLimit=categories.reduce((total,category)=>total+(category.configured?amount(limits.get(category.id).limit):0),0)
  const configuredSpent=categories.filter(category=>category.configured).reduce((total,category)=>total+yen(category.spent),0)
  const includedSpent=categories.reduce((sum,category)=>sum+yen(category.spent),0)
  const complete=categories.length>0&&categories.every(category=>category.configured)
  const totalLimit=complete?configuredLimit:null
  return {
    ok:true,
    currency:'JPY',
    year,
    revision:settings.revision,
    settings,
    complete,
    configured_count:categories.filter(category=>category.configured).length,
    project_count:includedProjects.length,
    total:{
      limit:totalLimit===null?null:decimal(totalLimit),
      configured_limit:decimal(configuredLimit),
      spent:decimal(includedSpent),
      configured_spent:decimal(configuredSpent),
      remaining:totalLimit===null?null:decimal(totalLimit-includedSpent),
      configured_remaining:decimal(configuredLimit-configuredSpent),
      usage:totalLimit===null?null:percentage(includedSpent,totalLimit),
      over:totalLimit!==null&&includedSpent>totalLimit
    },
    categories
  }
}

export async function projectBudgetDetail(db,id,options={}){
  id=projectIdValue(id)
  requireValue(options&&typeof options==='object'&&!Array.isArray(options),'周期无效')
  const hasMonth=typeof options.month!=='undefined'
  const hasYear=typeof options.year!=='undefined'
  requireValue(hasMonth!==hasYear,'请指定一个月份或年份')
  const project=(await projectsFor(db,true)).find(item=>projectKey(item)===id)
  requireValue(project&&includedInBudget(project),'预算项目不存在',404)
  const annualOnly=project.budgetPeriod==='year'
  let period,year,month,start,end,settings
  if(hasMonth){
    month=options.month
    requireValue(monthValid(month),'月份无效')
    year=Number(month.slice(0,4))
    if(annualOnly){
      period='year';month=null;start=`${year}-01-01`;end=`${year}-12-31`;settings=await annualSettings(db,year)
    }else{
      period='month';start=`${month}-01`;end=monthEnd(month)
      settings=budgetSettings(await db.prepare('SELECT * FROM budgets WHERE month=?').bind(month).first(),month)
    }
  }else{
    year=yearValue(options.year)
    period='year';month=null;start=`${year}-01-01`;end=`${year}-12-31`
    settings=await annualSettings(db,year)
  }
  const rows=await flowRows(db,{start,end})
  const selected=normalExpenseRows(rows,id)
  const detail=normalExpenseStats(selected)
  const configured=settingsMap(settings).get(id)
  const limit=limitValue(configured)
  const months=annualOnly?[]:period==='year'?Array.from({length:12},(_,index)=>{
    const key=monthName(year,index+1),monthRows=selected.filter(row=>row.fdate.startsWith(key)),monthStats=normalExpenseStats(monthRows)
    return {month:key,spent:decimal(monthStats.spent),count:monthStats.count}
  }):[{month,spent:decimal(detail.spent),count:detail.count}]
  return {
    ok:true,
    currency:'JPY',
    period,
    year,
    month,
    category:{...project},
    ...budgetResult(detail.spent,limit),
    count:detail.count,
    budget_revision:settings.revision,
    transactions:selected.slice(0,100).map(flowDTO),
    months
  }
}
