// Run by the user after signing into their personal Tailscale account on Mac and iPhone.
import {existsSync} from 'node:fs'
import {readFile,writeFile,chmod} from 'node:fs/promises'
import {execFileSync,spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../',import.meta.url))
const candidates=['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/usr/local/bin/tailscale','/opt/homebrew/bin/tailscale',`${process.env.HOME}/homebrew/bin/tailscale`]
const binary=candidates.find(path=>existsSync(path))
if(!binary)throw new Error('请先安装 Tailscale 并登录你的个人账号。')
const json=args=>JSON.parse(execFileSync(binary,args,{encoding:'utf8',timeout:15000}))
const status=json(['status','--json'])
if(status.BackendState!=='Running'||!status.Self?.DNSName)throw new Error('请在 Mac 的 Tailscale 中完成登录，并确认连接开启。')
const name=status.Self.DNSName.replace(/\.$/,'')
if(!/^[a-z0-9.-]+\.ts\.net$/.test(name))throw new Error('没有有效的私人 HTTPS 主机名，请检查 MagicDNS。')
const existing=json(['serve','status','--json'])
if(Object.values(existing.AllowFunnel||{}).some(Boolean))throw new Error('此节点有公网 Funnel 配置，未覆盖。请先单独检查远程方案。')
if(existing.TCP?.['443']&&(existing.TCP['443'].TCPForward||existing.TCP['443'].HTTPS===false))throw new Error('443 端口已有其他服务，未覆盖。')
for(const site of Object.values(existing.Web||{})){
  const route=site.Handlers?.['/'];if(route&&route.Proxy!=='http://127.0.0.1:10670')throw new Error('已有其他 Serve 服务，未覆盖其入口。')
}
const health=await (await fetch('http://127.0.0.1:10670/shortcut/api/health')).json()
if(!health.ok||health.currency!=='JPY')throw new Error('日元账本未就绪，未启用远程连接。')
console.log('仅在你的私人 Tailscale 网络中提供日元账本的 HTTPS 入口。若需要启用 HTTPS，请按 Tailscale 提示在自己的浏览器确认。')
const result=spawnSync(binary,['serve','--bg','--https=443','http://127.0.0.1:10670'],{stdio:'inherit'})
if(result.status!==0)throw new Error('私人 HTTPS 尚未完成配置。')
const config=json(['serve','status','--json'])
const correct=Object.values(config.Web||{}).some(site=>site.Handlers?.['/']?.Proxy==='http://127.0.0.1:10670')
if(!correct||Object.values(config.AllowFunnel||{}).some(Boolean))throw new Error('远程配置未通过检查。')
const url='https://'+name+'/'
const envPath=root+'.env.jpy',source=await readFile(envPath,'utf8')
const lines=source.split('\n').filter(line=>line&&!line.startsWith('TRIAL_BIND='))
lines.push('TRIAL_BIND=127.0.0.1');await writeFile(envPath,lines.join('\n')+'\n');await chmod(envPath,0o600)
const dockerEnv={...process.env,DOCKER_CONFIG:root+'.docker',DOCKER_HOST:`unix://${process.env.HOME}/.colima/easyaccounts/docker.sock`}
execFileSync('docker-compose',['-p','easyaccounts-jpy','--env-file','.env.jpy','-f','compose.yaml','up','-d','--no-build','--no-deps','--force-recreate','web'],{cwd:root,env:dockerEnv,stdio:'inherit'})
const env=Object.fromEntries(lines.map(line=>{const index=line.indexOf('=');return[line.slice(0,index),line.slice(index+1)]}))
const secureHealth=await (await fetch(url+'shortcut/api/health',{signal:AbortSignal.timeout(15000)})).json()
if(!secureHealth.ok||secureHealth.currency!=='JPY')throw new Error('HTTPS 入口尚未连通，请确认 Tailscale 已连接后重试。')
const session=await fetch(url+'shortcut/api/session',{method:'POST',headers:{Origin:url.slice(0,-1),'Content-Type':'application/json'},body:JSON.stringify({token:env.MOBILE_TOKEN}),signal:AbortSignal.timeout(15000)})
if(!session.ok||!session.headers.get('set-cookie')?.includes('Secure'))throw new Error('HTTPS 登录校验未通过，请保留配置交给我排查。')
const month=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,7)
const dashboard=await fetch(url+'shortcut/api/overview/'+month,{headers:{Cookie:session.headers.get('set-cookie').split(';')[0]},signal:AbortSignal.timeout(30000)})
const overview=await dashboard.json()
if(!dashboard.ok||!overview.ok||overview.currency!=='JPY')throw new Error('私人 HTTPS 已配置，但总览尚未就绪，请稍后重试；未标记为已通过。')
const report={checked_at:new Date().toISOString(),mode:'private_tailscale_serve',url,mac_configured:true,https_health_and_login_verified:true,https_dashboard_verified:true,iphone_cellular_verified:false,public_funnel:false}
await writeFile(root+'evidence/remote-access.private.json',JSON.stringify(report,null,2)+'\n');await chmod(root+'evidence/remote-access.private.json',0o600)
const notes=root+'evidence/jpy-access.md'
await writeFile(notes,(await readFile(notes,'utf8'))+`\n## 私人远程入口\n\n${url}\n\nMac 和 iPhone 登录同一个个人 Tailscale 账号，并开启连接。Mac 需保持运行；尚未观察 iPhone 关闭 Wi-Fi 后的真实连通验证。\n`);await chmod(notes,0o600)
console.log('私人远程地址：'+url)
