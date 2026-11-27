// Read-only release acceptance. A fresh pre-migration backup is mandatory.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
const root=new URL('../',import.meta.url),run=promisify(execFile)
const baseline=JSON.parse(await readFile(process.argv[2]||new URL('../private/v5-predeploy-baseline.json',import.meta.url),'utf8'))
assert.equal(baseline.state,'passed_real_cloud_export_and_isolated_local_restore')
assert.equal(baseline.database_id,'00000000-0000-0000-0000-000000000000')
assert(Date.now()-Date.parse(baseline.checked_at)<6*60*60*1000,'请先生成本次发布前备份')
const base='https://example.invalid',calls=[]
async function get(path){
  const response=await fetch(base+path,{headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(20000)})
  assert.equal(response.status,200,path);calls.push(path);return response.json()
}
const health=await get('/health');assert.equal(health.release,'v5-projects');assert.equal(health.stage,'personal')
const config=await fetch(base+'/config.js');assert.match(await config.text(),/"loginRequired":false/)
const options=await get('/api/quick/options?month=2026-10')
assert.equal(options.expense_categories.length,12);assert.equal(options.accounts,undefined)
for(const month of ['2026-10','2026-11','2026-12'])assert.equal((await get('/api/overview/'+month)).currency,'JPY')
const annual=await get('/api/annual-budgets/2026')
assert.equal(annual.configured_count,0);assert.equal(annual.complete,false);assert.equal(annual.total.limit,null)
const assets=await get('/api/assets?year=2026');assert.deepEqual(assets.snapshots,[])
for(const category of options.expense_categories)await get('/api/budget-projects/'+category.id+'?month=2026-10')
const tables=baseline.verified_tables.filter(row=>row.table!=='d1_migrations')
assert(tables.every(({table})=>/^[a-z_][a-z_0-9]*$/.test(table)))
const cli=fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js',root))
const query=async command=>JSON.parse((await run(process.execPath,[cli,'d1','execute','easyaccounts-personal-jpy','--remote','--json','--command',command],{cwd:fileURLToPath(root),timeout:60000,maxBuffer:8*1024*1024})).stdout)
const results=await query(tables.map(({table})=>'SELECT * FROM '+table+';').join('\n'))
for(let index=0;index<tables.length;index++){
  const expected=tables[index],rows=results[index].results
  const digest=createHash('sha256').update(rows.map(row=>JSON.stringify(Object.keys(row).sort().map(key=>[key,row[key]]))).sort().join('\n')).digest('hex')
  assert.equal(rows.length,expected.rows,expected.table+' 行数变化，请核对并发使用')
  assert.equal(digest,expected.sha256,expected.table+' 与备份不同，请核对并发使用')
}
const added=['annual_budgets','category_preferences','asset_snapshots']
const extra=await query(added.map(name=>'SELECT COUNT(*) AS count FROM '+name+';').join('\n')+"\nSELECT name FROM d1_migrations ORDER BY id;\nSELECT name FROM sqlite_schema WHERE type='trigger';")
added.forEach((name,index)=>assert.equal(extra[index].results[0].count,0,name+' 不得写入示例数据'))
assert.deepEqual(extra[3].results.map(row=>row.name),['0001.sql','0002.sql','0003.sql','0004.sql'])
assert.equal(extra[4].results.length,11)
const report={checked_at:new Date().toISOString(),state:'passed_read_only_personal_v5_release',url:base,release:'v5-projects',financial_writes:0,original_data_tables_unchanged:tables,expected_schema_migrations:['0003.sql','0004.sql'],new_tables_empty:added,triggers:11,annual_limits_invented:false,asset_history_invented:false,predeploy_backup:baseline.backup,checks:calls,browser_verified:false,physical_iphone_verified:false}
await writeFile(new URL('../../evidence/cloudflare-v5-personal-release.private.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify({state:report.state,read_only_calls:calls.length,original_data_tables_unchanged:tables.length,new_empty_tables:added.length,financial_writes:0},null,2))
