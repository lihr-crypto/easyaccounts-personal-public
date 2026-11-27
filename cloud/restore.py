#!/usr/bin/env python3
"""Import into an EMPTY cloud database and verify before starting the application."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

ROOT = Path(__file__).resolve().parent
PROJECT = os.environ.get('CLOUD_PROJECT', 'easyaccounts-cloud')
if not re.fullmatch(r'easyaccounts-cloud|ea-cloud-qa-[a-f0-9]{6}', PROJECT):
    raise SystemExit('无效的云端项目名称')
COMPOSE = ['docker', 'compose', '-p', PROJECT, '--env-file', str(ROOT / '.env'),
           '-f', str(ROOT / 'compose.yaml')]


def run(args, **kwargs):
    result = subprocess.run(COMPOSE + args, cwd=ROOT, capture_output=True, **kwargs)
    if result.returncode:
        raise RuntimeError('云端容器操作失败；没有启动应用写入')
    return result.stdout


def sql(query):
    return run(['exec', '-T', 'db', 'sh', '-c',
                'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --protocol=TCP -h127.0.0.1 '
                '-uroot --default-character-set=utf8mb4 -N -B yd_jz'],
               input=query.encode()).decode().strip()


def restore():
    migration = ROOT / 'migration'
    manifest = json.loads((migration / 'manifest.json').read_text())
    payload = (migration / 'ledger.sql').read_bytes()
    if manifest.get('currency') != 'JPY' or hashlib.sha256(payload).hexdigest() != manifest['files']['ledger.sql']:
        raise RuntimeError('SQL 文件校验或日元标识失败')
    for path in (ROOT / 'runtime/data').rglob('*'):
        if path.is_symlink():
            raise RuntimeError('迁移数据包含符号链接')
    expected_files = {name[5:]: digest for name, digest in manifest['files'].items() if name.startswith('data/')}
    actual_files = {str(path.relative_to(ROOT / 'runtime/data')): hashlib.sha256(path.read_bytes()).hexdigest()
                    for path in (ROOT / 'runtime/data').rglob('*') if path.is_file()}
    if actual_files != expected_files:
        raise RuntimeError('草稿、预算、附件或登录文件校验失败；尚未写入目标数据库')
    # Refuse restoration while any application container can write to this DB.
    running = run(['ps', '--status', 'running', '--services']).decode().splitlines()
    if any(service in running for service in ['server', 'bridge', 'web']):
        raise RuntimeError('应用仍运行；恢复仅允许全新数据库，停止应用后也不会覆盖非空库')
    run(['up', '-d', 'db'])
    deadline = time.monotonic() + 180
    while True:
        try:
            if sql('SELECT 1;') == '1':
                break
        except RuntimeError:
            pass
        if time.monotonic() >= deadline:
            raise RuntimeError('数据库尚未就绪')
        time.sleep(2)
    if sql("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='yd_jz';") != '0':
        raise RuntimeError('目标数据库非空，拒绝覆盖；源账本保持不变')
    run(['exec', '-T', 'db', 'sh', '-c',
         'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --protocol=TCP -h127.0.0.1 '
         '-uroot --default-character-set=utf8mb4 yd_jz'], input=payload)
    names = sql("SELECT table_name FROM information_schema.tables WHERE table_schema='yd_jz' "
                "AND table_type='BASE TABLE' ORDER BY table_name;").splitlines()
    actual = []
    for name in names:
        if not re.fullmatch(r'[A-Za-z0-9_]+', name):
            raise RuntimeError('数据表名称无效')
        result = sql(f'SELECT COUNT(*) FROM `{name}`; CHECKSUM TABLE `{name}` EXTENDED;').splitlines()
        actual.append({'table': name, 'rows': int(result[0]), 'checksum': result[1].split('\t')[-1]})
    if [(row['table'], row['rows']) for row in actual] != [(row['table'], row['rows']) for row in manifest['mysql']]:
        (migration / 'table-mismatch.json').write_text(json.dumps(actual, indent=2) + '\n')
        raise RuntimeError('恢复后的数据表或行数不一致；应用仍未启动，请保留此库复核')
    logical = []
    queries = ["SET SESSION time_zone='+00:00';", 'START TRANSACTION READ ONLY;']
    for table in manifest['mysql_logical']:
        if not re.fullmatch(r'[A-Za-z0-9_]+', table['table']) or any(not re.fullmatch(r'[A-Za-z0-9_]+', name) for name in table['columns']):
            raise RuntimeError('逻辑校验列名无效')
        cells = ','.join(f'IF(`{name}` IS NULL,NULL,HEX(CAST(`{name}` AS BINARY)))' for name in table['columns'])
        queries += [f"SELECT 'table:{table['table']}';", f"SELECT JSON_ARRAY({cells}) FROM `{table['table']}`;"]
    queries.append('COMMIT;')
    by_name = {table['table']: table for table in manifest['mysql_logical']}
    current = None
    for line in sql('\n'.join(queries)).splitlines():
        if line.startswith('table:'):
            current = {'table': line[6:], 'columns': by_name[line[6:]]['columns'], 'encoded_rows': []}
            logical.append(current)
        elif current is not None:
            current['encoded_rows'].append(json.dumps(json.loads(line), separators=(',', ':')))
        else:
            raise RuntimeError('逻辑数据校验结果无效')
    for table in logical:
        rows = sorted(table.pop('encoded_rows'))
        table['rows'] = len(rows)
        table['sha256'] = hashlib.sha256('\n'.join(rows).encode()).hexdigest()
    if logical != manifest['mysql_logical']:
        (migration / 'logical-mismatch.json').write_text(json.dumps(logical, indent=2) + '\n')
        raise RuntimeError('恢复后的逐表内容摘要不一致；应用未启动，保留目标库复核')
    output = sql("SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION,SHA2(ACTION_STATEMENT,256) "
                 "FROM information_schema.triggers WHERE TRIGGER_SCHEMA='yd_jz' ORDER BY TRIGGER_NAME;")
    triggers = [dict(zip(['trigger', 'table', 'timing', 'event', 'sha256'], line.split('\t')))
                for line in output.splitlines() if line]
    if triggers != manifest.get('triggers', []):
        raise RuntimeError('数据库日元校验规则不一致')
    report = {'state': 'database_restored_application_not_started', 'currency': 'JPY',
              'mysql_tables': len(actual), 'triggers': len(triggers), 'project': PROJECT,
              'source_overwritten': False, 'remote_access_verified': False,
              'all_table_contents_verified': True}
    (migration / 'restore-result.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    restore()
