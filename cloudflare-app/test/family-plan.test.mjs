import test from 'node:test'
import assert from 'node:assert/strict'
import {EXPENSE_PLAN,FAMILY_MEMBERS,calculateSavings,familyPlan} from '../src/family-plan.mjs'

test('家庭成员与分类方案保留截图中的成员、名称、图标、周期和额度',()=>{
  assert.deepEqual(FAMILY_MEMBERS,[
    {key:'partner',name:'成员 B'},
    {key:'primary',name:'成员 A'}
  ])
  assert.deepEqual(EXPENSE_PLAN.map(({key,name,icon,group,budgetPeriod,monthly})=>({key,name,icon,group,budgetPeriod,monthly})),[
    {key:'travel',name:'旅行 / 回国',icon:'plane',group:'variable',budgetPeriod:'year',monthly:{partner:50000,primary:50000}},
    {key:'furniture',name:'家具 / 家电 / 收纳 / 装饰',icon:'sofa',group:'variable',budgetPeriod:'year',monthly:{partner:20000,primary:20000}},
    {key:'discretionary',name:'自由支出',icon:'card',group:'variable',budgetPeriod:'year',monthly:{partner:30000,primary:30000}},
    {key:'medical',name:'医疗',icon:'medical',group:'variable',budgetPeriod:'year',monthly:{partner:10000,primary:10000}},
    {key:'groceries',name:'买菜 / 二人外食 / 日用品',icon:'shopping',group:'fixed',budgetPeriod:'month',monthly:{partner:45000,primary:35000}},
    {key:'utilities',name:'水电燃气',icon:'droplet',group:'fixed',budgetPeriod:'month',monthly:{partner:8000,primary:12000}},
    {key:'rent',name:'租房',icon:'home',group:'fixed',budgetPeriod:'month',monthly:{partner:0,primary:0}},
    {key:'subscriptions',name:'订阅',icon:'fitness',group:'fixed',budgetPeriod:'month',monthly:{partner:1000,primary:3000}},
    {key:'phone',name:'通信费',icon:'phone',group:'fixed',budgetPeriod:'month',monthly:{partner:5000,primary:5000}},
    {key:'transit',name:'日常交通',icon:'train',group:'fixed',budgetPeriod:'month',monthly:{partner:8000,primary:8000}}
  ])
  assert.equal(EXPENSE_PLAN.find(item=>item.key==='discretionary').description,'自由支出（服装 / 书 / 户外 / 爱好 / 礼物 / 音乐会 / 演唱会 / 电影 / 社交 / 桌游 / KTV / 理发）')
})

test('成员 B和成员 A预算独立计算并匹配截图总额',()=>{
  const partner=familyPlan('partner')
  const primary=familyPlan('primary',2026)
  assert.equal(partner.year,2026)
  assert.equal(partner.monthlyExpenseBudget,177000)
  assert.equal(partner.salaryBudget,300000)
  assert.equal(partner.nisaBudget,20000)
  assert.equal(partner.basicSavingsBudget,103000)
  assert.equal(partner.annualExpenseBudget,2124000)
  assert.equal(partner.annualSalaryBudget,3600000)
  assert.equal(partner.annualNisaBudget,240000)
  assert.equal(partner.annualBasicSavingsBudget,1236000)
  assert.equal(primary.monthlyExpenseBudget,173000)
  assert.equal(primary.salaryBudget,280000)
  assert.equal(primary.nisaBudget,20000)
  assert.equal(primary.basicSavingsBudget,87000)
  assert.equal(primary.annualExpenseBudget,2076000)
  assert.equal(primary.annualSalaryBudget,3360000)
  assert.equal(primary.annualNisaBudget,240000)
  assert.equal(primary.annualBasicSavingsBudget,1044000)
  assert.equal(partner.annualExpenseBudget+primary.annualExpenseBudget,4200000)
  assert.equal(partner.annualSalaryBudget+primary.annualSalaryBudget,6960000)
  assert.equal(partner.annualNisaBudget+primary.annualNisaBudget,480000)
  assert.equal(partner.annualBasicSavingsBudget+primary.annualBasicSavingsBudget,2280000)
  assert.notDeepEqual(partner.categories.map(item=>item.monthlyProvision),primary.categories.map(item=>item.monthlyProvision))
})

test('分类周期、年度额度和零租房预算保持明确',()=>{
  const plan=familyPlan('partner','2027')
  assert.equal(plan.year,2027)
  for(const category of plan.categories){
    assert.equal(Number.isSafeInteger(category.monthlyProvision),true)
    assert.equal(category.annualLimit,category.monthlyProvision*12)
  }
  assert.deepEqual(plan.categories.filter(item=>item.group==='variable').map(item=>item.budgetPeriod),['year','year','year','year'])
  assert.deepEqual(plan.categories.filter(item=>item.group==='fixed').map(item=>item.budgetPeriod),['month','month','month','month','month','month'])
  assert.deepEqual(plan.categories.find(item=>item.key==='rent'),{
    key:'rent',name:'租房',icon:'home',group:'fixed',budgetPeriod:'month',monthlyProvision:0,annualLimit:0
  })
})

test('储蓄计算只扣工资、消费和 NISA，允许结果为负',()=>{
  assert.equal(calculateSavings({salary:300000,expenses:177000,nisa:20000}),103000)
  assert.equal(calculateSavings({salary:100,expenses:200,nisa:50}),-150)
  for(const input of [
    undefined,null,[],
    {salary:1.5,expenses:0,nisa:0},
    {salary:0.1,expenses:0,nisa:0},
    {salary:-1,expenses:0,nisa:0},
    {salary:1,expenses:-1,nisa:0},
    {salary:1,expenses:0,nisa:-1},
    {salary:1,expenses:0,nisa:undefined}
  ])assert.throws(()=>calculateSavings(input))
})

test('家庭成员、年份和方案输入无效时拒绝',()=>{
  for(const member of ['成员 B','unknown','',null,undefined,1])assert.throws(()=>familyPlan(member))
  for(const year of [1899,2100,2026.5,'20x6','20265',null,undefined]){
    if(year===undefined)continue
    assert.throws(()=>familyPlan('partner',year))
  }
  assert.throws(()=>familyPlan('partner',true))
})
