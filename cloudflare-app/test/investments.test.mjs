import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Miniflare} from 'miniflare'
import {fileURLToPath} from 'node:url'
import {schemaSql,executableSchema} from '../scripts/schema.mjs'
import {summariseInvestments,emptySettings,normaliseSettings} from '../src/investments.mjs'
import {validateBackup} from '../src/backups.mjs'

const bundled=await build({entryPoints:[fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser'})
// All figures are made up for the tests. Ledger net assets: 1,000,000 + (300,000 - 100,000) - 50,000 = 1,150,000.
async function fixture(t){
 const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-07-30',d1Databases:{DB:'invest-test'},bindings:{AUTH_MODE:'none'}})
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB');await db.exec(executableSchema(await schemaSql()))
 await db.exec("INSERT INTO accounts(id,name,money,exempt_money,account_type) VALUES(1,'bank',1000000,0,0),(2,'card',-50000,0,1),(3,'deposit',300000,100000,0);")
 const call=async(path,method='GET',body)=>{const r=await mf.dispatchFetch('https://invest.local/api'+path,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,body:await r.json()}}
 return {db,call}
}
const rules={monthly_fixed_expense:'150000',annual_expense:'1800000',target_multiple:25,cash_floor_months:6,cash_goal_months:12,country_limit_pct:70,employer_limit_pct:10,leverage_limit_pct:5}
const holding=(name,category,region,cost,market_value,extra={})=>({name,category,region,cost:String(cost),market_value:market_value===null?null:String(market_value),principal_in_ledger:category.startsWith('nisa_'),...extra})
const sample=[
 holding('全世界基金','nisa_tsumitate','global',150000,152400),
 holding('员工持股','employee_stock','japan',120000,124000),
 holding('美国指数','nisa_tsumitate','us',50000,51300),
 holding('积分运用','point_invest','us',29000,24100,{leveraged:true}),
]
async function seed(call){
 assert.equal((await call('/investments/settings','PUT',{revision:0,...rules})).status,200)
 for(const body of sample)assert.equal((await call('/investments/holdings','POST',body)).status,200)
 return (await call('/investments')).body
}

test('没有持仓和规则时全部显示为空，不出现 NaN 或越线',async t=>{
 const {call}=await fixture(t),{status,body}=await call('/investments')
 assert.equal(status,200);assert.equal(body.settings.revision,0);assert.equal(body.settings.country_limit_pct,null)
 assert.equal(body.totals.market_value,'0.00');assert.equal(body.totals.gain_pct,null);assert.equal(body.totals.total_net_assets,'1150000.00')
 assert.deepEqual(Object.values(body.rules).map(row=>row.status),['empty','empty','unset'])
 assert.equal(body.breaches,0);assert.equal(body.cash.status,'unset');assert.equal(body.cash.months,null);assert.equal(body.goal.status,'unset')
 assert.equal(JSON.stringify(body).includes('NaN'),false);assert.deepEqual(body.holdings,[])
})

test('规则保存校验数值与版本，拒绝未知字段',async t=>{
 const {call}=await fixture(t)
 for(const bad of [{...rules,country_limit_pct:0},{...rules,cash_goal_months:3},{...rules,monthly_fixed_expense:'-1'},{...rules,target_multiple:2.5},{...rules,extra:1}])assert.equal((await call('/investments/settings','PUT',{revision:0,...bad})).status,400)
 const saved=await call('/investments/settings','PUT',{revision:0,...rules})
 assert.equal(saved.status,200);assert.equal(saved.body.settings.revision,1);assert.equal(saved.body.settings.monthly_fixed_expense,150000)
 assert.equal((await call('/investments/settings','PUT',{revision:0,...rules})).status,409)
 const race=await Promise.all([call('/investments/settings','PUT',{revision:1,...rules,target_multiple:30}),call('/investments/settings','PUT',{revision:1,...rules,target_multiple:40})])
 assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
 assert.equal((await call('/investments/settings','PUT',{revision:9,...rules})).status,409);assert.equal((await call('/investments/settings','PUT',{...rules})).status,400)
 const cleared=await call('/investments/settings','PUT',{revision:2,monthly_fixed_expense:null})
 assert.equal(cleared.body.settings.revision,3);assert.equal(cleared.body.settings.country_limit_pct,null);assert.equal(cleared.body.cash.status,'unset')
})

test('总净资产不重复计本金，现金防线和三条纪律线按公式计算',async t=>{
 const {call}=await fixture(t),body=await seed(call)
 assert.equal(body.totals.market_value,'351800.00');assert.equal(body.totals.cost,'349000.00');assert.equal(body.totals.gain,'2800.00');assert.equal(body.totals.gain_pct,0.8)
 assert.equal(body.totals.ledger_net_assets,'1150000.00');assert.equal(body.totals.counted_principal,'200000.00')
 // 1,150,000 - 200,000 principal already inside balances + 351,800 market value.
 assert.equal(body.totals.total_net_assets,'1301800.00')
 // Cash: positive balances less exempt (1,000,000 + 200,000) less the 200,000 already invested; debt is shown, not deducted.
 assert.equal(body.cash.amount,'1000000.00');assert.equal(body.cash.liabilities,'50000.00');assert.equal(body.cash.months,6.6)
 assert.equal(body.cash.shortfall_to_goal,'800000.00');assert.equal(body.cash.status,'ok')
 assert.equal(Number(body.cash.amount)-Number(body.cash.liabilities)+Number(body.totals.counted_principal),Number(body.totals.ledger_net_assets))
 // Japan (employee stock) is the largest single country; the global fund belongs to no country.
 assert.deepEqual(body.rules.country,{value_pct:35.2,limit_pct:70,status:'ok',region:'japan'})
 assert.deepEqual(body.rules.employer,{value_pct:35.2,limit_pct:10,status:'breach'})
 assert.deepEqual(body.rules.leverage,{value_pct:1.9,limit_pct:5,status:'ok'})
 assert.equal(body.breaches,1);assert.equal(body.goal.target,'45000000.00');assert.equal(body.goal.progress_pct,0.8)
 assert.deepEqual(body.holdings.map(row=>row.share_pct),[43.3,35.2,14.6,6.9])
})

test('转入转出不影响口径：账户余额变化只改变账本净资产一侧',async t=>{
 const {call,db}=await fixture(t);await seed(call)
 await db.prepare('UPDATE accounts SET money=money-100000 WHERE id=1').run()
 let body=(await call('/investments')).body
 assert.equal(body.totals.total_net_assets,'1201800.00');assert.equal(body.cash.amount,'900000.00')
 await db.prepare('UPDATE accounts SET money=money+100000 WHERE id=1').run()
 body=(await call('/investments')).body
 assert.equal(body.totals.total_net_assets,'1301800.00');assert.equal(body.cash.amount,'1000000.00')
})

test('持仓需要明确本金归属，未更新市值按成本计，同日市值覆盖',async t=>{
 const {call,db}=await fixture(t)
 const {principal_in_ledger,...missing}=holding('基金','nisa_growth','japan',10000,null)
 assert.equal((await call('/investments/holdings','POST',missing)).status,400)
 for(const bad of [{category:'crypto'},{region:'mars'},{cost:'10.5'},{units:'abc'},{name:''}])assert.equal((await call('/investments/holdings','POST',{...holding('基金','nisa_growth','japan',10000,null),...bad})).status,400)
 const created=await call('/investments/holdings','POST',{...holding('基金','nisa_growth','japan',10000,null),units:'12.345'})
 assert.equal(created.status,200);const id=created.body.holding_id,row=created.body.holdings[0]
 assert.equal(row.valued,false);assert.equal(row.market_value,'10000.00');assert.equal(row.principal_in_ledger,true);assert.equal(row.units,'12.345')
 assert.equal((await call(`/investments/holdings/${id}/valuation`,'PUT',{market_value:'11000'})).status,200)
 const again=await call(`/investments/holdings/${id}/valuation`,'PUT',{market_value:'12000'})
 assert.equal(again.body.holdings[0].market_value,'12000.00');assert.equal(again.body.holdings[0].valued,true)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM holding_valuations').first()).n,1)
 assert.equal((await call(`/investments/holdings/${id}/valuation`,'PUT',{market_value:'1',day:'2099-01-01'})).status,400)
 assert.equal((await call('/investments/holdings/999/valuation','PUT',{market_value:'1'})).status,404)
 assert.equal((await call(`/investments/holdings/${id}`,'PUT',{...holding('基金','nisa_growth','japan',10000,null),revision:9})).status,409)
 const archived=await call(`/investments/holdings/${id}`,'PUT',{...holding('基金','nisa_growth','japan',10000,null),revision:1,archived:true})
 assert.equal(archived.status,200);assert.equal(archived.body.holdings.length,0);assert.equal(archived.body.archived_holdings.length,1)
 assert.equal(archived.body.totals.counted_principal,'0.00');assert.equal(archived.body.totals.total_net_assets,'1150000.00')
 assert.equal((await call(`/investments/holdings/${id}/valuation`,'PUT',{market_value:'1'})).status,404)
})

test('分母为零或为负时比例显示为空，不判越线',()=>{
 const settings={...emptySettings(),...normaliseSettings({leverage_limit_pct:5,country_limit_pct:70,monthly_fixed_expense:'100000',cash_floor_months:6})}
 const row={category:'point_invest',region:'us',leveraged:1,cost:1000,market_value:1000,principal_in_ledger:0,archived:0}
 const negative=summariseInvestments([{money:-500000,exempt_money:0}],[row],settings)
 assert.equal(negative.rules.leverage.status,'empty');assert.equal(negative.rules.leverage.value_pct,null)
 assert.equal(negative.cash.months,0);assert.equal(negative.cash.status,'below_floor')
 const overdrawn=summariseInvestments([{money:1000,exempt_money:0}],[{...row,principal_in_ledger:1,cost:5000}],settings)
 assert.equal(overdrawn.cash.status,'negative');assert.equal(overdrawn.cash.months,0)
 const empty=summariseInvestments([{money:1000,exempt_money:0}],[{...row,archived:1}],settings)
 assert.equal(empty.rules.country.status,'empty');assert.equal(empty.totals.count,0)
})

test('备份往返保留投资数据，旧版备份按无投资数据处理并提示',async t=>{
 const {call,db}=await fixture(t);await seed(call)
 const exported=(await call('/backups/export')).body
 assert.equal(exported.backup.version,4);assert.equal(exported.backup.data.holdings.length,4);assert.equal(exported.backup.data.holding_valuations.length,4);assert.equal(exported.backup.data.invest_settings.length,1)
 const before=(await call('/investments')).body
 await call(`/investments/holdings/${before.holdings[0].id}`,'PUT',{...sample[0],market_value:undefined,cost:'999',revision:before.holdings[0].revision})
 await call('/investments/holdings','POST',holding('多余','other','other',1,null))
 await call('/investments/settings','PUT',{revision:1})
 const preview=(await call('/backups/preview','POST',{backup:exported.backup})).body
 const restored=await call('/backups/restore','POST',{confirmed:true,requestId:'invest-restore-0001',backup:exported.backup,backupHash:preview.backupHash,expectedSnapshot:preview.snapshot})
 assert.equal(restored.status,200,JSON.stringify(restored.body))
 const after=(await call('/investments')).body
 assert.deepEqual(after.holdings,before.holdings);assert.deepEqual(after.totals,before.totals);assert.deepEqual(after.settings,before.settings)
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM holding_valuations').first()).n,4)

 const {invest_settings,holdings,holding_valuations,...legacyData}=exported.backup.data
 const legacy={...exported.backup,version:3,data:legacyData}
 const upgraded=validateBackup(legacy)
 assert.equal(upgraded.version,4);assert.deepEqual(upgraded.data.holdings,[])
 assert.throws(()=>validateBackup({...legacy,data:exported.backup.data}))
 const legacyPreview=(await call('/backups/preview','POST',{backup:legacy})).body
 assert(legacyPreview.preview.warnings.includes('备份不含投资数据，恢复后现有投资记录会清空'))
 for(const broken of [b=>b.data.holdings[0].category='crypto',b=>b.data.holding_valuations[0].holding_id=999,b=>b.data.holding_valuations[1]={...b.data.holding_valuations[0],id:99},b=>b.data.invest_settings[0].data='{"x":1}',b=>b.data.holdings[0].currency='USD',b=>b.data.holding_valuations[0].day='2099-01-01']){
  const copy=structuredClone(exported.backup);broken(copy);assert.throws(()=>validateBackup(copy))
 }
})
