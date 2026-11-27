#!/usr/bin/env python3
"""Run a prepared copy on ARM; source apps pause briefly and are restored in finally."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import time
import sqlite3
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from backup_common import DOCKER, DOCKER_ENV, compose, environment, inspect, private_json, sql_summary, sqlite_summary

work = ROOT / '.cloud-qa'
bundle = work / 'bundle'
if not bundle.is_dir() or (work / 'owner.json').exists():
    raise SystemExit('需先准备新的 .cloud-qa/bundle，已有 owner.json 时先核对上次测试状态')
project = 'ea-cloud-qa-' + secrets.token_hex(3)
private_json(work / 'owner.json', {'project': project, 'purpose': 'isolated native cloud restoration validation'})
cloud = bundle / 'cloud'
env_path = cloud / '.env'
values = dict(line.split('=', 1) for line in env_path.read_text().splitlines() if '=' in line and not line.startswith('#'))
values['LOCAL_PORT'] = '10688'
env_path.write_text(''.join(f'{key}={value}\n' for key, value in values.items()))
env_path.chmod(0o600)
command = [DOCKER, 'compose', '-p', project, '--env-file', str(env_path), '-f', str(cloud / 'compose.yaml')]
env = dict(DOCKER_ENV, CLOUD_PROJECT=project)
paused = []
started = False
report = {'checked_at': datetime.now(timezone.utc).isoformat(), 'state': 'failed',
          'cloud_deployed': False, 'physical_iphone_verified': False, 'checks': []}


def execute(args, **kwargs):
    result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, **kwargs)
    if result.returncode:
        (work / 'error.private.log').write_bytes(result.stderr + result.stdout)
        raise RuntimeError('隔离验证失败，诊断保留在 .cloud-qa/error.private.log')
    return result.stdout


def request(path, token=None, data=None, user_agent=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = token
    if user_agent:
        headers['User-Agent'] = user_agent
    incoming = urllib.request.Request('http://127.0.0.1:10688' + path, headers=headers,
                                     data=json.dumps(data).encode() if data is not None else None)
    with urllib.request.urlopen(incoming, timeout=15) as response:
        return response, response.read()


def live_sqlite_summary(path):
    # A read-only SQLite backup includes committed WAL rows without checkpointing the source.
    destination = work / ('source-sqlite-' + secrets.token_hex(3) + '.sqlite')
    source = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    copied = sqlite3.connect(destination)
    try:
        source.backup(copied)
    finally:
        copied.close()
        source.close()
    try:
        return sqlite_summary(destination)
    finally:
        destination.unlink()


try:
    baseline = []
    for profile in ['jpy', 'cny']:
        path, _, source_project, data = environment(False, profile)
        baseline.append((source_project, sql_summary(source_project + '-db-1'),
                         live_sqlite_summary(data / 'bridge/drafts.sqlite')))
        running = [service for service in ['server', 'bridge']
                   if inspect(source_project + '-' + service + '-1', source_project)['State']['Running']]
        if running:
            paused.append((path, source_project, running))
            compose(path, source_project, 'stop', '-t', '45', *running)
    # Local native client has the same version/digest; tagging does not alter source containers.
    execute([DOCKER, 'tag', 'mysql@sha256:213bbfaf699693a40a20a12bb4342d2589a15a3dc7153db698eaed252a92458e', 'mysql:8.0.46'])
    execute(command + ['config', '--quiet'])
    started = True
    # Run the exact portable restoration script included in the migration bundle.
    restored = execute([sys.executable, str(cloud / 'restore.py')])
    report['database_restoration'] = json.loads(restored)
    report['checks'].append('18_mysql_tables_logical_contents_and_4_jpy_triggers_restored')
    # A second import must refuse this nonempty database.
    second = subprocess.run([sys.executable, str(cloud / 'restore.py')], env=env,
                            cwd=ROOT, capture_output=True)
    if second.returncode == 0 or '目标数据库非空'.encode() not in second.stderr:
        raise RuntimeError('重复恢复没有拒绝非空数据库')
    report['checks'].append('nonempty_database_restore_refused')
    execute(command + ['up', '-d', '--no-build'])
    deadline = time.monotonic() + 180
    login = None
    while time.monotonic() < deadline:
        try:
            _, body = request('/api/auth/login', data={'username': values['TRIAL_USERNAME'],
                             'password': hashlib.md5(values['TRIAL_PASSWORD'].encode()).hexdigest()})
            result = json.loads(body)
            if result.get('code') == 0:
                login = result['data']['token']
                break
        except Exception:
            pass
        time.sleep(2)
    if not login:
        execute(command + ['logs', '--tail', '80', 'server'])
        raise RuntimeError('ARM 应用登录尚未就绪')
    report['checks'].append('original_ledger_login_preserved')
    response, page = request('/', user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari')
    if response.status != 200 or b'/shortcut/home' in page or b'/assets/mobile-' not in page:
        raise RuntimeError('手机首页未保留原版 EasyAccounts')
    report['checks'].append('original_mobile_vue_entry_restored')
    _, body = request('/api/account/getAccount', token=login)
    if json.loads(body)['code'] != 0:
        raise RuntimeError('原版账户接口失败')
    _, body = request('/shortcut/api/overview/2026-10', token='Bearer ' + values['MOBILE_TOKEN'])
    overview = json.loads(body)
    if not overview['ok'] or overview['currency'] != 'JPY' or len(overview['accounts']) != 3:
        raise RuntimeError('日元总览不一致')
    if overview['budget']['total']['limit'] != '190000.00':
        raise RuntimeError('用户的月度预算未完整恢复')
    if overview['budget']['allocation_plan']['planned_total'] != '250000.00' or overview['budget']['allocation_plan']['total'] != '60000.00':
        raise RuntimeError('NISA 与储蓄资金计划未完整恢复')
    report['checks'].append('jpy_budget_accounts_and_allocations_load')
    images = {}
    for service in ['db', 'server', 'bridge', 'web']:
        data = json.loads(execute([DOCKER, 'inspect', project + '-' + service + '-1']))[0]
        image = json.loads(execute([DOCKER, 'image', 'inspect', data['Image']]))[0]
        if image['Architecture'] != 'arm64':
            raise RuntimeError('运行服务不是原生 ARM')
        images[service] = image['Id']
    report['images'] = images
    report['checks'].append('all_four_services_run_native_arm64')
    # Sensitive source folders must never be downloadable.
    for route in ['/resources/auth/secret.key', '/resources/bridge/drafts.sqlite', '/resources/sql/test.sql']:
        try:
            request(route)
            raise RuntimeError('私有目录未被阻止')
        except urllib.error.HTTPError as error:
            if error.code != 403:
                raise
    report['checks'].append('private_auth_sql_and_sqlite_download_blocked')
    _, body = request('/shortcut/api/options', token='Bearer ' + values['MOBILE_TOKEN'])
    options = json.loads(body)
    cash = next(row['id'] for row in options['accounts'] if '现金' in row['name'])
    category = next(row['id'] for row in options['categories'] if row['actionId'] == options['actionIds']['expense'])
    _, body = request('/shortcut/api/drafts/manual', token='Bearer ' + values['MOBILE_TOKEN'], data={})
    draft_id = json.loads(body)['draft_id']
    payload = {'draft_id': draft_id, 'confirmed': True, 'merchant': 'ARM QA generated test',
               'amount': '650.50', 'currency': 'JPY', 'date': '2026-10-15',
               'type': 'expense', 'account_id': cash, 'category_id': category, 'note': 'generated isolated test'}
    try:
        request('/shortcut/api/transactions', token='Bearer ' + values['MOBILE_TOKEN'], data=payload)
        raise RuntimeError('ARM 服务错误地接受小数日元')
    except urllib.error.HTTPError as error:
        if error.code != 400:
            raise
    payload['amount'] = '650'
    request('/shortcut/api/transactions', token='Bearer ' + values['MOBILE_TOKEN'], data=payload)
    _, body = request('/shortcut/api/transactions', token='Bearer ' + values['MOBILE_TOKEN'],
                      data={'draft_id': draft_id, 'confirmed': True, 'retry': True})
    if not json.loads(body)['duplicate']:
        raise RuntimeError('重复提交未保持幂等')
    _, body = request('/shortcut/api/overview/2026-10', token='Bearer ' + values['MOBILE_TOKEN'])
    after = json.loads(body)
    if after['spent'] != '650.00' or next(row['balance'] for row in after['accounts'] if row['id'] == cash) != '-650.00':
        raise RuntimeError('ARM 记账金额或余额不一致')
    report['checks'].append('generated_650_jpy_saved_once_fractional_yen_refused')
    for source_project, mysql, sqlite in baseline:
        profile = 'jpy' if source_project == 'easyaccounts-jpy' else 'cny'
        _, _, _, source_data = environment(False, profile)
        if mysql != sql_summary(source_project + '-db-1') or sqlite != live_sqlite_summary(source_data / 'bridge/drafts.sqlite'):
            raise RuntimeError('源账本发生变化')
    report['checks'].append('both_source_ledgers_unchanged')
    report['state'] = 'passed_native_arm_restore_cloud_account_pending'
finally:
    try:
        if started:
            execute(command + ['down', '--volumes'])
    finally:
        for path, source_project, running in paused:
            compose(path, source_project, 'start', *running)
        private_json(ROOT / 'evidence/cloud-native-restore-tests.json', report)
        if report['state'].startswith('passed'):
            shutil.rmtree(work)
print(json.dumps(report, ensure_ascii=False, indent=2))
