// Browser fixture for upload/retry interaction. No real OCR, network model calls or ledger writes.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createBridge } from '../bridge/core.mjs'
import { ApiError } from '../bridge/errors.mjs'

const root = new URL('../', import.meta.url)
const owner = JSON.parse(await readFile(new URL('.qa/owner.json', root), 'utf8'))
if (!/^ea-shortcut-qa-[a-f0-9]{6}$/.test(owner.project) || owner.purpose !== 'generated integration test data only') throw new Error('Missing isolated QA ownership')
const env = Object.fromEntries((await readFile(new URL('.qa/.env', root), 'utf8')).trim().split('\n').map(line => line.split('=')))
const fixtures = new Map()
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
for (const name of ['a', 'b', 'c']) fixtures.set(hash(await readFile(new URL(`.qa/${name}.png`, root))), name)
const attempts = []
const bridge = createBridge({ token: env.MOBILE_TOKEN, api: { async request(path) {
  if (path === '/account/getAccount') return [{id:1,name:'虚拟现金',accountType:0}]
  if (path === '/type/getType') return [{id:11,tname:'餐饮',action:{id:16}}]
  if (path === '/action/getAction') return [{id:16,hname:'支出'}]
  throw new Error('Fixture does not allow ledger writes')
} }, historyRecognizer: async image => {
  const name = fixtures.get(hash(Buffer.from(image.slice(image.indexOf(',') + 1), 'base64')))
  if (!name) throw new ApiError(422, '此测试服务只接受生成的三张虚拟图片')
  attempts.push(name)
  if (name === 'b' && attempts.filter(value => value === 'b').length === 1) throw new ApiError(502, '虚拟识别服务临时错误，请重试')
  return {transactions:[{merchant:`虚拟识别 ${name}`,amount:'12.50',datetime:'2024-06-02',type:'expense',currency:'CNY'}]}
} })
const files = new Map([['/shortcut/history','history.html'],['/shortcut/history.js','history.js'],['/shortcut/recognition-queue.mjs','recognition-queue.mjs'],['/shortcut/style.css','style.css']])
const server = createServer(async (req,res) => {
  try {
    const path = new URL(req.url,'http://127.0.0.1:10679').pathname
    if (files.has(path) && req.method === 'GET') {
      const name = files.get(path), type = name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript'
      res.writeHead(200,{'Content-Type':`${type}; charset=utf-8`,'Cache-Control':'no-store'}); res.end(await readFile(new URL(`bridge/public/${name}`,root))); return
    }
    if (path === '/fixture-evidence' && req.method === 'GET') { res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify({fixture_only:true,attempts,model_calls:0,ledger_writes:0})); return }
    const chunks=[]; let size=0
    for await (const chunk of req) { size+=chunk.length; if(size>12*1024*1024){res.writeHead(413);res.end();return} chunks.push(chunk) }
    const url = `http://127.0.0.1:10679${req.url.replace(/^\/shortcut/, '')}`
    const response = await bridge.handle(new Request(url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})}))
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()))
  } catch { res.writeHead(500);res.end('Fixture error') }
})
server.listen(10679,'127.0.0.1',()=>console.log('Upload QA ready on isolated port 10679; simulated recognition only'))
process.on('SIGTERM',()=>server.close(()=>{bridge.close();process.exit(0)}))
