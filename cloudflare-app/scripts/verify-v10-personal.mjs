// Read-only migration acceptance against this release's fresh full backup.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
const root=new URL('../',import.meta.url),run=promisify(execFile)
const deployment=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));assert.equal(deployment.main,'src/worker.mjs');assert.equal(deployment.d1_databases[0].database_id,'00000000-0000-0000-0000-000000000000')
const baseline=JSON.parse(await readFile(new URL('../private/v10-predeploy-baseline.json',import.meta.url),'utf8'))
assert.equal(baseline.state,'passed_real_cloud_export_and_isolated_local_restore')
assert.equal(baseline.database_id,'00000000-0000-0000-0000-000000000000')
assert(Date.now()-Date.parse(baseline.checked_at)<6*60*60*1000,'需要本次发布前的新备份')
const base='https://example.invalid',calls=[]
const get=async path=>{
 const response=await fetch(base+path,{headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(20000)})
 assert.equal(response.status,200,path);calls.push(path);return response.json()
}
let health;const deadline=Date.now()+90000;let delay=1000;do{health=await get('/health');if(health.release==='v10-inline-flow-editors')break;await new Promise(resolve=>setTimeout(resolve,delay));delay=Math.min(delay*2,8000)}while(Date.now()<deadline);assert.equal(health.release,'v10-inline-flow-editors');assert.equal(health.stage,'personal')
const config=await fetch(base+'/config.js');assert.match(await config.text(),/"loginRequired":false/)
const options=await get('/api/quick/options?month=2026-10');assert(Array.isArray(options.expense_categories));assert(Array.isArray(options.income_categories));assert.equal(options.accounts,undefined)
for(const month of ['2026-10','2026-11','2026-12'])assert.equal((await get('/api/overview/'+month)).currency,'JPY')
await get('/api/annual-budgets/2026');await get('/api/assets?year=2026')
if(options.expense_categories.length)await get('/api/budget-projects/'+options.expense_categories[0].id+'?month=2026-10')
const tables=baseline.verified_tables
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
const onlyAnnual=[102,103,104,122]
for(const category of options.expense_categories)assert.equal(category.budgetPeriod,onlyAnnual.includes(category.id)?'year':'month')
const monthOverview=await get('/api/overview/2026-10');assert(!monthOverview.budget.categories.some(row=>onlyAnnual.includes(row.id)))
for(const id of onlyAnnual){const detail=await get('/api/budget-projects/'+id+'?month=2026-10');assert.equal(detail.period,'year');assert.equal(detail.month,null);assert.deepEqual(detail.months,[])}
const extra=await query("SELECT category_id,period FROM category_budget_policies ORDER BY category_id;\nSELECT name FROM d1_migrations ORDER BY id;\nSELECT name FROM sqlite_schema WHERE type='trigger';")
assert.deepEqual(extra[0].results,onlyAnnual.map(category_id=>({category_id,period:'year'})))
assert.deepEqual(extra[1].results.map(row=>row.name),['0001.sql','0002.sql','0003.sql','0004.sql','0005.sql','0006.sql'])
assert.equal(extra[2].results.length,11)
const report={checked_at:new Date().toISOString(),state:'passed_read_only_personal_v10_release',url:base,financial_writes:0,category_or_budget_writes:0,original_data_tables_unchanged:tables,database_schema_changed:false,annual_only_category_ids:onlyAnnual,budget_amount_writes:0,triggers:11,predeploy_backup:baseline.backup,checks:calls,browser_verified:false,physical_iphone_verified:false}
await writeFile(new URL('../../evidence/cloudflare-v10-personal-release.private.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify({state:report.state,read_only_calls:calls.length,original_data_tables_unchanged:tables.length,annual_only_projects:onlyAnnual.length,financial_writes:0}))
