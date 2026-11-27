import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const run=promisify(execFile)
test('完整迁移文件通过实际 Wrangler 解析和本地 D1 执行',async()=>{
  const temporary=await mkdtemp(join(tmpdir(),'ea-d1-migration-'))
  try{
    const config=join(temporary,'wrangler.json')
    await writeFile(config,JSON.stringify({name:'ledger-migration-test',compatibility_date:'2026-07-30',d1_databases:[{binding:'DB',database_name:'migration-test',database_id:'00000000-0000-4000-8000-000000000001',migrations_dir:fileURLToPath(new URL('../migrations/',import.meta.url))}]}))
    const cli=fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url))
    const result=await run(process.execPath,[cli,'d1','migrations','apply','DB','--local','--persist-to',join(temporary,'state'),'--config',config],{timeout:30000,maxBuffer:1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:'false'}})
    assert.match(result.stdout,/0001\.sql/)
    const verified=await run(process.execPath,[cli,'d1','execute','DB','--local','--persist-to',join(temporary,'state'),'--config',config,'--command',"SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger'",'--json'],{timeout:30000,maxBuffer:1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:'false'}})
    assert.equal(JSON.parse(verified.stdout)[0].results[0].n,11)
  }finally{await rm(temporary,{recursive:true,force:true})}
})
