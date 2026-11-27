import {requireValue,yen} from './money.mjs'

const DEFAULT_YEAR=2026
const MIN_YEAR=1900
const MAX_YEAR=2099

export const FAMILY_MEMBERS=Object.freeze([
  Object.freeze({key:'partner',name:'成员 B'}),
  Object.freeze({key:'primary',name:'成员 A'})
])

const monthlyAmounts=(partner,primary)=>Object.freeze({partner,primary})

export const EXPENSE_PLAN=Object.freeze([
  Object.freeze({key:'travel',name:'旅行 / 回国',icon:'plane',group:'variable',budgetPeriod:'year',monthly:monthlyAmounts(50000,50000)}),
  Object.freeze({key:'furniture',name:'家具 / 家电 / 收纳 / 装饰',icon:'sofa',group:'variable',budgetPeriod:'year',monthly:monthlyAmounts(20000,20000)}),
  Object.freeze({
    key:'discretionary',
    name:'自由支出',
    description:'自由支出（服装 / 书 / 户外 / 爱好 / 礼物 / 音乐会 / 演唱会 / 电影 / 社交 / 桌游 / KTV / 理发）',
    icon:'card',
    group:'variable',
    budgetPeriod:'year',
    monthly:monthlyAmounts(30000,30000)
  }),
  Object.freeze({key:'medical',name:'医疗',icon:'medical',group:'variable',budgetPeriod:'year',monthly:monthlyAmounts(10000,10000)}),
  Object.freeze({key:'groceries',name:'买菜 / 二人外食 / 日用品',icon:'shopping',group:'fixed',budgetPeriod:'month',monthly:monthlyAmounts(45000,35000)}),
  Object.freeze({key:'utilities',name:'水电燃气',icon:'droplet',group:'fixed',budgetPeriod:'month',monthly:monthlyAmounts(8000,12000)}),
  Object.freeze({key:'rent',name:'租房',icon:'home',group:'fixed',budgetPeriod:'month',monthly:monthlyAmounts(0,0)}),
  Object.freeze({key:'subscriptions',name:'订阅',icon:'fitness',group:'fixed',budgetPeriod:'month',monthly:monthlyAmounts(1000,3000)}),
  Object.freeze({key:'phone',name:'通信费',icon:'phone',group:'fixed',budgetPeriod:'month',monthly:monthlyAmounts(5000,5000)}),
  Object.freeze({key:'transit',name:'日常交通',icon:'train',group:'fixed',budgetPeriod:'month',monthly:monthlyAmounts(8000,8000)})
])

const salaryByMember=Object.freeze({partner:300000,primary:280000})
const nisaByMember=Object.freeze({partner:20000,primary:20000})

function yearValue(value){
  const year=typeof value==='number'?value:typeof value==='string'&&/^\d{4}$/.test(value)?Number(value):NaN
  requireValue(Number.isSafeInteger(year)&&year>=MIN_YEAR&&year<=MAX_YEAR,'年份无效')
  return year
}

function memberValue(memberKey){
  requireValue(typeof memberKey==='string','家庭成员无效')
  const member=FAMILY_MEMBERS.find(item=>item.key===memberKey)
  requireValue(member,'家庭成员无效')
  return member
}

function nonNegativeYen(value,message){
  const amount=yen(value)
  requireValue(amount>=0,message)
  return amount
}

/**
 * Calculate the amount left after consumption expenses and NISA.
 * NISA is an allocation, not a consumption expense, so it is subtracted
 * separately from salary.
 */
export function calculateSavings(input){
  requireValue(input&&typeof input==='object'&&!Array.isArray(input),'储蓄计算参数无效')
  const salary=nonNegativeYen(input.salary,'工资预算必须为非负整数')
  const expenses=nonNegativeYen(input.expenses,'消费预算必须为非负整数')
  const nisa=nonNegativeYen(input.nisa,'NISA预算必须为非负整数')
  return salary-expenses-nisa
}

export function familyPlan(memberKey,year=DEFAULT_YEAR){
  const member=memberValue(memberKey)
  year=yearValue(year)
  const categories=EXPENSE_PLAN.map(expense=>{
    const monthlyProvision=expense.monthly[member.key]
    const category={
      key:expense.key,
      name:expense.name,
      icon:expense.icon,
      group:expense.group,
      budgetPeriod:expense.budgetPeriod,
      monthlyProvision,
      annualLimit:monthlyProvision*12
    }
    if(expense.description)category.description=expense.description
    return category
  })
  const salaryBudget=salaryByMember[member.key]
  const nisaBudget=nisaByMember[member.key]
  const monthlyExpenseBudget=categories.reduce((total,category)=>total+category.monthlyProvision,0)
  const basicSavingsBudget=calculateSavings({salary:salaryBudget,expenses:monthlyExpenseBudget,nisa:nisaBudget})
  return {
    memberKey:member.key,
    memberName:member.name,
    year,
    categories,
    salaryBudget,
    nisaBudget,
    monthlyExpenseBudget,
    basicSavingsBudget,
    annualExpenseBudget:monthlyExpenseBudget*12,
    annualSalaryBudget:salaryBudget*12,
    annualNisaBudget:nisaBudget*12,
    annualBasicSavingsBudget:basicSavingsBudget*12
  }
}
