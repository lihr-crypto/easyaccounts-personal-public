// Export only the named personal D1, restore into an isolated LOCAL D1, compare every user table.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir,rm,chmod} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
const root=new URL('../',import.meta.url),run=promisify(execFile)
const cli=fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js',root))
const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')
const directory=new URL('private/backup-'+stamp+'/',root),persist=new URL('restore/',directory),output=new URL('ledger.sql',directory)
await mkdir(directory,{recursive:true,mode:0o700})
const wrangler=async args=>(await run(process.execPath,[cli,...args],{cwd:fileURLToPath(root),timeout:120000,maxBuffer:8*1024*1024})).stdout
const query=async(command,local=false)=>JSON.parse(await wrangler(['d1','execute','easyaccounts-personal-jpy',...(local?['--local','--persist-to',fileURLToPath(persist)]:['--remote']),'--json','--command',command]))
const schemaQuery="SELECT type,name,sql FROM sqlite_schema WHERE type IN ('table','trigger','index') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type,name;"
try{
  const before=(await query(schemaQuery))[0].results
  const tables=before.filter(row=>row.type==='table').map(row=>row.name)
  assert(tables.includes('flows')&&tables.includes('users')&&tables.includes('budgets'))
  assert(tables.every(name=>/^[a-z_][a-z_0-9]*$/.test(name)))
  const commands=tables.map(table=>'SELECT * FROM '+table+';').join('\n')
  const original=await query(commands)
  await wrangler(['d1','export','easyaccounts-personal-jpy','--remote','--output',fileURLToPath(output)])
  await chmod(output,0o600)
  await wrangler(['d1','execute','easyaccounts-personal-jpy','--local','--persist-to',fileURLToPath(persist),'--file',fileURLToPath(output)])
  const restoredSchema=(await query(schemaQuery,true))[0].results
  const normalize=rows=>rows.map(row=>({...row,sql:row.sql?.replace(/\s+/g,' ').trim()}))
  assert.deepEqual(normalize(restoredSchema),normalize(before),'恢复后表、索引或触发器与源库不同')
  const restored=await query(commands,true),after=await query(commands)
  const digest=rows=>createHash('sha256').update(rows.map(row=>JSON.stringify(Object.keys(row).sort().map(key=>[key,row[key]]))).sort().join('\n')).digest('hex')
  const verified=tables.map((table,i)=>{
    const expected=digest(original[i].results)
    assert.equal(digest(after[i].results),expected,'导出期间云端数据变化，请重新备份：'+table)
    assert.equal(digest(restored[i].results),expected,'恢复内容不一致：'+table)
    return {table,rows:original[i].results.length,sha256:expected}
  })
  const report={checked_at:new Date().toISOString(),state:'passed_real_cloud_export_and_isolated_local_restore',database_id:'00000000-0000-0000-0000-000000000000',backup:fileURLToPath(output),backup_sha256:createHash('sha256').update(await readFile(output)).digest('hex'),verified_tables:verified,triggers:before.filter(row=>row.type==='trigger').length,remote_restore_performed:false,remote_data_modified:false}
  await writeFile(new URL('verification.json',directory),JSON.stringify(report,null,2)+'\n',{mode:0o600})
  await writeFile(new URL('../../evidence/cloudflare-backup-restore.private.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
  console.log(JSON.stringify({state:report.state,backup:report.backup,verified_tables:verified.map(({table,rows})=>({table,rows})),triggers:report.triggers},null,2))
}finally{await rm(persist,{recursive:true,force:true})}
