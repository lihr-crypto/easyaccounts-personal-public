export function currencyDisplay(info={currency:'CNY'}) {
  const code=info.currency==='JPY'?'JPY':'CNY',name=code==='JPY'?'日元':'人民币',digits=code==='JPY'?0:2
  return {code,name,digits,unit:code==='JPY'?'円':'元',format:value=>value===null?'未设置':new Intl.NumberFormat('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(Number(value))}
}
export function applyCurrency(info) {
  const display=currencyDisplay(info)
  for(const item of document.querySelectorAll('[data-money-label]'))item.textContent=`${item.dataset.moneyLabel} · ${display.name}`
  for(const item of document.querySelectorAll('[data-currency-name]'))item.textContent=display.name
  for(const item of document.querySelectorAll('[data-currency-rule]'))item.textContent=display.code==='JPY'?'日元金额按整日元填写，不自动四舍五入。':'人民币金额最多两位小数。'
  return display
}
