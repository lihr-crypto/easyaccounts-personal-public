import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
const base=process.argv[2]
if(!/^https:\/\/easyaccounts-personal-jpy(?:-qa)?\.[a-z0-9-]+\.workers\.dev$/.test(base||''))throw new Error('只检查本项目已创建的云端入口')
const local=await readFile(new URL('../web/dist/mobile.html',import.meta.url))
const sha=value=>createHash('sha256').update(value).digest('hex')
const expected=sha(local),deadline=Date.now()+180000
let delay=2000
while(Date.now()<deadline){
  try{
    const response=await fetch(base+'/',{redirect:'manual',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(15000)})
    if(response.status===200&&sha(await response.text())===expected){console.log('云端 HTML 与本次构建一致：'+base);process.exit(0)}
  }catch{}
  await new Promise(resolve=>setTimeout(resolve,delay));delay=Math.min(delay*2,30000)
}
throw new Error('云端尚未返回本次构建，不将旧版本视为通过')
