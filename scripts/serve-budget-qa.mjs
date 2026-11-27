// Generated data only; no connection to the live ledger or the uploaded budget photograph.
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {createBridge} from '../bridge/core.mjs'
const token='budget-qa-generated-token-1234567890'
let ledgerWrites=0
const api={async request(path){
  if(path==='/account/getAccount')return [{id:1,name:'QA现金',money:'100000',accountType:0}]
  if(path==='/action/getAction')return [{id:16,hname:'支出'}]
  if(path==='/type/getType')return [{id:10,tname:'QA日常组',action:{id:16},childrenTypes:[{id:12,tname:'QA较长餐饮分类用于验证窄屏选择',action:null}]},{id:20,tname:'QA出行组',action:{id:16},childrenTypes:[{id:11,tname:'QA出行',action:null}]},{id:30,tname:'QA旧分类',archive:true,action:{id:16}}]
  if(path==='/personal/overview/2026-10')return {month:'2026-10',currency:'JPY',spent:'10000.00',income:'250000.00',surplus:'240000.00',assets:'100000.00',liabilities:'0.00',net_balance:'100000.00',exempt_amount:'0.00',legacy_net_asset:'100000.00',accounts:[{id:1,name:'QA现金',balance:'100000.00',account_type:0}],categories:[{id:12,name:'QA餐饮',spent:'10000.00',count:1}],counted_transactions:1,excluded_transactions:0}
  ledgerWrites++;throw new Error('Fixture rejects every ledger write')
}}
const bridge=createBridge({token,api,baseCurrency:'JPY'})
await bridge.handle(new Request('http://127.0.0.1:10679/api/budgets/2026-10',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({revision:0,total:'120000',categories:[{category_id:11,limit:'80000',note:'QA累计用途'},{category_id:12,limit:'40000'}],allocations:[{name:'QA投资计划',kind:'investment',amount:'25000'},{name:'QA储蓄计划',kind:'savings',amount:'15000'}],source_note:'隔离测试生成数据'})}))
const assets=new Map([['/shortcut/home',['home.html','text/html']],['/shortcut/home.js',['home.js','text/javascript']],['/shortcut/style.css',['style.css','text/css']],['/shortcut/currency-ui.mjs',['currency-ui.mjs','text/javascript']]])
assets.set('/shortcut/category-choices.mjs',['category-choices.mjs','text/javascript'])
const server=createServer(async(req,res)=>{
  try{
    if(req.method==='GET'&&req.url==='/qa/evidence'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({fixture_only:true,ledger_writes:ledgerWrites}));return}
    if(req.method==='GET'&&assets.has(req.url)){
      const [file,type]=assets.get(req.url);res.setHeader('Content-Type',type+'; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(await readFile(new URL('../bridge/public/'+file,import.meta.url)));return
    }
    const chunks=[];for await(const part of req)chunks.push(part)
    const response=await bridge.handle(new Request('http://'+req.headers.host+req.url.replace('/shortcut',''),{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})}))
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()))
  }catch{res.writeHead(500);res.end('Fixture failure')}
})
server.listen(10679,'127.0.0.1',()=>console.log('Generated budget QA listening on 10679'))
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(()=>{bridge.close();process.exit(0)}))
