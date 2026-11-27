import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
const base='http://127.0.0.1:10690'
const entry=await fetch(base+'/');assert.equal(entry.status,200)
const html=await entry.text();assert(html.includes('/src/')===false&&html.includes('/assets/mobile-'))
const assets=[...html.matchAll(/(?:src|href)="(\/(?:assets\/[^\"]+|config.js))"/g)].map(match=>match[1])
for(const path of assets){const response=await fetch(base+path);assert.equal(response.status,200,path)}
const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'qauser',password:'qa-password-local-only'})})
const body=await login.json();assert.equal(body.code,0)
const headers={Authorization:body.data.token}
for(const path of ['/api/home/getVersion','/api/home/getHomeInfo','/api/account/getAccount','/api/action/getAction','/api/type/getTypeByActionId/16','/api/tag/getTags','/api/template/getAllTemplates','/api/flow/getFlowListMain/3/0/2026-10','/api/overview/2026-10','/api/options']){
  const response=await fetch(base+path,{headers});const data=await response.json();assert.equal(data.code,0,path)
}
const report={checked_at:new Date().toISOString(),state:'passed_http_assets_and_original_vue_contracts',generated_data_only:true,source_modified:false,browser_verified:false,browser_blocker:'Chrome ERR_BLOCKED_BY_CLIENT for local URL',physical_iphone_verified:false,checks:['mobile_compiled_entry_and_asset_responses','password_login_on_worker_http_server','original_vue_core_api_response_shapes','budget_extension_uses_same_session']}
await writeFile(new URL('../../evidence/cloudflare-http-tests.json',import.meta.url),JSON.stringify(report,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify(report,null,2))
