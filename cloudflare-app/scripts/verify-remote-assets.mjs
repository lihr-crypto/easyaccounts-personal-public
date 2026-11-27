import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
const base=process.argv[2]||'https://example.invalid'
assert(/^https:\/\/easyaccounts-personal-jpy(?:-qa)?\.[a-z0-9-]+\.workers\.dev$/.test(base))
const checks=[]
for(const path of ['/','/m/auth','/m/flow','/m/flow/add','/m/budget','/m/board','/m/setting/account']){
  const response=await fetch(base+path,{redirect:'manual',signal:AbortSignal.timeout(20000)})
  assert.equal(response.status,200,'SPA 导航不应跳转：'+path+' '+response.headers.get('location'))
  assert.match(response.headers.get('content-type'),/text\/html/)
  const html=await response.text();assert(html.includes('/assets/mobile-'))
  if(path==='/'){
    const assets=[...html.matchAll(/(?:src|href)="(\/(?:assets\/[^\"]+|config.js))"/g)].map(match=>match[1])
    for(const asset of assets){const result=await fetch(base+asset,{redirect:'manual'});assert.equal(result.status,200,asset)}
  }
  checks.push(path)
}
const manifest=await (await fetch(base+'/site.webmanifest')).json()
assert.equal(manifest.start_url,'/m/flow');assert.equal(manifest.name,'日元账本云端')
const report={checked_at:new Date().toISOString(),state:'passed_real_cloudflare_assets',url:base,checks,html_redirect_loop_fixed:true,compiled_mobile_assets_verified:true,iphone_manifest_verified:true,browser_verified:false}
const name=base.includes('-qa.')?'cloudflare-live-assets-tests.json':'cloudflare-personal-assets-tests.json'
await writeFile(new URL('../../evidence/'+name,import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify(report,null,2))
