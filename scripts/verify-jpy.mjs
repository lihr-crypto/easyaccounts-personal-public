import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {spawnSync,spawn} from 'node:child_process'
import http from 'node:http'
import {createEasyAccountsClient} from '../bridge/easyaccounts.mjs'
const root=new URL('../',import.meta.url),env=Object.fromEntries((await readFile(new URL('.qa/.env',root),'utf8')).trim().split('\n').map(line=>line.split('=')))
const owner=JSON.parse(await readFile(new URL('.qa/owner.json',root),'utf8'))
assert.equal(owner.project,env.QA_PROJECT);assert.equal(env.BOOK_CURRENCY,'JPY');assert.match(owner.project,/^ea-shortcut-qa-[a-f0-9]{6}$/)
const base='http://127.0.0.1:10679',api=createEasyAccountsClient({baseUrl:base+'/api',username:env.TRIAL_USERNAME,password:env.TRIAL_PASSWORD})
const inhibitor=spawn('/usr/bin/caffeinate',['-i','-w',String(process.pid)],{stdio:'ignore'});inhibitor.unref()
const checks=[]
const resuming=process.argv.includes('--resume')
function sql(query){
  const code='import sys;sys.path.insert(0,"scripts");from backup_common import sql;print(sql(sys.argv[1],sys.stdin.read()))'
  const result=spawnSync('/usr/bin/python3',['-c',code,owner.project+'-db-1'],{cwd:root.pathname,input:query,encoding:'utf8'})
  if(result.status)throw new Error('QA SQL rejected');return result.stdout.trim()
}
async function bridge(path,method='GET',body,headers={}){
  const response=await fetch(base+'/shortcut/api'+path,{method,headers:{Authorization:`Bearer ${env.MOBILE_TOKEN}`,'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})})
  return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')}
}
const draft=async()=>{const r=await bridge('/drafts/manual','POST',{});assert.equal(r.status,200);return r.body.draft_id}
try{
  for(let attempt=0;attempt<90;attempt++){
    try{
      const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:env.TRIAL_USERNAME,password:createHash('md5').update(env.TRIAL_PASSWORD).digest('hex')})})
      const body=await response.json()
      if(body.code===418)await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:env.TRIAL_USERNAME,password:createHash('md5').update(env.TRIAL_PASSWORD).digest('hex')})})
      else if(body.code===0)break
    }catch{}
    await new Promise(resolve=>setTimeout(resolve,2000))
  }
  assert.equal(sql('SELECT COUNT(*) FROM flow;'),resuming?'4':'0')
  assert.equal(sql('SELECT currency FROM book_profile WHERE id=1;'),'JPY')
  await api.request('/system/config/auth',{method:'PUT',payload:{loginEnable:true,singleLogin:false,tokenExpiredMinutes:1440}})
  if(!resuming){
    for(const [name,money,accountType] of [['QA日元现金','10000',0],['QA日元银行','200000',0],['QA日元信用卡','-20000',1]])await api.request('/account/addAccount',{method:'POST',payload:{name,money,accountType,exemptMoney:'0',note:'JPY generated fixture',card:''}})
    for(const [tname,actionId] of [['QA日元餐饮',16],['QA日元工资',15],['QA日元还款',17]])await api.request('/type/addType',{method:'POST',payload:{tname,actionId,parent:-1,archive:false,analysisDisable:false}})
  }
  const opts=(await bridge('/options')).body
  const cash=opts.accounts.find(row=>row.name==='QA日元现金').id,bank=opts.accounts.find(row=>row.name==='QA日元银行').id,credit=opts.accounts.find(row=>row.name==='QA日元信用卡').id
  const food=opts.categories.find(row=>row.name==='QA日元餐饮').id,wage=opts.categories.find(row=>row.name==='QA日元工资').id,repay=opts.categories.find(row=>row.name==='QA日元还款').id
  const payload=id=>({draft_id:id,confirmed:true,merchant:'コンビニ',amount:'650',currency:'JPY',date:'2026-10-14',type:'expense',account_id:cash,category_id:food,note:''})
  const id=resuming?sql("SELECT r.request_id FROM shortcut_request r JOIN flow f ON f.id=r.flow_id WHERE f.money='650.00';"):await draft()
  assert.equal((await bridge('/transactions','POST',{...payload(id),amount:'650.50'})).status,400)
  assert.equal((await bridge('/transactions','POST',{...payload(id),currency:'CNY'})).status,400)
  assert.equal(sql('SELECT COUNT(*) FROM flow;'),resuming?'4':'0')
  const legacy={money:'650.50',fDate:'2026-10-14',actionId:16,accountId:cash,accountToId:0,typeId:food,note:'JPY fractional rejection',images:[]}
  await assert.rejects(api.request('/flow/addFlow',{method:'POST',payload:legacy}),error=>error.status===400)
  await assert.rejects(api.request(`/account/updateAccount/${cash}`,{method:'PUT',payload:{name:'QA日元现金',money:'10000.50',accountType:0,exemptMoney:'0',note:'',card:''}}),error=>error.status===400)
  assert.throws(()=>sql(`UPDATE account SET money='10000.50' WHERE id=${cash};`))
  assert.throws(()=>sql(`UPDATE account SET money='10000.001' WHERE id=${cash};`))
  checks.push('whole_yen_enforced_in_bridge_legacy_api_and_database')
  const saved=await bridge('/transactions','POST',payload(id));assert.equal(saved.status,200)
  assert.equal((await bridge('/transactions','POST',{draft_id:id,confirmed:true,retry:true})).body.duplicate,true)
  assert.equal(sql(`SELECT money FROM account WHERE id=${cash};`),'9350.00')
  checks.push('650_yen_saved_exactly_once_without_exchange_or_rounding')
  if(!resuming){
    const cardId=await draft();await bridge('/transactions','POST',{...payload(cardId),amount:'1000',account_id:credit})
    const salaryId=await draft();await bridge('/transactions','POST',{...payload(salaryId),amount:'250000',type:'income',account_id:bank,category_id:wage})
    const transferId=await draft();await bridge('/transactions','POST',{...payload(transferId),amount:'5000',type:'transfer',account_id:bank,account_to_id:credit,category_id:repay})
  }
  const summary=(await bridge('/overview/2026-10')).body
  assert.equal(summary.currency,'JPY');assert.equal(summary.spent,'1650.00');assert.equal(summary.income,'250000.00');assert.equal(summary.liabilities,'16000.00');assert.equal(summary.net_balance,'438350.00')
  assert.equal(summary.excluded_transactions,1)
  assert.equal((await bridge('/budgets/2026-10','POST',{revision:0,total:'100000.50',categories:[]})).status,400)
  if(!resuming)assert.equal((await bridge('/budgets/2026-10','POST',{revision:0,total:'100000',categories:[{category_id:food,limit:'30000'}]})).status,200)
  assert.equal((await bridge('/overview/2026-10')).body.budget.total.remaining,'98350.00')
  checks.push('jpy_income_credit_card_repayment_budget_and_net_balance')
  sql("UPDATE book_profile SET currency='CNY' WHERE id=1;")
  try{assert.equal((await bridge('/overview/2026-10')).status,500)}finally{sql("UPDATE book_profile SET currency='JPY' WHERE id=1;")}
  checks.push('stored_currency_mismatch_fails_closed')
  const session=await new Promise((resolve,reject)=>{
    const body=JSON.stringify({token:env.MOBILE_TOKEN})
    const request=http.request({hostname:'127.0.0.1',port:10679,path:'/shortcut/api/session',method:'POST',headers:{Host:'example.invalid',Origin:'https://example.invalid','X-Forwarded-Proto':'https','Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},response=>{
      let text='';response.on('data',part=>text+=part);response.on('end',()=>resolve({status:response.statusCode,body:JSON.parse(text),cookie:response.headers['set-cookie']?.[0]}))
    });request.on('error',reject);request.end(body)
  })
  assert.equal(session.status,200);assert.match(session.cookie,/Secure/);assert.match(session.cookie,/shortcut_session_jpy=/)
  checks.push('simulated_https_reverse_proxy_preserves_origin_and_secure_cookie')
  const report={checked_at:new Date().toISOString(),state:'passed',currency:'JPY',fixture_only:true,real_remote_network_tested:false,checks}
  await writeFile(new URL('evidence/jpy-integration-tests.json',root),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2))
}finally{inhibitor.kill()}
