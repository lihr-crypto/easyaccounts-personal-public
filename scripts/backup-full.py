#!/usr/bin/env python3
"""Complete local snapshot. Briefly stops only the selected app's server and bridge."""
from pathlib import Path
from datetime import datetime, timezone
import argparse, json, os, shutil, secrets, tarfile, subprocess
from backup_common import ROOT, DOCKER, DOCKER_ENV, CLIENT_IMAGE, client_command, environment, compose, inspect, sql_summary, logical_sql_summary, trigger_summary, sqlite_summary, checkpoint_copy, file_hash, private_json

parser = argparse.ArgumentParser()
parser.add_argument('--qa', action='store_true', help='Only the generated integration-test environment')
parser.add_argument('--profile',choices=['cny','jpy'],default='cny')
args = parser.parse_args()
os.umask(0o077)
env_path, values, project, data = environment(args.qa,args.profile)
destination = ROOT / ('.qa/backups' if args.qa else 'backups/jpy' if args.profile=='jpy' else 'backups')
destination.mkdir(parents=True,exist_ok=True); destination.chmod(0o700)
lock = destination / '.lock'
descriptor = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
os.write(descriptor, str(os.getpid()).encode()); os.close(descriptor)
now = datetime.now(timezone.utc)
name = 'easyaccounts-full-' + now.strftime('%Y%m%dT%H%M%SZ') + '-' + secrets.token_hex(3)
staging = destination / (name + '.partial')
archive = destination / (name + '.tar.gz')
temporary_archive = destination / (name + '.tar.gz.partial')
paused = []
inhibitor = subprocess.Popen(['/usr/bin/caffeinate', '-i', '-w', str(os.getpid())], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
status_path = data / 'bridge/backup-status.json'
previous_status = status_path.read_bytes() if status_path.exists() else None
completed = False
try:
    states = {service: inspect(f'{project}-{service}-1', project) for service in ['db','server','bridge','web']}
    if not states['db']['State']['Running']:
        raise RuntimeError('数据库未运行，无法创建完整备份')
    for service in ['server','bridge']:
        if states[service]['State']['Running']:
            paused.append(service)
    if paused:
        print('正在暂停账本写入并创建一致备份…', flush=True)
        compose(env_path, project, 'stop', '-t', '45', *paused)
    staging.mkdir()
    created_at = now.isoformat()
    status_path.parent.mkdir(exist_ok=True)
    private_json(status_path, {'created_at': created_at, 'archive': archive.name, 'restore_verified_at': None})
    # Reject links instead of accidentally archiving files outside this application's data directory.
    for path in data.rglob('*'):
        if path.is_symlink():
            raise RuntimeError('数据目录包含符号链接，请先核对备份范围')
    shutil.copytree(data, staging / 'data')
    checkpoint_copy(staging / 'data/bridge/drafts.sqlite')
    shutil.copy2(env_path, staging / 'config.env')
    (staging / 'configuration').mkdir()
    for filename in ['compose.yaml','nginx.conf']:
        shutil.copy2(ROOT / filename,staging / 'configuration' / filename)
    for folder in ['bridge','backend-extension']:
        shutil.copytree(ROOT / folder,staging / 'application' / folder,ignore=shutil.ignore_patterns('data','node_modules','__pycache__'))
    with (staging / 'ledger.sql').open('wb') as output:
        command,client_env=client_command(f'{project}-db-1','mysqldump')
        result = subprocess.run(command+['--protocol=TCP','-h127.0.0.1','-uroot','--single-transaction','--routines','--triggers','--hex-blob','--set-gtid-purged=OFF','--no-tablespaces','yd_jz'],
            env=client_env, stdout=output, stderr=subprocess.PIPE)
        if result.returncode:
            raise RuntimeError('账本 SQL 备份失败')
    if (staging / 'ledger.sql').stat().st_size < 100:
        raise RuntimeError('账本 SQL 备份不完整')
    manifest = {'format': 1, 'created_at': created_at, 'archive': archive.name, 'project': project,'currency':values.get('BOOK_CURRENCY','CNY'),'backup_client_image':CLIENT_IMAGE,
        'images': {service: value['Image'] for service,value in states.items()},
        'mysql': sql_summary(f'{project}-db-1'), 'mysql_logical':logical_sql_summary(f'{project}-db-1'), 'triggers':trigger_summary(f'{project}-db-1'), 'sqlite': sqlite_summary(staging / 'data/bridge/drafts.sqlite'),
        'files': {str(path.relative_to(staging)): file_hash(path) for path in sorted(staging.rglob('*')) if path.is_file()}}
    private_json(staging / 'manifest.json', manifest)
    with tarfile.open(temporary_archive, 'w:gz') as file:
        file.add(staging, arcname='snapshot')
    temporary_archive.chmod(0o600); temporary_archive.replace(archive)
    completed = True
    print(f'完整备份已保存：{archive.relative_to(ROOT)}', flush=True)
finally:
    if not completed:
        if previous_status is not None:
            status_path.write_bytes(previous_status); status_path.chmod(0o600)
        elif status_path.exists():
            status_path.unlink()
    try:
        if paused:
            compose(env_path, project, 'start', *paused)
            print('原账本服务已恢复运行。', flush=True)
    finally:
        if staging.exists(): shutil.rmtree(staging)
        if temporary_archive.exists(): temporary_archive.unlink()
        lock.unlink(); inhibitor.terminate()
