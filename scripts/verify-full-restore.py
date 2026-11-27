#!/usr/bin/env python3
"""Restore an archive into a new isolated project, verify it, then remove only that project."""
from pathlib import Path
from datetime import datetime, timezone
import argparse, json, os, secrets, shutil, tarfile, subprocess, time, re, hashlib, urllib.request
from backup_common import ROOT, DOCKER, COMPOSE, DOCKER_ENV, client_command, run, inspect, environment, compose, sql, sql_summary, trigger_summary, sqlite_summary, file_hash, private_json

parser = argparse.ArgumentParser()
parser.add_argument('archive', type=Path)
args = parser.parse_args()
os.umask(0o077)
archive = args.archive.resolve()
if not archive.is_file(): raise SystemExit('备份文件不存在')
work = ROOT / '.restore-qa'
if work.exists(): raise SystemExit('已有恢复演练目录，请先核对其 owner.json')
work.mkdir(mode=0o700)
project = 'ea-restore-qa-' + secrets.token_hex(3)
private_json(work / 'owner.json', {'project': project, 'purpose': 'isolated restoration validation only'})
paused = []; source = None; started = False; source_before = None
inhibitor = subprocess.Popen(['/usr/bin/caffeinate','-i','-w',str(os.getpid())],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
report = {'checked_at':datetime.now(timezone.utc).isoformat(),'archive':archive.name,'project':project,'source_ledger_overwritten':False,'checks':[],'state':'failed'}
compose_args = None
def restored_compose(*extra):
    return run([COMPOSE,'-p',project,'--env-file',str(work / '.env'),'-f',str(ROOT / 'compose.yaml'),'-f',str(work / 'images.yaml'),*extra])
try:
    with tarfile.open(archive,'r:gz') as file:
        members=file.getmembers()
        if len(members)>100000 or sum(item.size for item in members)>10*1024**3: raise RuntimeError('备份超过本工具的安全解压范围')
        for member in members:
            parts=Path(member.name).parts
            if not parts or parts[0]!='snapshot' or member.name.startswith('/') or '..' in parts or not (member.isfile() or member.isdir()):
                raise RuntimeError('备份含不安全路径或链接')
            target=work.joinpath(*parts)
            if member.isdir(): target.mkdir(parents=True,exist_ok=True,mode=0o700)
            else:
                target.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
                with file.extractfile(member) as incoming, target.open('wb') as outgoing: shutil.copyfileobj(incoming,outgoing)
                target.chmod(0o600)
    snapshot=work / 'snapshot'
    manifest=json.loads((snapshot / 'manifest.json').read_text())
    if manifest['format']!=1: raise RuntimeError('不支持的备份格式')
    files={str(path.relative_to(snapshot)) for path in snapshot.rglob('*') if path.is_file() and path!=snapshot / 'manifest.json'}
    if files!=set(manifest['files']): raise RuntimeError('备份文件清单不一致')
    for name,expected in manifest['files'].items():
        if file_hash(snapshot / name)!=expected: raise RuntimeError('备份文件校验失败')
    assert sqlite_summary(snapshot / 'data/bridge/drafts.sqlite')==manifest['sqlite']
    report['checks'].append('archive_file_hashes_and_sqlite_integrity')
    # Never run archived compose files or scripts. Use this project's trusted compose with pinned images.
    images=manifest['images']
    for service in ['db','server','bridge','web']:
        if not re.fullmatch(r'sha256:[a-f0-9]{64}',images[service]): raise RuntimeError('镜像标识无效')
        run([DOCKER,'image','inspect',images[service]])
    (work / 'images.yaml').write_text('services:\n'+''.join(f'  {name}:\n    image: "{images[name]}"\n' for name in ['db','server','bridge','web']))
    old=dict(line.split('=',1) for line in (snapshot / 'config.env').read_text().splitlines() if '=' in line and not line.startswith('#'))
    currency=manifest.get('currency',old.get('BOOK_CURRENCY','CNY'))
    if currency not in ['CNY','JPY']:raise RuntimeError('备份币种无效')
    values={key:old[key] for key in ['TRIAL_USERNAME','TRIAL_PASSWORD']}
    values.update(DB_PASSWORD=secrets.token_hex(24),MOBILE_TOKEN=secrets.token_urlsafe(32),TRIAL_PORT='10689',TRIAL_BIND='127.0.0.1',DATA_DIR='./.restore-qa/runtime/data',CLOUDFLARE_ACCOUNT_ID='',CLOUDFLARE_API_TOKEN='',BOOK_CURRENCY=currency)
    if any('\n' in value or '\r' in value for value in values.values()): raise RuntimeError('恢复配置格式无效')
    (work / '.env').write_text(''.join(f'{key}={value}\n' for key,value in values.items())); (work / '.env').chmod(0o600)
    shutil.copytree(snapshot / 'data',work / 'runtime/data')
    # Keep memory use bounded while the second Java/MySQL stack boots, preserving the source's running state.
    if manifest['project']=='easyaccounts-trial': source=environment(False)
    elif manifest['project']=='easyaccounts-jpy': source=environment(False,'jpy')
    elif (ROOT / '.qa/owner.json').exists():
        candidate=environment(True)
        if candidate[2]==manifest['project']: source=candidate
    if source:
        source_path,_,source_project,_=source
        for service in ['server','bridge']:
            if inspect(f'{source_project}-{service}-1',source_project)['State']['Running']: paused.append(service)
        if paused: compose(source_path,source_project,'stop','-t','45',*paused)
        source_before=sql_summary(f'{source_project}-db-1')
    started=True; restored_compose('up','-d','--no-build','db')
    deadline=time.monotonic()+120
    while time.monotonic()<deadline:
        inspect(f'{project}-db-1',project)
        try:
            if sql(f'{project}-db-1','SELECT 1;')=='1': break
        except RuntimeError: pass
        time.sleep(1)
    else: raise RuntimeError('隔离恢复数据库未就绪')
    with (snapshot / 'ledger.sql').open('rb') as incoming:
        command,client_env=client_command(f'{project}-db-1','mysql')
        result=subprocess.run(command+['--protocol=TCP','-h127.0.0.1','-uroot','yd_jz'],env=client_env,stdin=incoming,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        if result.returncode:
            private_json(ROOT / 'evidence/restore-error.private.json',{'stage':'mysql_import','stderr':result.stderr.decode(errors='replace')})
            raise RuntimeError('隔离恢复 SQL 导入失败；本地诊断已保留')
    assert sql_summary(f'{project}-db-1')==manifest['mysql'], '恢复后的 MySQL 行数或校验和不一致'
    if 'triggers' in manifest:
        assert trigger_summary(f'{project}-db-1')==manifest['triggers'], '恢复后的数据库金额校验规则不一致'
        report['checks'].append('database_trigger_definitions_exactly_restored')
    assert sqlite_summary(work / 'runtime/data/bridge/drafts.sqlite')==manifest['sqlite']
    report['checks'] += ['mysql_all_table_rows_and_checksums','drafts_history_and_budgets_exactly_restored']
    print('账本、草稿、预算和附件已在隔离环境恢复并核对。',flush=True)
    restored_compose('up','-d','--no-build')
    deadline=time.monotonic()+180; token=None
    while time.monotonic()<deadline:
        try:
            payload=json.dumps({'username':values['TRIAL_USERNAME'],'password':hashlib.md5(values['TRIAL_PASSWORD'].encode()).hexdigest()}).encode()
            request=urllib.request.Request('http://127.0.0.1:10689/api/auth/login',data=payload,headers={'Content-Type':'application/json'})
            with urllib.request.urlopen(request,timeout=5) as response: body=json.load(response)
            if body.get('code')==0: token=body['data']['token'];break
        except Exception: pass
        time.sleep(2)
    if not token: raise RuntimeError('恢复后的账本登录未通过验证')
    request=urllib.request.Request('http://127.0.0.1:10689/api/account/getAccount',headers={'Authorization':token})
    with urllib.request.urlopen(request,timeout=10) as response: assert json.load(response)['code']==0
    has_budgets=any(row['table']=='budgets' for row in (manifest['sqlite'] or []))
    target='/overview/2026-10' if has_budgets else '/options'
    request=urllib.request.Request('http://127.0.0.1:10689/shortcut/api'+target,headers={'Authorization':'Bearer '+values['MOBILE_TOKEN']})
    with urllib.request.urlopen(request,timeout=15) as response:
        body=json.load(response);assert body['ok']
        if has_budgets: assert body['month']=='2026-10' and body['currency']==currency
    report['checks'].append('restored_login_and_dashboard_run' if has_budgets else 'restored_login_and_screenshot_service_run')
    if source:
        assert sql_summary(f'{source[2]}-db-1')==source_before, '源账本在演练期间发生变化'
        report['checks'].append('source_ledger_unchanged')
        status_path=source[3] / 'bridge/backup-status.json'
        if status_path.exists():
            status=json.loads(status_path.read_text())
            if status.get('archive')==manifest['archive']:
                status['restore_verified_at']=datetime.now(timezone.utc).isoformat();private_json(status_path,status)
    report['state']='passed'; report['currency']=currency; report['mysql_tables']=len(manifest['mysql']); report['sqlite_tables']=len(manifest['sqlite'] or []); report['database_triggers']=len(manifest.get('triggers',[]))
finally:
    try:
        if started:
            inspect(f'{project}-db-1',project)
            restored_compose('down','--volumes')
    finally:
        if source and paused: compose(source[0],source[2],'start',*paused)
        private_json(ROOT / 'evidence/full-restore-tests.json',report)
        shutil.rmtree(work);inhibitor.terminate()
print(json.dumps(report,indent=2,ensure_ascii=False))
