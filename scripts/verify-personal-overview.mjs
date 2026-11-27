import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { spawn, spawnSync } from 'node:child_process'
import { createEasyAccountsClient } from '../bridge/easyaccounts.mjs'
const root=new URL('../',import.meta.url)
const env=Object.fromEntries((await readFile(new URL('.qa/.env',root),'utf8')).trim().split('\n').map(line=>line.split('=')))
const owner=JSON.parse(await readFile(new URL('.qa/owner.json',root),'utf8'))
assert.equal(owner.project,env.QA_PROJECT);assert.match(owner.project,/^ea-shortcut-qa-[a-f0-9]{6}$/)
const api=createEasyAccountsClient({baseUrl:'http://127.0.0.1:10679/api',username:env.TRIAL_USERNAME,password:env.TRIAL_PASSWORD})
const inhibitor=spawn('/usr/bin/caffeinate',['-i','-w',String(process.pid)],{stdio:'ignore'});inhibitor.unref()
const checks=[]
const cents=value=>Math.round(Number(value)*100)
async function bridge(path,method='GET',body){
  const response=await fetch('http://127.0.0.1:10679/shortcut/api'+path,{method,headers:{Authorization:`Bearer ${env.MOBILE_TOKEN}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})})
  return {status:response.status,body:await response.json()}
}
function sql(query){
  const container=`${owner.project}-db-1`,dockerEnv={...process.env,DOCKER_CONFIG:new URL('.docker',root).pathname,DOCKER_HOST:`unix://${process.env.HOME}/.colima/easyaccounts/docker.sock`}
  const result=spawnSync('docker',['exec','-i',container,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N -B yd_jz'],{env:dockerEnv,input:query,encoding:'utf8'})
  assert.equal(result.status,0,result.stderr);return result.stdout.trim()
}
try {
  const opts=(await bridge('/options')).body
  const cash=opts.accounts.find(row=>row.name==='QA现金').id,bank=opts.accounts.find(row=>row.name==='QA银行卡').id,credit=opts.accounts.find(row=>row.name==='QA信用卡').id
  const food=opts.categories.find(row=>row.name==='QA餐饮').id,wage=opts.categories.find(row=>row.name==='QA工资').id,transfer=opts.categories.find(row=>row.name==='QA转账').id
  const baseline=await bridge('/overview/2026-10');assert.equal(baseline.status,200)
  assert.equal(baseline.body.assets,'10875.23');assert.equal(baseline.body.liabilities,'300.00');assert.equal(baseline.body.net_balance,'10575.23')
  checks.push('positive_assets_negative_liabilities_and_net_are_separate')
  const flow=(money,actionId,accountId,typeId,date='2026-10-14',accountToId=0)=>({money,actionId,accountId,typeId,fDate:date,accountToId,note:'个人总览验证',images:[]})
  await api.request('/flow/addFlow',{method:'POST',payload:flow('10.25',16,cash,food)})
  await api.request('/flow/addFlow',{method:'POST',payload:flow('500',15,bank,wage)})
  await api.request('/flow/addFlow',{method:'POST',payload:flow('100',17,bank,transfer,'2026-10-14',credit)})
  await api.request('/type/addType',{method:'POST',payload:{tname:'QA不统计',actionId:16,parent:-1,archive:false,analysisDisable:true}})
  const ignoredType=(await api.request('/type/getType')).find(row=>row.tname==='QA不统计').id
  await api.request('/flow/addFlow',{method:'POST',payload:flow('7.75',16,cash,ignoredType)})
  await api.request('/flow/addFlow',{method:'POST',payload:flow('99',16,cash,food,'2026-09-30')})
  const current=(await bridge('/overview/2026-10')).body
  assert.equal(cents(current.spent),cents(baseline.body.spent)+1025)
  assert.equal(cents(current.income),cents(baseline.body.income)+50000)
  assert.equal(current.excluded_transactions,baseline.body.excluded_transactions+2)
  assert.equal(cents(current.liabilities),20000)
  assert.equal(cents(current.net_balance),cents(baseline.body.net_balance)+50000-1025-775-9900)
  checks.push('transfers_repayment_ignored_categories_and_other_months_excluded_from_budget')
  const exemptAction=Number(sql("INSERT INTO action(h_name,handle,exempt,a_disable) VALUES ('QA豁免收入',0,1,0); SELECT LAST_INSERT_ID();"))
  await api.request('/type/addType',{method:'POST',payload:{tname:'QA豁免收入',actionId:exemptAction,parent:-1,archive:false,analysisDisable:false}})
  const exemptType=(await api.request('/type/getType')).find(row=>row.tname==='QA豁免收入').id
  await api.request('/flow/addFlow',{method:'POST',payload:flow('200',exemptAction,cash,exemptType)})
  const exempt=(await bridge('/overview/2026-10')).body
  assert.equal(exempt.income,current.income);assert.equal(exempt.exempt_amount,'200.00');assert.equal(exempt.legacy_net_asset,current.net_balance)
  checks.push('exempt_amount_is_visible_and_exempt_income_not_counted_as_income')
  const before=sql('CHECKSUM TABLE account,flow,shortcut_request EXTENDED;')
  const saved=await bridge('/budgets/2026-10','POST',{revision:0,total:'1000',categories:[{category_id:food,limit:'400'}]})
  assert.equal(saved.status,200);assert.equal(sql('CHECKSUM TABLE account,flow,shortcut_request EXTENDED;'),before)
  const budget=(await bridge('/overview/2026-10')).body.budget
  assert.equal(cents(budget.total.remaining),100000-cents(exempt.spent))
  assert.equal(budget.categories.find(row=>row.id===food).limit,'400.00')
  assert.equal((await bridge('/budgets/2026-10','POST',{revision:0,total:'2000',categories:[]})).status,409)
  assert.equal((await bridge('/overview/2026-11')).body.budget.settings.total,null)
  checks.push('budget_settings_change_no_ledger_data_and_have_revision_protection')
  await bridge('/history/recognize','POST',{demo:true})
  await writeFile(new URL('.qa/data/images/qa-verification.txt',root),'generated attachment for full backup integrity check\n')
  const report={checked_at:new Date().toISOString(),state:'passed',fixture_only:true,checks}
  await writeFile(new URL('evidence/personal-overview-tests.json',root),JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report,null,2))
} finally {inhibitor.kill()}
