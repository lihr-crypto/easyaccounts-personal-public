import {requireValue,yen,decimal,dateValid,monthValid,text,hash} from './money.mjs'
import {authenticate,authRoute,loginRequired} from './auth.mjs'
import {accountDTO,actionDTO,categories,saveFlow,updateFlow,flowRows,flowDTO,listDTO,stats} from './ledger.mjs'
import {getProjectChoices} from './projects.mjs'
import {includedInBudget} from './budget-policy.mjs'
import {budgetProjectChoices,saveBudgetProject} from './budget-projects.mjs'
import {budgetSettings,budgetSummary,saveBudget} from './budget.mjs'
import {annualOverview,saveAnnualBudget,projectBudgetDetail} from './annual-budget.mjs'
import {quickOptions,createQuickFlow,quickFlowDetail,updateQuickFlow,assetOverview} from './quick-entry.mjs'
import {saveProjectCategory,createProjectCategory,archiveProjectCategory,reorderProjectCategories} from './projects.mjs'
import {exportBackup,previewBackup,restoreBackup} from './backups.mjs'
import {confirmQuickDraft} from './quick-drafts.mjs'
import {isHousehold,familyAuthRoute,authenticateFamily,logoutFamily,selectFamilyLedger} from './family-auth.mjs'
import {familyMonth,combineFamily,saveFamilyFunding,canonicalizeFamilyRows,prepareFamilyLedgers} from './family-ledger.mjs'
import {SESSION_SECONDS} from './session-duration.mjs'
import {investmentOverview,saveInvestSettings,createHolding,updateHolding,saveValuation} from './investments.mjs'
const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'})
const range=month=>{requireValue(monthValid(month),'月份无效');return {start:month+'-01',end:new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10)}}
const analysisRange=body=>{
  const boundary=(value,side)=>{
    if(monthValid(value))return range(value)[side]
    requireValue(dateValid(value),'统计日期无效')
    return value
  }
  const start=boundary(body.start,'start'),end=boundary(body.end,'end')
  requireValue(start<=end,'统计开始日期不能晚于结束日期')
  return {start,end}
}
const json=(body,status=200,headers={})=>Response.json(status===200&&body.code===undefined?{code:0,msg:'成功',...body}:body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}})
const ok=data=>json({code:0,msg:'成功',data})
const idFrom=path=>{const id=Number(path.split('/').at(-1));requireValue(Number.isSafeInteger(id)&&id>0,'编号无效');return id}
const accounts=async db=>(await db.prepare('SELECT * FROM accounts WHERE disabled=0 ORDER BY id').all()).results
async function overview(db,month){
  const {start,end}=range(month)
  const [accountResult,flowResult,budgetResult]=await db.batch([
    db.prepare('SELECT * FROM accounts WHERE disabled=0 ORDER BY id'),
    db.prepare('SELECT f.*,t.name AS tname,t.analysis_disabled FROM flows f JOIN categories t ON t.id=f.type_id WHERE f.disabled=0 AND f.fdate>=? AND f.fdate<=?').bind(start,end),
    db.prepare('SELECT * FROM budgets WHERE month=?').bind(month),
  ])
  const rows=accountResult.results,s=stats(await canonicalizeFamilyRows(db,flowResult.results))
  const positive=rows.reduce((sum,row)=>sum+Math.max(row.money,0),0),negative=rows.reduce((sum,row)=>sum-Math.min(row.money,0),0),exempt=rows.reduce((sum,row)=>sum+row.exempt_money,0)
  const annualOnlyIds=(await db.prepare("SELECT category_id FROM category_budget_policies WHERE period='year'").all()).results.map(row=>row.category_id)
  const projects=await getProjectChoices(db,1,{includeArchived:true})
  const excludedIds=projects.filter(p=>!includedInBudget(p)).map(p=>p.id)
  const budget=budgetSummary(budgetSettings(budgetResult.results[0],month),s,{annualOnlyIds,excludedIds})
  const names=(await db.prepare('SELECT id,name FROM categories').all()).results
  for(const row of budget.categories)row.name=names.find(c=>c.id===row.id)?.name||row.name
  return {ok:true,currency:'JPY',currency_name:'日元',fraction_digits:0,month,spent:decimal(s.spent),income:decimal(s.income),excluded_transactions:s.excluded,assets:decimal(positive),liabilities:decimal(negative),net_balance:decimal(positive-negative),exempt_amount:decimal(exempt),net_assets:decimal(positive-negative-exempt),accounts:rows.map(row=>({id:row.id,name:row.name,account_type:row.account_type,balance:decimal(row.money),exempt_amount:decimal(row.exempt_money)})),budget,backup:null}
}
export default {async fetch(request,env){
  const url=new URL(request.url),isApi=url.pathname.startsWith('/api/')||url.pathname.startsWith('/shortcut/api/')
  if(!isApi){
    if(url.pathname==='/config.js'){
      let memberKey=null
      if(isHousehold(env)){try{memberKey=(await authenticateFamily(request,env)).key}catch{}}
      return new Response(`window.config = ${JSON.stringify({apiBaseUrl:'/api',aiApiUrl:'/ai',loginRequired:loginRequired(env),householdMode:isHousehold(env),memberKey})};\nObject.defineProperty(window.config,'wsBaseUrl',{get(){return (location.protocol==='https:'?'wss:':'ws:')+'//'+location.host}});\n`,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
    }
    if(/^\/(ai|ws|sse|mcp|messages)(\/|$)/.test(url.pathname))return json({code:503,msg:'AI 服务尚未配置，当前没有执行记账操作'},503)
    if(url.pathname==='/health')return json({ok:true,currency:'JPY',deployment:'cloudflare',release:'v10-inline-flow-editors',stage:env.APP_STAGE||'personal',real_recognition:false})
    if(!env.ASSETS)return new Response('Cloudflare API development',{status:200})
    const target=new URL(url);if(!/\.[a-z0-9]+$/i.test(target.pathname))target.pathname='/mobile.html'
    const asset=await env.ASSETS.fetch(new Request(target,request))
    if(target.pathname==='/mobile.html'){
      const response=new Response(asset.body,asset)
      response.headers.set('Cache-Control','no-cache')
      return response
    }
    return asset
  }
  try{
    requireValue(env.DB,'数据库尚未配置',503)
    const profile=await env.DB.prepare('SELECT currency FROM ledger_profile WHERE id=1').first()
    requireValue(profile?.currency==='JPY','数据库币种未确认为日元',503)
    if(!['GET','HEAD'].includes(request.method))requireValue(!request.headers.get('Origin')||request.headers.get('Origin')===url.origin,'跨站写入已拒绝',403)
    let body={}
    if(!['GET','HEAD'].includes(request.method)){
      const raw=await request.text()
      requireValue(raw.length<=12*1024*1024,'请求内容过大',413)
      if(raw.trim()){
        try{body=JSON.parse(raw)}catch{throw Object.assign(new Error('请求内容不是有效 JSON'),{status:400})}
      }
    }
    const path=url.pathname.replace(/^\/(?:shortcut\/)?api/,'')
    if(['/auth/login','/auth/register'].includes(path)&&request.method==='POST'){
      if(isHousehold(env)&&path==='/auth/register'&&env.HOUSEHOLD_SETUP_ENABLED==='true')await prepareFamilyLedgers(env,body)
      const result=await (isHousehold(env)?familyAuthRoute:authRoute)(request,env,path,body)
      return json({code:0,msg:'成功',data:result},200,{'Set-Cookie':`ledger_session=${result.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${url.protocol==='https:'?'; Secure':''}`})
    }
    const principal=isHousehold(env)?await authenticateFamily(request,env):(await authenticate(request,env),null)
    const db=principal?.db??env.DB
    if(principal)requireValue((await db.prepare('SELECT currency FROM ledger_profile WHERE id=1').first())?.currency==='JPY','个人账本币种无效',503)
    const member=principal?{key:principal.key,name:principal.name,username:principal.username}:null
    if(principal){
      const expected=request.headers.get('X-Ledger-Member')
      requireValue(!expected||expected===principal.key,'登录成员已改变，请重新打开账本',401)
      requireValue(!['member','member_key','memberKey','owner'].some(k=>url.searchParams.has(k)||Object.hasOwn(body||{},k)),'不能指定其他成员账本',403)
      requireValue(['GET','HEAD'].includes(request.method)||url.searchParams.get('scope')!=='all','合计视图只读',403)
    }
    if(path==='/me'&&request.method==='GET')return json({ok:true,household:isHousehold(env),member})
    if(path==='/family/overview'&&request.method==='GET'){
      requireValue(principal,'当前不是双人账本',405)
      const month=url.searchParams.get('month')||today().slice(0,7),scope=url.searchParams.get('scope')||'mine'
      requireValue(['mine','all'].includes(scope),'查看范围无效')
      const members=[await familyMonth(db,principal.key,month)]
      if(scope==='all'){
        requireValue(env.HOUSEHOLD_SHARING==='combined','未开启两人合计',403)
        const other=principal.key==='primary'?'partner':'primary'
        members.push(await familyMonth(await selectFamilyLedger(env,other),other,month))
      }
      return json({ok:true,month,scope,member,members,totals:combineFamily(members)})
    }
    if(/^\/family\/funding\/(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(path)&&request.method==='PUT'){
      requireValue(principal,'当前不是双人账本',405)
      return json(await saveFamilyFunding(db,path.split('/').at(-1),body))
    }
    if(path==='/backups/export'&&request.method==='GET')return json(await exportBackup(db))
    if(path==='/backups/preview'&&request.method==='POST')return json(await previewBackup(db,body.backup))
    if(path==='/backups/restore'&&request.method==='POST')return json(await restoreBackup(db,body))
    if(/^\/quick\/drafts\/[^/]+\/confirm$/.test(path)&&request.method==='POST')return json(await confirmQuickDraft(db,decodeURIComponent(path.split('/')[3]),body))
    if(path==='/quick/options'&&request.method==='GET')return json(await quickOptions(db,url.searchParams.get('month')||undefined,{includeArchived:url.searchParams.get('include_archived')==='1'}))
    if(path==='/quick/flows'&&request.method==='POST')return ok(await createQuickFlow(db,body))
    if(/^\/quick\/flows\/\d+$/.test(path)&&request.method==='GET')return ok(await quickFlowDetail(db,idFrom(path)))
    if(/^\/quick\/flows\/\d+$/.test(path)&&request.method==='PUT')return ok(await updateQuickFlow(db,idFrom(path),body))
    if(path==='/quick/categories'&&request.method==='POST')return json({ok:true,category:await createProjectCategory(db,body)})
    if(path==='/quick/categories/order'&&request.method==='PUT')return json({ok:true,categories:await reorderProjectCategories(db,body)})
    if(/^\/quick\/categories\/\d+$/.test(path)&&request.method==='PUT')return json({ok:true,category:await saveProjectCategory(db,idFrom(path),body)})
    if(/^\/quick\/categories\/\d+$/.test(path)&&request.method==='DELETE'){await archiveProjectCategory(db,idFrom(path),body);return json({ok:true})}
    if(/^\/annual-budgets\/\d{4}$/.test(path)){
      const year=Number(path.split('/').at(-1))
      if(request.method==='GET')return json(await annualOverview(db,year))
      if(request.method==='POST')return json({ok:true,...await saveAnnualBudget(db,year,body)})
    }
    if(path==='/budget-projects'&&request.method==='GET')return json({ok:true,categories:await budgetProjectChoices(db)})
    if(/^\/budget-projects\/\d+$/.test(path)&&request.method==='PUT')return json({ok:true,category:await saveBudgetProject(db,idFrom(path),body)})
    if(/^\/budget-projects\/\d+$/.test(path)&&request.method==='GET'){
      const month=url.searchParams.get('month'),year=url.searchParams.get('year')
      requireValue((month!==null)!==(year!==null),'请选择月度或年度预算')
      return json(await projectBudgetDetail(db,idFrom(path),month!==null?{month}:{year:Number(year)}))
    }
    if(path==='/assets'&&request.method==='GET')return json(await assetOverview(db,Number(url.searchParams.get('year')||today().slice(0,4))))
    if(path==='/investments'&&request.method==='GET')return json(await investmentOverview(db))
    if(path==='/investments/settings'&&request.method==='PUT')return json(await saveInvestSettings(db,body))
    if(path==='/investments/holdings'&&request.method==='POST')return json(await createHolding(db,body))
    if(/^\/investments\/holdings\/\d+$/.test(path)&&request.method==='PUT')return json(await updateHolding(db,idFrom(path),body))
    if(/^\/investments\/holdings\/\d+\/valuation$/.test(path)&&request.method==='PUT')return json(await saveValuation(db,idFrom(path.replace(/\/valuation$/,'')),body))
    if(path==='/auth/logout'&&request.method==='POST'){
      if(!loginRequired(env))return ok(null)
      if(isHousehold(env)){
        await logoutFamily(request,env)
        return json({code:0,data:null},200,{'Set-Cookie':'ledger_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
      }
      const token=request.headers.get('Authorization')?.replace(/^Bearer /,'')||request.headers.get('Cookie')?.match(/ledger_session=([a-f0-9]{64})/)?.[1]
      if(token)await db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hash(token)).run()
      return json({code:0,data:null},200,{'Set-Cookie':'ledger_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'})
    }
    if(path.startsWith('/overview/')&&request.method==='GET')return json(await overview(db,path.split('/').at(-1)))
    if(path.startsWith('/budgets/')&&request.method==='POST')return json({ok:true,...await saveBudget(db,path.split('/').at(-1),body)})
    if(path==='/options'&&request.method==='GET'){
      const actions=(await db.prepare('SELECT * FROM actions WHERE disabled=0').all()).results
      const choices=await categories(db),flatten=(rows,prefix='')=>rows.flatMap(row=>row.childrenTypes.length?flatten(row.childrenTypes,prefix+row.tname+' / '):[{id:row.id,name:prefix+row.tname,actionId:row.actionId,analysisDisabled:row.analysisDisable}])
      return json({ok:true,currency:'JPY',accounts:(await accounts(db)).map(accountDTO),categories:flatten(choices),actionIds:{income:actions.find(a=>a.handle===0&&!a.exempt)?.id,expense:actions.find(a=>a.handle===1&&!a.exempt)?.id,transfer:actions.find(a=>a.handle===2&&!a.exempt)?.id}})
    }
    if(path==='/drafts/manual'&&request.method==='POST'){
      const draft_id=crypto.randomUUID();await db.prepare('INSERT INTO drafts(id,created_at) VALUES(?,?)').bind(draft_id,Date.now()).run()
      return json({ok:true,draft_id,currency:'JPY',manual:true})
    }
    if(path==='/drafts'&&request.method==='GET'){
      const rows=(await db.prepare("SELECT * FROM drafts WHERE state='pending' ORDER BY created_at DESC").all()).results
      return json({ok:true,drafts:rows.map(row=>({draft_id:row.id,state:row.state,expires:row.expires,...(row.legacy_json?JSON.parse(JSON.parse(row.legacy_json).data):{manual:true,merchant:'',amount:'',datetime:'',type:'expense',currency:'JPY'})}))})
    }
    if(path==='/transactions'&&request.method==='POST'){
      requireValue(body.confirmed===true,'请先核对再保存')
      const draft=await db.prepare('SELECT * FROM drafts WHERE id=?').bind(body.draft_id||'').first()
      requireValue(draft&&draft.state!=='cancelled','草稿不存在或已取消')
      requireValue(!draft.expires||draft.expires>Date.now(),'草稿已过期，请重新核对创建手工记录')
      if(body.retry){const saved=await db.prepare('SELECT id,disabled FROM flows WHERE request_id=?').bind(draft.id).first();requireValue(saved,'草稿尚未保存');return json({ok:true,flow_id:saved.id,duplicate:true,deleted:!!saved.disabled})}
      requireValue(body.currency==='JPY','请先明确换算为日元')
      const handle={income:0,expense:1,transfer:2}[body.type]
      requireValue(handle!==undefined,'收支类型无效')
      const action=await db.prepare('SELECT id FROM actions WHERE handle=? AND exempt=0 AND disabled=0 ORDER BY id LIMIT 1').bind(handle).first()
      const result=await saveFlow(db,{money:body.amount,fDate:body.date,accountId:body.account_id,accountToId:body.account_to_id,actionId:action?.id,typeId:body.category_id,note:[body.merchant,body.note].filter(Boolean).join(' '),collect:false},draft.id)
      await db.prepare("UPDATE drafts SET state='saved' WHERE id=?").bind(draft.id).run()
      return json({ok:true,flow_id:result.flowId,duplicate:result.duplicate,deleted:result.deleted})
    }
    if(path==='/account/getAccount'||path==='/account/getAccountNoLimit')return ok((await accounts(db)).map(accountDTO))
    if(path.startsWith('/account/getAccount/')){const row=await db.prepare('SELECT * FROM accounts WHERE id=? AND disabled=0').bind(idFrom(path)).first();requireValue(row,'账户不存在',404);return ok(accountDTO(row))}
    if(path==='/account/addAccount'&&request.method==='POST'){
      const name=text(body.name,50);requireValue(name,'账户名称必填');requireValue([0,1].includes(body.accountType??0),'账户类型无效')
      const result=await db.prepare('INSERT INTO accounts(name,money,exempt_money,account_type,note,card) VALUES(?,?,?,?,?,?)').bind(name,yen(body.money??'0'),yen(body.exemptMoney??'0'),body.accountType??0,text(body.note||''),text(body.card||'',30)).run()
      return ok(accountDTO(await db.prepare('SELECT * FROM accounts WHERE id=?').bind(result.meta.last_row_id).first()))
    }
    if(path.startsWith('/account/updateAccount/')&&request.method==='PUT'){
      const name=text(body.name,50);requireValue(name,'账户名称必填');requireValue([0,1].includes(body.accountType??0),'账户类型无效')
      await db.prepare('UPDATE accounts SET name=?,money=?,exempt_money=?,account_type=?,note=?,card=? WHERE id=? AND disabled=0').bind(name,yen(body.money),yen(body.exemptMoney??'0'),body.accountType??0,text(body.note||''),text(body.card||'',30),idFrom(path)).run()
      return ok(null)
    }
    if(path.startsWith('/account/deleteAccount/')&&request.method==='DELETE'){await db.prepare('UPDATE accounts SET disabled=1 WHERE id=?').bind(idFrom(path)).run();return ok(null)}
    if(path==='/action/getAction'||path==='/action/getAllAction')return ok((await db.prepare(`SELECT * FROM actions ${path.endsWith('AllAction')?'':'WHERE disabled=0'} ORDER BY id`).all()).results.map(actionDTO))
    if(path.startsWith('/action/getAction/')){const row=await db.prepare('SELECT * FROM actions WHERE id=?').bind(idFrom(path)).first();requireValue(row,'收支不存在',404);return ok(actionDTO(row))}
    if((path==='/action/addAction'||path.startsWith('/action/updateAction/'))&&['POST','PUT'].includes(request.method)){
      const name=text(body.hname,50);requireValue(name&&[0,1,2].includes(body.handle)&&[0,1,2,3].includes(body.exemptMode??0),'收支名称或类型无效')
      if(request.method==='POST')await db.prepare('INSERT INTO actions(name,handle,exempt,exempt_mode,disabled) VALUES(?,?,?,?,?)').bind(name,body.handle,Number(!!body.exempt),body.exemptMode??0,Number(!!body.disable)).run()
      else{
        const old=await db.prepare('SELECT * FROM actions WHERE id=?').bind(idFrom(path)).first();requireValue(old,'收支不存在',404)
        requireValue(old.handle===body.handle || !(await db.prepare('SELECT 1 FROM flows WHERE action_id=? LIMIT 1').bind(old.id).first()),'已有流水的收支不能改变方向，请新增收支')
        await db.prepare('UPDATE actions SET name=?,handle=?,exempt=?,exempt_mode=?,disabled=? WHERE id=?').bind(name,body.handle,Number(!!body.exempt),body.exemptMode??0,Number(!!body.disable),old.id).run()
      }return ok(null)
    }
    if(path.startsWith('/type/getTypeSingle/')){const roots=await categories(db,{all:true});const flat=roots.flatMap(r=>[r,...r.childrenTypes]);const row=flat.find(r=>r.id===idFrom(path));requireValue(row,'分类不存在',404);return ok(row)}
    if(/^\/type\/getType\/\d+$/.test(path)){const roots=await categories(db);const parent=roots.find(r=>r.id===idFrom(path));return ok(parent?.childrenTypes||[])}
    if(path.startsWith('/type/getType')){
      const all=path.endsWith('/noLimit'),archived=path==='/type/getTypeArchive',actionId=path.includes('/getTypeByActionId/')?idFrom(path):null
      return ok(await categories(db,{all,archived,actionId}))
    }
    if((path==='/type/addType'||path.startsWith('/type/updateType/'))&&['POST','PUT'].includes(request.method)){
      const name=text(body.tname,50),parent=body.parent??-1;requireValue(name&&Number.isSafeInteger(parent),'分类名称或分组无效')
      const parentRow=parent>0?await db.prepare('SELECT * FROM categories WHERE id=? AND parent=-1 AND disabled=0 AND archived=0').bind(parent).first():null
      requireValue(parent===-1||parentRow,'仅支持一级分组和叶子项目')
      const action=body.actionId??parentRow?.action_id??null
      if(action!==null)requireValue(await db.prepare('SELECT 1 FROM actions WHERE id=? AND disabled=0').bind(action).first(),'收支类型不存在')
      if(request.method==='POST')await db.prepare('INSERT INTO categories(name,action_id,parent,archived,disabled,analysis_disabled) VALUES(?,?,?,?,?,?)').bind(name,action,parent,Number(!!body.archive),Number(!!body.disable),Number(!!body.analysisDisable)).run()
      else{const id=idFrom(path);requireValue(id!==parent,'分类不能成为自己的分组');await db.prepare('UPDATE categories SET name=?,action_id=?,parent=?,archived=?,disabled=?,analysis_disabled=? WHERE id=?').bind(name,action,parent,Number(!!body.archive),Number(!!body.disable),Number(!!body.analysisDisable),id).run()}
      return ok(null)
    }
    if(path.startsWith('/type/archiveType/')&&request.method==='PUT'){requireValue(['true','false'].includes(url.searchParams.get('archive')),'归档标志无效');await db.prepare('UPDATE categories SET archived=? WHERE id=?').bind(Number(url.searchParams.get('archive')==='true'),idFrom(path)).run();return ok(null)}
    if(path.startsWith('/type/deleteType/')&&request.method==='DELETE'){await db.prepare('UPDATE categories SET disabled=1 WHERE id=?').bind(idFrom(path)).run();return ok(null)}
    if(path.startsWith('/type/getTypeSingle/')){const roots=await categories(db,{all:true});const flat=roots.flatMap(r=>[r,...r.childrenTypes]);const row=flat.find(r=>r.id===idFrom(path));requireValue(row,'分类不存在',404);return ok(row)}
    if(path==='/flow/addFlow'&&request.method==='POST'){
      const result=await saveFlow(db,body,body.requestId||request.headers.get('Idempotency-Key'))
      const row=(await flowRows(db,{start:body.fDate,end:body.fDate})).find(r=>r.id===result.flowId)
      return ok(row?{...flowDTO(row),duplicate:result.duplicate}:result)
    }
    if(path.startsWith('/flow/updateFlow/')&&request.method==='PUT')return ok(await updateFlow(db,idFrom(path),body))
    if(path.startsWith('/flow/deleteFlow/')&&request.method==='DELETE'){await db.prepare('UPDATE flows SET disabled=1,revision=revision+1 WHERE id=? AND disabled=0').bind(idFrom(path)).run();return ok(null)}
    if(path.startsWith('/flow/collectFlow/')&&request.method==='PUT'){const parts=path.split('/');requireValue(['0','1'].includes(parts.at(-1)),'收藏标志无效');const flag=Number(parts.at(-1));await db.prepare('UPDATE flows SET collect=?,revision=revision+1 WHERE id=? AND collect<>? AND disabled=0').bind(flag,Number(parts.at(-2)),flag).run();return ok(null)}
    if(path.startsWith('/flow/getFlowListMain/')){const parts=path.split('/');return ok(listDTO(await flowRows(db,{...range(parts.at(-1)),handle:Number(parts.at(-3)),order:Number(parts.at(-2))})))}
    if(path.startsWith('/flow/getFlow/')){
      const id=idFrom(path),row=await db.prepare('SELECT * FROM flows WHERE id=? AND disabled=0').bind(id).first();requireValue(row,'流水不存在或已删除',404)
      const account=await db.prepare('SELECT * FROM accounts WHERE id=?').bind(row.account_id).first(),target=row.account_to_id?await db.prepare('SELECT * FROM accounts WHERE id=?').bind(row.account_to_id).first():null
      const action=await db.prepare('SELECT * FROM actions WHERE id=?').bind(row.action_id).first(),types=await categories(db,{all:true}),type=types.flatMap(r=>[r,...r.childrenTypes]).find(r=>r.id===row.type_id)
      return ok({id,revision:row.revision,money:decimal(row.money),fdate:row.fdate,note:row.note,collect:!!row.collect,from:row.source,images:[],account:accountDTO(account),accountTo:target?accountDTO(target):null,action:{...actionDTO(action),handle:row.handle,exempt:!!row.exempt,exemptMode:row.exempt_mode},type})
    }
    if(path==='/screen/getFlowByScreen'&&request.method==='POST')return ok(listDTO(await flowRows(db,{start:body.startDate||'1900-01-01',end:body.endDate||'2099-12-31',handle:body.chooseHandle??3,accountId:body.accountId,types:body.types,actions:body.actions,collect:body.collect,note:body.note})))
    if(path.startsWith('/home/getHomeInfo')){
      const year=path.includes('/getHomeInfoV2/')?Number(path.split('/').at(-1)):Number(today().slice(0,4))
      requireValue(year>=1900&&year<=2099,'年份无效')
      const acct=await accounts(db),rows=await flowRows(db,{start:year+'-01-01',end:year+'-12-31'}),s=stats(rows),cur=stats(rows.filter(row=>row.fdate.startsWith(today().slice(0,7))))
      const total=acct.reduce((sum,a)=>sum+a.money,0),exempt=acct.reduce((sum,a)=>sum+a.exempt_money,0)
      const monthDetails=Array.from({length:12},(_,i)=>{const month=year+'-'+String(i+1).padStart(2,'0'),m=stats(rows.filter(r=>r.fdate.startsWith(month)));return {month,income:decimal(m.income),outcome:decimal(m.spent),balance:decimal(m.income-m.spent)}})
      return ok({accounts:acct.map(a=>({id:a.id,accountName:a.name,accountAsset:decimal(a.money),exemptAsset:decimal(a.exempt_money),note:a.note,percent:total?String(Math.round(a.money/total*100)):'0',accountType:a.account_type})),curIncome:decimal(cur.income),curOutCome:decimal(cur.spent),monthDetails,netAsset:decimal(total-exempt),totalAsset:decimal(total),yearBalance:decimal(s.income-s.spent),yearIncome:decimal(s.income),yearOutCome:decimal(s.spent)})
    }
    if(path==='/home/getVersion')return ok({versions:{release:'个人云端适配版',versionCode:1,fontBranch:'4.1.0',backendBranch:'Cloudflare foundation',mysqlBranch:'D1',agentBranch:'未配置'},auth:{enable:loginRequired(env),expiredMinutes:1440,singleLogin:false},backup:{valid:false,cron:'',description:'迁移准备中'},update:null})
    if(path==='/home/getNotices')return ok([])
    if(path==='/tag/getTags')return ok((await db.prepare('SELECT id,name,color FROM tags').all()).results)
    if(path==='/template/getAllTemplates')return ok((await db.prepare('SELECT id,data FROM templates').all()).results.map(row=>({id:row.id,...JSON.parse(row.data)})))
    if(path.startsWith('/analysis/v2/getAnalysisTypeList')&&request.method==='POST'){
      const rows=await flowRows(db,analysisRange(body)),s=stats(rows)
      const list=handle=>s.categories.filter(c=>c.handle===handle).map(c=>({id:c.id,parentId:-1,name:c.name,money:decimal(c.spent),percent:(handle===0?s.income:s.spent)?Math.round(c.spent/(handle===0?s.income:s.spent)*10000)/100:0}))
      requireValue(!body.combineSubType,'父分类合并尚待适配',501)
      return ok({totalIn:decimal(s.income),totalOut:decimal(s.spent),showInTypeList:list(0),showOutTypeList:list(1),allInTypeList:list(0),allOutTypeList:list(1)})
    }
    throw Object.assign(new Error('这项原版功能尚待云端适配，当前没有执行操作'),{status:501})
  }catch(error){
    const status=error.status||500
    return json({code:error.code||status,msg:status===500?'云端处理失败，账目未确认成功，请保留原表单并核查':error.message,data:null},status)
  }
}}
