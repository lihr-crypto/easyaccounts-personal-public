import { requireValue } from './errors.mjs'
export function currencyInfo(code) {
  requireValue(['CNY','JPY'].includes(code), '账本币种只能是 CNY 或 JPY')
  return {code,name:code==='JPY'?'日元':'人民币',fractionDigits:code==='JPY'?0:2}
}
export function storedMoney(value,code='CNY',{positive=true,signed=false}={}) {
  const text=String(value??'').normalize('NFKC').trim()
  requireValue((signed?/^-?\d{1,10}(\.\d{1,2})?$/:/^\d{1,10}(\.\d{1,2})?$/).test(text),'金额格式无效，最多两位小数')
  const negative=text.startsWith('-'),[whole,fraction='']=text.replace(/^-/,'').split('.')
  const units=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))
  currencyInfo(code)
  if(code==='JPY') requireValue(units%100n===0n,'日元金额必须是整日元，请核对金额；不会自动四舍五入')
  if(positive)requireValue(units>0n,'金额必须大于零')
  return `${negative&&units>0n?'-':''}${units/100n}.${String(units%100n).padStart(2,'0')}`
}
