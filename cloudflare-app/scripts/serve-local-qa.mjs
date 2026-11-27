// Generated, disposable data only. No source ledger is read or modified.
import {createServer} from 'node:http'
import {readFile,stat} from 'node:fs/promises'
import {resolve,extname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {schemaSql,executableSchema} from './schema.mjs'
const root=new URL('../',import.meta.url),dist=resolve(fileURLToPath(new URL('web/dist/',root)))
const flowFixtures=process.argv.includes('--flow-fixtures')
const bundled=await build({entryPoints:[fileURLToPath(new URL('src/worker.mjs',root))],bundle:true,write:false,format:'esm',platform:'browser'})
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'}
const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'generated-ui-qa'},bindings:{SETUP_TOKEN:'generated-qa-setup-token',...(flowFixtures?{AUTH_MODE:'none'}:{})},serviceBindings:{ASSETS:async request=>{
  const url=new URL(request.url),target=resolve(dist,'.'+decodeURIComponent(url.pathname))
  if(!target.startsWith(dist+'/'))return new Response('Forbidden',{status:403})
  try{if(!(await stat(target)).isFile())return new Response('Not found',{status:404});return new Response(await readFile(target),{headers:{'Content-Type':types[extname(target)]||'application/octet-stream'}})}catch{return new Response('Not found',{status:404})}
}}})
const db=await mf.getD1Database('DB')
const normalize=sql=>sql.replace(/^\s*--[^\n]*/gm,'').replace(/CREATE TRIGGER[\s\S]*?^END;/gm,block=>block.replace(/\n/g,' '))
await db.exec(executableSchema(await schemaSql()))
let qaHeaders={'Content-Type':'application/json'}
if(!flowFixtures){
  const registration=await mf.dispatchFetch('http://127.0.0.1:10690/api/auth/register',{method:'POST',headers:qaHeaders,body:JSON.stringify({username:'qauser',password:'qa-password-local-only',setupToken:'generated-qa-setup-token'})})
  const login=await registration.json();if(login.code!==0)throw new Error('QA initialization failed')
  qaHeaders={...qaHeaders,Authorization:login.data.token}
}
await db.exec("INSERT INTO accounts(id,name,money,account_type) VALUES(1,'QA日元现金',10000,0),(2,'QA日元银行',200000,0),(3,'QA日元信用卡',-20000,1);\nINSERT INTO actions(id,name,handle) VALUES(15,'收入',0),(16,'支出',1),(17,'还款',2);\nINSERT INTO categories(id,name,action_id,parent) VALUES(10,'日常生活',16,-1),(11,'买菜 / 外食 / 日用品',NULL,10),(12,'工资',15,-1),(13,'还款',17,-1);")
await mf.dispatchFetch('http://127.0.0.1:10690/api/budgets/2026-10',{method:'POST',headers:qaHeaders,body:JSON.stringify({revision:0,total:'190000',categories:[{category_id:11,limit:'29000'}],allocations:[{name:'NISA',kind:'investment',amount:'30000'},{name:'基本储蓄',kind:'savings',amount:'30000'}]})})
if(flowFixtures){
  // Optional no-login Flow acceptance fixture. All writes stay in this in-memory D1.
  await db.exec("UPDATE categories SET name='买菜 / 外食 / 日用品 / 理发 / 家庭生活日常用品' WHERE id=11;\nINSERT INTO categories(id,name,action_id,parent) VALUES(14,'历史兴趣 / 课程 / 活动',16,-1),(15,'交通',16,-1),(16,'历史奖金',15,-1),(17,'暂无流水的分类',16,-1);")
  const call=async(path,method,body)=>{
    const response=await mf.dispatchFetch('http://127.0.0.1:10690/api'+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const result=await response.json()
    if(response.status!==200)throw new Error('Generated flow fixture failed: '+JSON.stringify(result))
  }
  for(const [index,[typeId,fDate,money,direction,note]] of [
    [12,'2026-10-19','100000','income','生成数据：工资'],
    [11,'2026-10-19','650','expense','生成数据：同日支出'],
    [14,'2026-10-18','240','expense','生成数据：归档分类'],
    [11,'2026-10-18','400','expense','生成数据：日用品'],
    [15,'2026-10-01','200','expense','生成数据：交通'],
    [11,'2026-09-30','70','expense','生成数据：上月'],
    [11,'2026-11-01','90','expense','生成数据：下月'],
    [11,'2026-01-01','80','expense','生成数据：年初'],
    [16,'2026-10-18','500','income','生成数据：历史奖金'],
    ...Array.from({length:10},(_,index)=>[11,'2026-10-'+String(index+2).padStart(2,'0'),String(index+10),'expense','生成数据：滚动位置 '+index]),
  ].entries())await call('/quick/flows','POST',{requestId:'flow-ui-fixture-'+index,typeId,fDate,money,direction,note})
  await call('/quick/categories/14','DELETE',{revision:0})
  await call('/quick/categories/16','DELETE',{revision:0})
}
const server=createServer(async(incoming,outgoing)=>{
  try{
    const chunks=[];for await(const chunk of incoming)chunks.push(chunk)
    const response=await mf.dispatchFetch('http://'+incoming.headers.host+incoming.url,{method:incoming.method,headers:incoming.headers,...(['GET','HEAD'].includes(incoming.method)?{}:{body:Buffer.concat(chunks)})})
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));outgoing.end(Buffer.from(await response.arrayBuffer()))
  }catch(error){console.error('Local QA server failure:',error.message);outgoing.writeHead(500);outgoing.end('Local QA server error')}
})
server.listen(10690,'127.0.0.1',()=>console.log(JSON.stringify({url:'http://127.0.0.1:10690/',username:'qauser',password:'qa-password-local-only',generated_data:true,source_modified:false})))
let closing=false
async function close(){if(closing)return;closing=true;await new Promise(resolve=>server.close(resolve));await mf.dispose();process.exit(0)}
process.on('SIGTERM',close);process.on('SIGINT',close)
