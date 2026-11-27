#!/usr/bin/env python3
"""Prepare verified private D1 import SQL. Never uploads or changes the source ledger."""
from datetime import datetime, timezone
from decimal import Decimal
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from backup_common import sql, sql_summary, sqlite_summary, file_hash
spec = importlib.util.spec_from_file_location('cloud_prepare', ROOT / 'cloud/prepare.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


def literal(value):
    if value is None: return 'NULL'
    if isinstance(value, int): return str(value)
    if '\x00' in value: raise ValueError('不支持含 NUL 的文本')
    return "'" + value.replace("'", "''").replace('\n', "'||char(10)||'").replace('\r', "'||char(13)||'") + "'"


def yen(value):
    amount = Decimal(str(value or '0'))
    if not amount.is_finite() or amount != amount.to_integral_value() or abs(amount)>999999999999:
        raise ValueError('源账本包含小数日元或超范围金额，不能自动转换')
    return int(amount)


def boolean(value):
    if value is None: return 0
    if isinstance(value, str) and value in ['\x00','\x01']: return ord(value)
    return int(value)


def table_rows(table):
    names = sql('easyaccounts-jpy-db-1',f"SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema='yd_jz' AND TABLE_NAME='{table}' ORDER BY ORDINAL_POSITION;").splitlines()
    if not all(re.fullmatch(r'[A-Za-z0-9_]+', name) for name in names): raise ValueError('列名无效')
    cells = ','.join(f'IF(`{name}` IS NULL,NULL,HEX(CAST(`{name}` AS BINARY)))' for name in names)
    raw = sql('easyaccounts-jpy-db-1',f"SET SESSION time_zone='+00:00'; SELECT JSON_ARRAY({cells}) FROM `{table}` ORDER BY id;")
    return [dict(zip(names,[None if value is None else bytes.fromhex(value).decode('utf8') for value in json.loads(line)])) for line in raw.splitlines()]


def prepare(archive, output):
    output=Path(output).absolute()
    if output.exists() or output.is_symlink(): raise ValueError('目标目录已存在，不覆盖')
    os.umask(0o077)
    output.mkdir(parents=True,mode=0o700)
    try:
        with tempfile.TemporaryDirectory(prefix='ea-d1-verified-',dir=output) as temporary:
            snapshot,manifest=helper.extract_verified(Path(archive).resolve(),Path(temporary))
            if manifest.get('project')!='easyaccounts-jpy' or sql_summary('easyaccounts-jpy-db-1')!=manifest['mysql']:
                raise ValueError('源账本已变化，请创建最新完整备份')
            db=sqlite3.connect(f'{(snapshot / "data/bridge/drafts.sqlite").as_uri()}?mode=ro&immutable=1',uri=True)
            try:
                # History/draft state and unsupported original modules cannot silently disappear.
                if db.execute('SELECT COUNT(*) FROM history_batches').fetchone()[0]:
                    raise ValueError('仍有历史截图批次，须完成对应迁移后才能整体切换')
                draft_columns=[row[1] for row in db.execute('PRAGMA table_info(drafts)')]
                drafts=[dict(zip(draft_columns,row)) for row in db.execute('SELECT * FROM drafts')]
                if any(row['state'] not in ['ready','cancelled'] or not json.loads(row['data']).get('manual') for row in drafts):
                    raise ValueError('仍有非手工草稿或未完成提交，须完成对应迁移后才能整体切换')
                budgets=db.execute('SELECT month,revision,data,updated FROM budgets').fetchall()
            finally: db.close()
            def live_sqlite():
                target=Path(temporary)/'source-current.sqlite'
                source=sqlite3.connect((ROOT/'data-jpy/bridge/drafts.sqlite').resolve().as_uri()+'?mode=ro',uri=True)
                copied=sqlite3.connect(target)
                try:source.backup(copied)
                finally:source.close();copied.close()
                result=sqlite_summary(target);target.unlink()
                return result
            if live_sqlite()!=manifest['sqlite']:raise ValueError('源草稿或预算在备份后变化，请创建最新备份')
            for table in ['flow_image','flow_template','scheduled_flow_rule','scheduled_flow_log','tag']:
                if next(row['rows'] for row in manifest['mysql'] if row['table']==table):
                    raise ValueError('有附件、模板、定时规则或标签尚未迁移；保持原账本')
            data={table:table_rows(table) for table in ['account','action','type','flow']}
            if sql_summary('easyaccounts-jpy-db-1')!=manifest['mysql']:
                raise ValueError('源账本在读取时变化，请重新备份')
            if live_sqlite()!=manifest['sqlite']:raise ValueError('源草稿或预算在读取时变化，请重新备份')
            config=dict(line.split('=',1) for line in (snapshot/'config.env').read_text().splitlines() if '=' in line and not line.startswith('#'))
            salt=secrets.token_hex(32)
            password=hashlib.pbkdf2_hmac('sha256',config['TRIAL_PASSWORD'].encode(),salt.encode(),100000).hex()
            statements=[
                'CREATE TABLE migration_guard(id INTEGER PRIMARY KEY CHECK(id=1));',
                'INSERT INTO migration_guard SELECT CASE WHEN EXISTS(SELECT 1 FROM accounts) OR EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM budgets) OR EXISTS(SELECT 1 FROM flows) THEN 0 ELSE 1 END;',
                'DROP TRIGGER flow_insert_balance;',
            ]
            records={}
            def insert(table,columns,values):
                statements.append(f'INSERT INTO {table}({",".join(columns)}) VALUES({",".join(literal(v) for v in values)});')
                record=records.setdefault(table,{'columns':columns,'values':[]})
                if record['columns']!=columns:raise ValueError('迁移列定义不一致')
                record['values'].append(values)
            insert('users',['id','username','salt','password_hash'],[1,config['TRIAL_USERNAME'],salt,password])
            for row in data['account']:
                insert('accounts',['id','name','money','exempt_money','account_type','note','card','disabled','created_at'],[int(row['id']),row['a_name'],yen(row['money']),yen(row['exempt_money']),int(row['account_type']),row['note'] or '',row['card'] or '',boolean(row['disable']),row['create_time'] or ''])
            for row in data['action']:
                insert('actions',['id','name','handle','exempt','exempt_mode','disabled'],[int(row['id']),row['h_name'],int(row['handle']),boolean(row['exempt']),int(row['exempt_mode']),boolean(row['a_disable'])])
            for row in data['type']:
                insert('categories',['id','name','action_id','parent','archived','disabled','analysis_disabled'],[int(row['id']),row['t_name'],int(row['action_id']) if row['action_id'] else None,int(row['parent'] or '-1'),boolean(row['archive']),boolean(row['t_disable']),boolean(row['analysis_disable'])])
            for row in data['flow']:
                action=next(a for a in data['action'] if a['id']==row['action_id'])
                insert('flows',['id','request_id','payload_hash','money','fdate','account_id','account_to_id','action_id','type_id','handle','exempt','exempt_mode','note','collect','disabled','source'],[int(row['id']),'migrated-'+row['id'],hashlib.sha256(json.dumps(row,sort_keys=True).encode()).hexdigest(),yen(row['money']),row['f_date'],int(row['account_id']),int(row['account_to_id']) if row['account_to_id'] else None,int(row['action_id']),int(row['type_id']),int(action['handle']),boolean(row['exempt']),int(action['exempt_mode']),row['note'] or '',boolean(row['collect']),boolean(row['f_disable']),row['from_source'] or 'migrated'])
            for row in budgets: insert('budgets',['month','revision','data','updated'],list(row))
            for row in drafts:
                insert('drafts',['id','state','created_at','legacy_json','expires'],[row['id'],'pending' if row['state']=='ready' else 'cancelled',int(datetime.now(timezone.utc).timestamp()*1000),json.dumps(row,ensure_ascii=False,separators=(',',':')),row['expires']])
            schema=(APP/'migrations/0001.sql').read_text()
            trigger=re.search(r'CREATE TRIGGER flow_insert_balance[\s\S]*?^END;',schema,re.M).group(0)
            statements.append(trigger)
            sql_text='\n'.join(statements)+'\n'
            (output/'import.sql').write_text(sql_text)
            integrity={table:{'columns':value['columns'],'rows':len(value['values']),'sha256':hashlib.sha256('\n'.join(sorted(json.dumps(row,ensure_ascii=False,separators=(',',':')) for row in value['values'])).encode()).hexdigest()} for table,value in records.items()}
            report={'created_at':datetime.now(timezone.utc).isoformat(),'source_archive':Path(archive).name,'source_archive_sha256':file_hash(Path(archive)),'import_sha256':hashlib.sha256(sql_text.encode()).hexdigest(),'source_modified':False,'cloud_uploaded':False,'accounts':len(data['account']),'actions':len(data['action']),'categories':len(data['type']),'flows':len(data['flow']),'budgets':len(budgets),'manual_drafts':len(drafts),'login_preserved_with_pbkdf2':True}
            (output/'manifest.json').write_text(json.dumps({**report,'target_integrity':integrity},indent=2)+'\n')
            for path in output.rglob('*'):path.chmod(0o700 if path.is_dir() else 0o600)
            return report
    except Exception:
        shutil.rmtree(output)
        raise


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('archive',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    print(json.dumps(prepare(args.archive,args.output),ensure_ascii=False,indent=2))
