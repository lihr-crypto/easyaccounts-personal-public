import { applyCurrency, currencyDisplay } from './currency-ui.mjs'
import {categoryChoices} from './category-choices.mjs'
const $ = id => document.getElementById(id)
const node = (tag,text,className) => {const el=document.createElement(tag);el.textContent=text;if(className)el.className=className;return el}
let snapshot=null, options=null, busy=false
let display=currencyDisplay()
const format=value=>display.format(value)
const message = text => {$('message').textContent=text||''}
function setBusy(value) {
  busy=value
  for(const id of ['month','refresh','edit-budget','save-budget','close-budget','budget-fields']) $(id).disabled=value
}
async function api(path,method='GET',body) {
  const response=await fetch('/shortcut/api'+path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})})
  const data=await response.json()
  if(!response.ok||!data.ok){if(response.status===401){$('connect-card').hidden=false;$('overview').hidden=true}throw new Error(data.error||'读取失败，请重试')}
  return data
}
function render(data) {
  snapshot=data;$('overview').hidden=false;$('connect-card').hidden=true
  display=applyCurrency(data);$('total-limit').inputMode=display.digits===0?'numeric':'decimal'
  for(const [id,key] of [['spent','spent'],['income','income'],['assets','assets'],['liabilities','liabilities'],['net-balance','net_balance']]) $(id).textContent=format(data[key])
  $('surplus').textContent=format(data.surplus)
  const total=data.budget.total
  $('budget').textContent=format(total.limit);$('remaining').textContent=format(total.remaining)
  $('remaining').classList.toggle('over-budget',total.over)
  $('progress').hidden=total.limit===null
  $('progress').value=total.limit===null?0:Number(total.limit)===0?(Number(data.spent)>0?100:0):Math.max(0,Math.min(100,Number(data.spent)/Number(total.limit)*100))
  $('budget-note').textContent=total.limit===null?'尚未设置月度预算。设置后可查看剩余额度。':total.over?`已超出预算 ${format(-Number(total.remaining))} ${display.unit}`:`还有 ${format(total.remaining)} ${display.unit}可用`
  $('budget-source').textContent=data.budget.settings.source_note||'';$('budget-source').hidden=!$('budget-source').textContent
  const plan=data.budget.allocation_plan||{items:[],total:'0.00',planned_total:null}
  $('allocation-card').hidden=plan.items.length===0
  $('planned-total').textContent=format(plan.planned_total);$('planned-expenses').textContent=format(total.limit);$('allocated-total').textContent=format(plan.total)
  $('allocations').replaceChildren(...plan.items.map(item=>{
    const row=node('div','','summary-row');row.append(node('span',item.name),node('strong',format(item.amount)),node('p',item.note||(item.kind==='investment'?'投资计划':'储蓄计划'),'small'));return row
  }))
  $('counting-note').textContent=`${data.counted_transactions} 笔收支计入统计。转账、还款，以及标为豁免或不参与统计的分类不计入；所选月份共排除 ${data.excluded_transactions} 笔。`
  const groups=new Map()
  for(const item of data.budget.categories){const name=item.group||'';if(!groups.has(name))groups.set(name,[]);groups.get(name).push(item)}
  const sections=[]
  for(const [name,items] of groups) {
    if(name)sections.push(node('h3',name))
    for(const item of items) {
      const row=node('div','','summary-row');row.append(node('span',(item.short_name||item.name)+(item.excluded?'（不计入统计）':'')),node('strong',format(item.spent)))
      if(item.limit!==null)row.append(node('p',`预算 ${format(item.limit)} · ${item.over?'已超支':'剩余'} ${format(item.over?-Number(item.remaining):item.remaining)}`,item.over?'small over-budget':'small'))
      if(item.note)row.append(node('p',item.note,'small'))
      sections.push(row)
    }
  }
  $('category-summary').replaceChildren(...(sections.length?sections:[node('p','这个月还没有计入预算的消费。','small')]))
  $('accounts').replaceChildren(...data.accounts.map(item=>{const row=node('div','','summary-row');row.append(node('span',item.name),node('strong',format(item.balance)),node('p',item.account_type===1?'负债账户':'资产账户','small'));return row}))
  $('exempt-note').textContent=`豁免金额合计 ${format(data.exempt_amount)} ${display.unit}；沿用原账本豁免口径的净资产为 ${format(data.legacy_net_asset)} ${display.unit}。`
  $('recognition-note').textContent=data.recognition_ready?'识别服务已配置，上传后先核对草稿再保存。':'真实截图识别尚未启用，可先使用示例；手工记账、预算和资产查看可正常使用。'
  $('backup-note').textContent=data.backup?`最近完整备份：${new Date(data.backup.created_at).toLocaleString('zh-CN')}。${data.backup.restore_verified_at?'已通过隔离恢复验证。':'恢复验证待完成。'}`:'尚未记录完整备份。'
  $('updated').textContent=`更新于 ${new Date().toLocaleTimeString('zh-CN')}`
}
async function refresh() {
  if(busy)return
  setBusy(true);message()
  try {render(await api(`/overview/${$('month').value}`))}catch(error){message(error.message)}finally{setBusy(false)}
}
function addBudgetRow(value={}) {
  const row=node('div','','budget-row'),select=document.createElement('select'),input=document.createElement('input'),remove=node('button','移除','secondary')
  select.setAttribute('aria-label','预算分类');categoryChoices(select,options.categories.filter(item=>!item.analysisDisabled&&(item.actionId===null||item.actionId===options.actionIds.expense)),value.category_id)
  input.setAttribute('aria-label','分类预算金额');input.inputMode=display.digits===0?'numeric':'decimal';input.placeholder='金额';input.value=value.limit===undefined?'':format(value.limit).replace(/,/g,'')
  const detail=document.createElement('textarea');detail.setAttribute('aria-label','分类预算说明');detail.maxLength=240;detail.rows=2;detail.placeholder='管理方式或说明（可选）';detail.value=value.note||''
  remove.type='button';remove.addEventListener('click',()=>row.remove());row.append(select,input,detail,remove);$('budget-rows').append(row)
}
function addAllocationRow(value={}) {
  const row=node('div','','budget-row'),name=document.createElement('input'),input=document.createElement('input'),kind=document.createElement('select'),detail=document.createElement('textarea'),remove=node('button','移除资金分配','secondary')
  name.setAttribute('aria-label','资金分配名称');name.dataset.field='name';name.maxLength=80;name.placeholder='例如 NISA';name.value=value.name||''
  input.setAttribute('aria-label','资金分配金额');input.dataset.field='amount';input.inputMode=display.digits===0?'numeric':'decimal';input.placeholder='金额';input.value=value.amount===undefined?'':format(value.amount).replace(/,/g,'')
  kind.setAttribute('aria-label','资金分配用途');kind.append(new Option('投资计划','investment'),new Option('储蓄计划','savings'));kind.value=value.kind||'savings'
  detail.setAttribute('aria-label','资金分配说明');detail.maxLength=240;detail.rows=2;detail.placeholder='管理方式或说明（可选）';detail.value=value.note||''
  remove.type='button';remove.addEventListener('click',()=>row.remove());row.append(name,input,kind,detail,remove);$('allocation-rows').append(row)
}
$('connect-form').addEventListener('submit',async event=>{event.preventDefault();try{await api('/session','POST',{token:$('connection').value.trim()});$('connection').value='';options=await api('/options');await refresh()}catch(error){message(error.message)}})
$('edit-budget').addEventListener('click',()=>{
  $('budget-editor').hidden=false;$('total-limit').value=snapshot.budget.settings.total===null?'':format(snapshot.budget.settings.total).replace(/,/g,'');$('budget-rows').replaceChildren();snapshot.budget.settings.categories.forEach(addBudgetRow);$('allocation-rows').replaceChildren();(snapshot.budget.settings.allocations||[]).forEach(addAllocationRow);$('budget-editor').scrollIntoView({behavior:'smooth',block:'start'})
})
$('add-category').addEventListener('click',()=>addBudgetRow())
$('add-allocation').addEventListener('click',()=>addAllocationRow())
$('close-budget').addEventListener('click',()=>{$('budget-editor').hidden=true})
$('budget-form').addEventListener('submit',async event=>{
  event.preventDefault();if(busy)return
  const body={revision:snapshot.budget.settings.revision,total:$('total-limit').value.trim()||null,categories:[...$('budget-rows').children].map(row=>({category_id:Number(row.querySelector('select').value),limit:row.querySelector('input').value.trim(),note:row.querySelector('textarea').value})),allocations:[...$('allocation-rows').children].map(row=>({name:row.querySelector('[data-field=name]').value,amount:row.querySelector('[data-field=amount]').value,kind:row.querySelector('select').value,note:row.querySelector('textarea').value}))}
  setBusy(true);message()
  try{await api(`/budgets/${$('month').value}`,'POST',body);$('budget-editor').hidden=true;render(await api(`/overview/${$('month').value}`));message('预算已保存，账目和账户余额没有改变。')}catch(error){message(error.message)}finally{setBusy(false)}
})
$('refresh').addEventListener('click',refresh)
$('month').addEventListener('change',()=>{$('budget-editor').hidden=true;refresh()})
$('month').value=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit'}).format(new Date()).slice(0,7)
api('/options').then(value=>{options=value;return refresh()}).catch(()=>{})
