// Initialize only a new JPY ledger: zero balances, useful categories, no sample transactions.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile,writeFile,chmod} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {createEasyAccountsClient} from '../bridge/easyaccounts.mjs'
const root=new URL('../',import.meta.url)
const env=Object.fromEntries((await readFile(new URL('.env.jpy',root),'utf8')).split('\n').filter(line=>line&&!line.startsWith('#')).map(line=>{const i=line.indexOf('=');return[line.slice(0,i),line.slice(i+1)]}))
assert.equal(env.BOOK_CURRENCY,'JPY');assert.equal(env.DATA_DIR,'./data-jpy');assert.equal(env.TRIAL_PORT,'10670')
const base='http://127.0.0.1:10670'
let ready=false
for(let attempt=0;attempt<150;attempt++) {
  try {
    const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:env.TRIAL_USERNAME,password:createHash('md5').update(env.TRIAL_PASSWORD).digest('hex')}),signal:AbortSignal.timeout(5000)})
    const body=await response.json()
    if(body.code===418) {
      const registration=await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:env.TRIAL_USERNAME,password:createHash('md5').update(env.TRIAL_PASSWORD).digest('hex')}),signal:AbortSignal.timeout(5000)})
      if((await registration.json()).code!==0)throw new Error('初次账号配置未成功')
    } else if(body.code===0){ready=true;break}
  }catch{}
  await new Promise(resolve=>setTimeout(resolve,2000))
}
if(!ready)throw new Error('日元账本尚未就绪；未创建任何示例流水')
const api=createEasyAccountsClient({baseUrl:base+'/api',username:env.TRIAL_USERNAME,password:env.TRIAL_PASSWORD})
function totalTransactions() {
  return Number(execFileSync('/usr/bin/python3',['-c','import sys;sys.path.insert(0,"scripts");from backup_common import sql;print(sql("easyaccounts-jpy-db-1","SELECT COUNT(*) FROM flow;"))'],{cwd:root.pathname,encoding:'utf8'}).trim())
}
const bridge=async path=>{
  const r=await fetch(base+'/shortcut/api'+path,{headers:{Authorization:'Bearer '+env.MOBILE_TOKEN},signal:AbortSignal.timeout(30000)})
  const data=await r.json();if(!r.ok||!data.ok)throw new Error('日元账本检查未通过');return data
}
const initial=await bridge('/overview/'+new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,7))
assert.equal(initial.currency,'JPY')
const accounts=await api.request('/account/getAccount')
const existingChoices=await bridge('/options')
// Defaults belong only to a wholly new ledger; rerunning startup must preserve user-organized categories.
if(totalTransactions()===0&&accounts.length===0&&existingChoices.categories.length===0) {
  await api.request('/system/config/auth',{method:'PUT',payload:{loginEnable:true,singleLogin:false,tokenExpiredMinutes:1440}})
  for(const [name,accountType] of [['日元现金',0],['日元银行',0],['日元信用卡',1]]) {
    if(!accounts.some(row=>row.name===name))await api.request('/account/addAccount',{method:'POST',payload:{name,money:'0',exemptMoney:'0',accountType,note:'请按实际余额设置期初金额',card:''}})
  }
  const opts=await bridge('/options')
  for(const [tname,actionId] of [['餐饮',16],['交通',16],['日用品',16],['居住',16],['娱乐',16],['其他支出',16],['工资',15],['其他收入',15],['账户转账 / 信用卡还款',17]]) {
    if(!opts.categories.some(row=>row.name===tname&&row.actionId===actionId))await api.request('/type/addType',{method:'POST',payload:{tname,actionId,parent:-1,archive:false,analysisDisable:false}})
  }
}
let ip=''
try{ip=execFileSync('/usr/sbin/ipconfig',['getifaddr','en0'],{encoding:'utf8'}).trim()}catch{}
const lan=ip?`http://${ip}:10670/`:'请使用 Mac 当前局域网地址和端口 10670'
const access=`# 日元账本私有访问说明\n\nMac：${base}/\n\niPhone 同局域网：${lan}\n\n首页连接码：${env.MOBILE_TOKEN}\n\n原账本账户管理登录：${env.TRIAL_USERNAME}\n\n登录密码：${env.TRIAL_PASSWORD}\n\n金额按整日元记录。初始账户余额均为 0；在“管理账户”中填写实际期初余额后再记账或迁移。没有预填预算和示例流水。\n\n跨 Wi-Fi：运行 scripts/configure-private-remote.sh，在 Mac 和 iPhone 登录同一个个人 Tailscale 账号。配置后会在此追加私人 HTTPS 地址。Mac 需保持运行。\n\n截图识别：当前未配置真实识别服务；截图只生成待核对草稿，确认后才保存。\n\n人民币旧账本保留在 10669，与日元账本的数据和连接码分开。\n`
const accessPath=new URL('evidence/jpy-access.md',root)
let existing='';try{existing=await readFile(accessPath,'utf8')}catch{}
if(!existing.includes('## 私人远程入口')){await writeFile(accessPath,access);await chmod(accessPath,0o600)}
const final=await bridge('/overview/'+new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,7))
await writeFile(new URL('evidence/jpy-runtime.json',root),JSON.stringify({checked_at:new Date().toISOString(),currency:final.currency,account_count:final.accounts.length,transaction_count:totalTransactions(),net_balance:final.net_balance,screenshot_recognition_configured:false,remote_configured:false},null,2)+'\n')
console.log('日元账本已可访问：'+base+'/；访问凭据保存在私有 evidence/jpy-access.md；未添加示例流水。')
