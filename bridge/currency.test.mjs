import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {storedMoney} from './currency.mjs'
import {currencyDisplay} from './public/currency-ui.mjs'
import {createBudgetStore} from './budgets.mjs'
import {createBridge} from './core.mjs'
const token='jpy-test-connection-token-1234567890'
function fixture(t,config={}){
  const rows=new Map(),api={async request(path,options){
    if(path==='/account/getAccount')return [{id:1,name:'现金'},{id:2,name:'信用卡',accountType:1}]
    if(path==='/type/getType')return [{id:11,tname:'餐饮',action:{id:16}},{id:12,tname:'工资',action:{id:15}},{id:13,tname:'还款',action:{id:17}}]
    if(path==='/action/getAction')return [{id:15,hname:'收入'},{id:16,hname:'支出'},{id:17,hname:'内部转账'}]
    if(path==='/flow/addExternalFlow'){
      const key=options.payload.requestId,old=rows.get(key);if(old)return {flowId:old.id,duplicate:true,deleted:false}
      rows.set(key,{id:rows.size+1,...options.payload.flow});return {flowId:rows.size,duplicate:false,deleted:false}
    }
    throw new Error('Unexpected API')
  }}
  const bridge=createBridge({token,api,baseCurrency:'JPY',...config});t.after(()=>bridge.close())
  return {bridge,rows}
}
async function call(bridge,path,method='GET',body,headers={Authorization:`Bearer ${token}`}){
  const response=await bridge.handle(new Request('http://book.local/api'+path,{method,headers:{'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})}))
  return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')}
}
const payload=id=>({draft_id:id,confirmed:true,merchant:'便利店',amount:'650',currency:'JPY',date:'2026-10-14',type:'expense',account_id:1,category_id:11,note:''})
test('日元按原始单位存储整额，不做货币转换或小数四舍五入',()=>{
  assert.equal(storedMoney('1234','JPY'),'1234.00');assert.equal(storedMoney('1234.00','JPY'),'1234.00')
  for(const value of ['1.50','0.01','2.999'])assert.throws(()=>storedMoney(value,'JPY'))
  assert.equal(storedMoney('12.50','CNY'),'12.50')
  assert.equal(currencyDisplay({currency:'JPY'}).format('1234.00'),'1,234')
})
test('日元预算拒绝小数，剩余预算按整日元计算',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const store=createBudgetStore(db,Date.now,'JPY')
  assert.throws(()=>store.save('2026-10',{revision:0,total:'1000.50',categories:[]},[]))
  store.save('2026-10',{revision:0,total:'10000',categories:[]},[])
  assert.equal(store.summary({month:'2026-10',spent:'650.00',categories:[]}).total.remaining,'9350.00')
})
test('手工日元草稿为空白且不入账，确认后保留650日元，重试不会重复',async t=>{
  const {bridge,rows}=fixture(t),draft=await call(bridge,'/drafts/manual','POST',{})
  assert.equal(draft.body.currency,'JPY');assert.equal(draft.body.merchant,'');assert.equal(draft.body.manual,true);assert.equal(rows.size,0)
  const id=draft.body.draft_id
  assert.equal((await call(bridge,'/transactions','POST',{...payload(id),amount:'650.5'})).status,400)
  assert.equal((await call(bridge,'/transactions','POST',{...payload(id),currency:'CNY'})).status,400)
  assert.equal((await call(bridge,'/transactions','POST',payload(id))).status,200)
  assert.equal(rows.get(id).money,'650.00')
  assert.equal((await call(bridge,'/transactions','POST',{draft_id:id,confirmed:true,retry:true})).body.duplicate,true)
  assert.equal(rows.size,1)
})
test('人民币截图在日元账本中必须明确换算，日元示例不会要求换成人民币',async t=>{
  const {bridge}=fixture(t,{recognizer:async()=>({merchant:'中国商户',amount:'10',currency:'CNY',type:'expense',datetime:'2026-10-14'})})
  const draft=await call(bridge,'/recognize','POST',{image:'aGVsbG8='})
  assert.equal((await call(bridge,'/transactions','POST',payload(draft.body.draft_id))).status,400)
  assert.equal((await call(bridge,'/transactions','POST',{...payload(draft.body.draft_id),converted:true})).status,200)
  const demo=await call(bridge,'/recognize','POST',{demo:true});assert.equal(demo.body.currency,'JPY');assert.equal(demo.body.amount,'450')
})
test('已存在的人民币草稿和预算不能通过配置改成日元',()=>{
  const directory=mkdtempSync(join(tmpdir(),'book-currency-')),file=join(directory,'book.sqlite')
  const api={request:async()=>[]}
  const first=createBridge({token,api,dbPath:file});first.close()
  assert.throws(()=>createBridge({token,api,dbPath:file,baseCurrency:'JPY'}),/币种/)
  rmSync(directory,{recursive:true,force:true})
})
test('同一主机下日元和人民币会话使用不同Cookie名称',async t=>{
  const {bridge}=fixture(t)
  const session=await call(bridge,'/session','POST',{token},{})
  assert.match(session.cookie,/^shortcut_session_jpy=/)
  assert.equal((await call(bridge,'/options','GET',null,{Cookie:session.cookie.split(';')[0]})).body.currency,'JPY')
})
