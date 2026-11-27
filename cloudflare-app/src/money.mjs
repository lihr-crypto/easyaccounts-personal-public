export function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), {status})
}
export function yen(value, {positive = false} = {}) {
  const text = String(value ?? '').trim()
  requireValue(/^-?\d{1,12}(?:\.0{1,2})?$/.test(text), '日元金额必须为整数')
  const amount = Number(text)
  requireValue(Number.isSafeInteger(amount) && Math.abs(amount) <= 999999999999 && (!positive || amount > 0), '日元金额超出范围')
  return amount
}
export const decimal = amount => `${amount}.00`
export const monthValid = month => /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(month)
export const dateValid = date => typeof date === 'string' && /^(19|20)\d{2}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date
export const text = (value, max = 100) => {
  requireValue(typeof value === 'string' && value.length <= max, `文字最多 ${max} 字`)
  return value.trim()
}
export const hex = bytes => [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2,'0')).join('')
export const hash = async value => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
