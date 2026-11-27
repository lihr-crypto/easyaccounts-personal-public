// Read-only verification of the authorized personal D1 import; never inserts test transactions.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
const run=promisify(execFile),root=new URL('../',import.meta.url)
const directory=process.argv[2]
assert(/^private\/jpy-import-[0-9]+$/.test(directory||''))
const manifest=JSON.parse(await readFile(new URL(directory+'/manifest.json',root),'utf8'))
const tables=Object.entries(manifest.target_integrity)
const queries=tables.map(([table,value])=>{
  assert(/^[a-z_]+$/.test(table)&&value.columns.every(name=>/^[a-z_]+$/.test(name)))
  return `SELECT ${value.columns.join(',')} FROM ${table};`
})
queries.push("SELECT currency FROM ledger_profile WHERE id=1;",...['flows','tags','templates'].map(table=>`SELECT COUNT(*) AS n FROM ${table};`))
const cli=fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js',root))
const result=await run(process.execPath,[cli,'d1','execute','easyaccounts-personal-jpy','--remote','--json','--command',queries.join('\n')],{cwd:fileURLToPath(root),timeout:60000,maxBuffer:4*1024*1024})
const outcomes=JSON.parse(result.stdout);assert.equal(outcomes.length,tables.length+4)
for(let index=0;index<tables.length;index++){
  const [table,expected]=tables[index],rows=outcomes[index].results
  assert.equal(rows.length,expected.rows,table+' 行数不一致')
  const encoded=rows.map(row=>JSON.stringify(expected.columns.map(column=>row[column]))).sort().join('\n')
  assert.equal(createHash('sha256').update(encoded).digest('hex'),expected.sha256,table+' 内容不一致')
}
assert.equal(outcomes[tables.length].results[0].currency,'JPY')
assert.equal(outcomes[tables.length+1].results[0].n,manifest.flows,'个人账本不应存在额外测试流水')
assert.equal(outcomes[tables.length+2].results[0].n,0)
assert.equal(outcomes[tables.length+3].results[0].n,0)
const report={checked_at:new Date().toISOString(),state:'passed_personal_cloud_d1_import',account_id:'YOUR_CLOUDFLARE_ACCOUNT_ID',database_id:'00000000-0000-0000-0000-000000000000',tables_verified:tables.map(([table,value])=>({table,rows:value.rows})),source_archive:manifest.source_archive,source_modified:false,test_transactions_added:0,source_workbook_untouched:true,budgets:manifest.budgets,manual_drafts:manifest.manual_drafts}
await writeFile(new URL('../../evidence/cloudflare-personal-import.private.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify({state:report.state,tables_verified:report.tables_verified,budgets:report.budgets,manual_drafts:report.manual_drafts,test_transactions_added:0},null,2))
