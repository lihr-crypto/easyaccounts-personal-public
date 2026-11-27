#!/usr/bin/env python3
"""Prepare a private portable bundle from a verified JPY backup; no remote writes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from backup_common import file_hash, sqlite_summary, sql_summary, logical_sql_summary


def extract_verified(archive, destination):
    with tarfile.open(archive, 'r:gz') as file:
        members = file.getmembers()
        if len(members) > 100000 or sum(item.size for item in members) > 10 * 1024**3:
            raise ValueError('备份超过可接受范围')
        paths = set()
        for member in members:
            parts = Path(member.name).parts
            if (not parts or parts[0] != 'snapshot' or member.name.startswith('/')
                    or '..' in parts or member.name in paths
                    or not (member.isfile() or member.isdir())):
                raise ValueError('备份包含不安全路径、重复文件或链接')
            paths.add(member.name)
            target = destination.joinpath(*parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True, mode=0o700)
            else:
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                with file.extractfile(member) as incoming, target.open('xb') as outgoing:
                    shutil.copyfileobj(incoming, outgoing)
                target.chmod(0o600)
    snapshot = destination / 'snapshot'
    manifest = json.loads((snapshot / 'manifest.json').read_text())
    if manifest['format'] != 1 or manifest.get('currency') != 'JPY':
        raise ValueError('仅迁移已明确标记为 JPY 的完整备份')
    actual = {str(p.relative_to(snapshot)) for p in snapshot.rglob('*')
              if p.is_file() and p != snapshot / 'manifest.json'}
    if actual != set(manifest['files']):
        raise ValueError('备份文件清单不一致')
    for name, expected in manifest['files'].items():
        if file_hash(snapshot / name) != expected:
            raise ValueError('备份文件校验失败')
    if sqlite_summary(snapshot / 'data/bridge/drafts.sqlite') != manifest['sqlite']:
        raise ValueError('草稿或预算内容不一致')
    return snapshot, manifest


def prepare(archive, output):
    archive = Path(archive).resolve()
    output = Path(output).absolute()
    if not archive.is_file() or output.exists() or output.is_symlink():
        raise ValueError('备份不存在或目标目录已存在；不会覆盖已有数据')
    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    output.mkdir(mode=0o700)
    staging = output / '.extract'
    try:
        snapshot, manifest = extract_verified(archive, staging)
        if 'mysql_logical' not in manifest:
            if not manifest['mysql']:
                manifest['mysql_logical'] = []
            else:
                # Older archives lack a version-independent digest. Only supplement it
                # when the current source EXACTLY matches the archived rows/checksums.
                if manifest.get('project') != 'easyaccounts-jpy':
                    raise ValueError('旧备份缺少跨版本内容摘要，请先生成新版完整备份')
                container = 'easyaccounts-jpy-db-1'
                if sql_summary(container) != manifest['mysql']:
                    raise ValueError('源账本已有变化，请生成新版完整备份再准备迁移')
                manifest['mysql_logical'] = logical_sql_summary(container)
                if sql_summary(container) != manifest['mysql']:
                    raise ValueError('源账本在准备时变化，请重新备份')
        old = dict(line.split('=', 1) for line in (snapshot / 'config.env').read_text().splitlines()
                   if '=' in line and not line.startswith('#'))
        values = {key: old[key] for key in ['TRIAL_USERNAME', 'TRIAL_PASSWORD']}
        values.update(DB_PASSWORD=secrets.token_hex(24), MOBILE_TOKEN=secrets.token_urlsafe(32),
                      LOCAL_PORT='10680', DATA_DIR='./runtime/data')
        if any(not value or '\n' in value or '\r' in value or '$' in value
               or '#' in value or '"' in value or "'" in value for value in values.values()):
            raise ValueError('凭据含不支持的环境文件字符；需单独核对后迁移')
        # Build only the current trusted code; do not execute archived application files.
        for folder in ['cloud', 'bridge', 'backend-extension']:
            shutil.copytree(ROOT / folder, output / folder,
                            ignore=shutil.ignore_patterns('runtime', 'bundles', '.env',
                                                         '__pycache__', 'node_modules'))
        shutil.copy2(ROOT / '.dockerignore', output / '.dockerignore')
        runtime = output / 'cloud/runtime'
        runtime.mkdir(mode=0o700)
        shutil.copytree(snapshot / 'data', runtime / 'data')
        (output / 'cloud/.env').write_text(''.join(f'{key}={value}\n' for key, value in values.items()))
        (output / 'cloud/.env').chmod(0o600)
        migration = output / 'cloud/migration'
        migration.mkdir(mode=0o700)
        shutil.copy2(snapshot / 'ledger.sql', migration / 'ledger.sql')
        (migration / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
        (migration / 'source.json').write_text(json.dumps({
            'archive': archive.name, 'sha256': file_hash(archive),
            'source_modified': False, 'deployed_to_cloud': False,
            'connection_code_rotated': True, 'database_password_rotated': True,
        }, indent=2) + '\n')
        for path in output.rglob('*'):
            path.chmod(0o700 if path.is_dir() else 0o600)
        return {'output': str(output), 'currency': 'JPY',
                'source_modified': False, 'deployed_to_cloud': False,
                'mysql_tables': len(manifest['mysql']), 'sqlite_tables': len(manifest['sqlite'])}
    except Exception:
        shutil.rmtree(output)
        raise
    finally:
        if staging.exists():
            shutil.rmtree(staging)


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('archive', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(args.archive, args.output), ensure_ascii=False, indent=2))
