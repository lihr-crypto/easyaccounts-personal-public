import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {schemaSql,executableSchema} from './schema.mjs'
const root=new URL('../',import.meta.url)
const directory=process.argv[2]
assert(directory&&/^private\/jpy-import-[0-9]+$/.test(directory),'只验证本项目私有迁移目录')
const [schema,migration,manifestText,originalEnv]=await Promise.all([
  schemaSql(),readFile(new URL(directory+'/import.sql',root),'utf8'),readFile(new URL(directory+'/manifest.json',root),'utf8'),readFile(new URL('../../.env.jpy',import.meta.url),'utf8')
])
const manifest=JSON.parse(manifestText),original=Object.fromEntries(originalEnv.split('\n').filter(line=>line.includes('=')&&!line.startsWith('#')).map(line=>{const index=line.indexOf('=');return [line.slice(0,index),line.slice(index+1)]}))
assert.equal(createHash('sha256').update(migration).digest('hex'),manifest.import_sha256,'私有迁移 SQL 校验失败')
const bundled=await build({entryPoints:[fileURLToPath(new URL('src/worker.mjs',root))],bundle:true,write:false,format:'esm',platform:'browser'})
const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'verified-private-copy'}})
const normalize=sql=>sql.replace(/^\s*--[^\n]*/gm,'').replace(/CREATE TRIGGER[\s\S]*?^END;/gm,block=>block.replace(/\n/g,' '))
try{
  const db=await mf.getD1Database('DB')
  await db.exec(executableSchema(schema));await db.exec(normalize(migration))
  for(const [table,count] of [['accounts',manifest.accounts],['actions',manifest.actions],['categories',manifest.categories],['flows',manifest.flows],['budgets',manifest.budgets],['drafts',manifest.manual_drafts]])assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n,count)
  for(const [table,expected] of Object.entries(manifest.target_integrity)){
    assert(/^[a-z_]+$/.test(table)&&expected.columns.every(name=>/^[a-z_]+$/.test(name)))
    const rows=(await db.prepare(`SELECT ${expected.columns.join(',')} FROM ${table}`).all()).results
    const encoded=rows.map(row=>JSON.stringify(expected.columns.map(column=>row[column]))).sort().join('\n')
    assert.equal(createHash('sha256').update(encoded).digest('hex'),expected.sha256,table+' 内容不一致')
  }
  const response=await mf.dispatchFetch('http://private-copy.local/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:original.TRIAL_USERNAME,password:original.TRIAL_PASSWORD})})
  const login=await response.json();assert.equal(login.code,0,'复制后的登录失败')
  const monthChecks=[]
  for(const row of (await db.prepare('SELECT month,data FROM budgets ORDER BY month').all()).results){
    const expected=JSON.parse(row.data)
    const overview=await mf.dispatchFetch('http://private-copy.local/api/overview/'+row.month,{headers:{Authorization:login.data.token}})
    const data=await overview.json();assert.equal(data.code,0);assert.equal(data.currency,'JPY')
    assert.equal(data.budget.total.limit,expected.total)
    assert.deepEqual(data.budget.settings.categories,expected.categories)
    assert.deepEqual(data.budget.settings.allocations,expected.allocations)
    assert.equal(data.accounts.length,manifest.accounts)
    monthChecks.push({month:row.month,total:expected.total,category_projects:expected.categories.length,allocations:expected.allocations.length,planned_total:data.budget.allocation_plan.planned_total})
  }
  await assert.rejects(db.exec(normalize(migration)))
  const drafts=await mf.dispatchFetch('http://private-copy.local/api/drafts',{headers:{Authorization:login.data.token}})
  assert.equal((await drafts.json()).drafts.length,manifest.manual_drafts)
  const report={checked_at:new Date().toISOString(),state:'passed_local_d1_import',cloud_uploaded:false,source_modified:false,physical_iphone_verified:false,accounts:manifest.accounts,categories:manifest.categories,budgets:monthChecks,manual_drafts:manifest.manual_drafts,source_archive:manifest.source_archive,checks:['d1_schema_and_verified_sql_import','every_migrated_column_hash_matches_prepared_source','original_login_pbkdf2_preserved','whole_yen_accounts_and_budget_allocations','pending_manual_drafts_preserved_without_posting','nonempty_database_import_refused']}
  await writeFile(new URL('../../evidence/cloudflare-import-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
  console.log(JSON.stringify(report,null,2))
}finally{await mf.dispose()}
