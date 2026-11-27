from pathlib import Path
import os, json, subprocess, re, hashlib, sqlite3

ROOT = Path(__file__).resolve().parents[1]
DOCKER = 'docker'
COMPOSE = 'docker-compose'
CLIENT_IMAGE = 'mysql@sha256:213bbfaf699693a40a20a12bb4342d2589a15a3dc7153db698eaed252a92458e'
DOCKER_ENV = dict(os.environ, DOCKER_CONFIG=str(ROOT / '.docker'), DOCKER_HOST=f'unix://{Path.home()}/.colima/easyaccounts/docker.sock')

def run(args, **kwargs):
    result = subprocess.run(args, cwd=ROOT, env=DOCKER_ENV, capture_output=True, **kwargs)
    if result.returncode:
        raise RuntimeError(f'容器操作未成功：{Path(args[0]).name}（退出码 {result.returncode}）')
    return result.stdout

def environment(qa=False,profile='cny'):
    if profile not in ['cny','jpy']: raise RuntimeError('账本配置无效')
    path = ROOT / ('.qa/.env' if qa else '.env.jpy' if profile=='jpy' else '.env')
    values = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line and not line.startswith('#'))
    project = 'easyaccounts-jpy' if profile=='jpy' else 'easyaccounts-trial'
    if qa:
        owner = json.loads((ROOT / '.qa/owner.json').read_text())
        project = owner['project']
        assert re.fullmatch(r'ea-shortcut-qa-[a-f0-9]{6}', project)
        assert owner['purpose'] == 'generated integration test data only'
        assert values['QA_PROJECT'] == project
    data = (ROOT / values.get('DATA_DIR', './data')).resolve()
    assert data.is_relative_to(ROOT) and not (ROOT / values.get('DATA_DIR', './data')).is_symlink()
    return path, values, project, data

def compose(path, project, *args):
    return run([COMPOSE, '-p', project, '--env-file', str(path), '-f', str(ROOT / 'compose.yaml'), *args])

def inspect(container, project):
    result = json.loads(run([DOCKER, 'inspect', container]))[0]
    assert result['Config']['Labels']['com.docker.compose.project'] == project
    return result

def sql(container, query):
    command, env=client_command(container,'mysql')
    result=subprocess.run(command+['--protocol=TCP','-h127.0.0.1','-uroot','-N','-B','yd_jz'],env=env,input=query.encode(),capture_output=True)
    if result.returncode: raise RuntimeError(f'数据库查询失败（退出码 {result.returncode}）')
    return result.stdout.decode().strip()

def client_command(container, executable):
    if not re.fullmatch(r'(easyaccounts-(?:trial|jpy)|ea-shortcut-qa-[a-f0-9]{6}|ea-restore-qa-[a-f0-9]{6})-db-1',container):
        raise RuntimeError('数据库目标不属于本项目')
    details=json.loads(run([DOCKER,'inspect',container]))[0]
    values=dict(item.split('=',1) for item in details['Config']['Env'] if '=' in item)
    env=dict(DOCKER_ENV,MYSQL_PWD=values['MYSQL_ROOT_PASSWORD'])
    # Only shares the target DB's internal network. No published port, volume or persistent credential.
    command=[DOCKER,'run','--rm','-i','--platform','linux/arm64','--network','container:'+container,
        '-e','MYSQL_PWD','--entrypoint',executable,CLIENT_IMAGE,'--default-character-set=utf8mb4']
    return command,env

def sql_summary(container):
    names = sql(container, "SELECT table_name FROM information_schema.tables WHERE table_schema='yd_jz' AND table_type='BASE TABLE' ORDER BY table_name;").splitlines()
    result = []
    commands=[]
    for name in names:
        assert re.fullmatch(r'[A-Za-z0-9_]+', name)
        commands.append(f'SELECT COUNT(*) FROM `{name}`; CHECKSUM TABLE `{name}` EXTENDED;')
    output=sql(container,'\n'.join(commands)).splitlines()
    if len(output)!=2*len(names): raise RuntimeError('数据库校验返回结果不完整')
    for index,name in enumerate(names):
        count=int(output[index*2]); checksum=output[index*2+1].split('\t')[-1]
        if checksum == 'NULL':
            raise RuntimeError(f'无法校验数据表 {name}')
        result.append({'table': name, 'rows': count, 'checksum': checksum})
    return result

def trigger_summary(container):
    output=sql(container,"SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION,SHA2(ACTION_STATEMENT,256) FROM information_schema.triggers WHERE TRIGGER_SCHEMA='yd_jz' ORDER BY TRIGGER_NAME;")
    return [dict(zip(['trigger','table','timing','event','sha256'],line.split('\t'))) for line in output.splitlines() if line]

def logical_sql_summary(container):
    """Stable across MySQL versions: all columns, binary-safe NULL-aware values, UTC timestamps."""
    raw = sql(container, "SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.columns WHERE table_schema='yd_jz' ORDER BY TABLE_NAME,ORDINAL_POSITION;")
    columns = {}
    for line in raw.splitlines():
        table, column = line.split('\t')
        if not all(re.fullmatch(r'[A-Za-z0-9_]+', name) for name in [table, column]):
            raise RuntimeError('数据表或列名称无效')
        columns.setdefault(table, []).append(column)
    queries = ["SET SESSION time_zone='+00:00';", 'START TRANSACTION READ ONLY;']
    for table, names in columns.items():
        cells = ','.join(f'IF(`{name}` IS NULL,NULL,HEX(CAST(`{name}` AS BINARY)))' for name in names)
        queries += [f"SELECT 'table:{table}';", f'SELECT JSON_ARRAY({cells}) FROM `{table}`;']
    queries.append('COMMIT;')
    result = []
    current = None
    for line in sql(container,'\n'.join(queries)).splitlines():
        if line.startswith('table:'):
            current = {'table': line[6:], 'columns': columns[line[6:]], 'encoded_rows': []}
            result.append(current)
        elif current is not None:
            current['encoded_rows'].append(json.dumps(json.loads(line), separators=(',', ':')))
        else:
            raise RuntimeError('逻辑数据校验返回结果无效')
    for table in result:
        rows = sorted(table.pop('encoded_rows'))
        table['rows'] = len(rows)
        table['sha256'] = hashlib.sha256('\n'.join(rows).encode()).hexdigest()
    return result

def sqlite_summary(path):
    if not path.exists():
        return None
    wal=Path(str(path)+'-wal')
    if wal.exists() and wal.stat().st_size>0:
        raise RuntimeError('草稿备份尚有 WAL 数据，需先在备份副本中完成检查点')
    # A closed, checkpointed WAL database can be validated without creating shared-memory files.
    db = sqlite3.connect(f'{path.resolve().as_uri()}?mode=ro&immutable=1', uri=True)
    try:
        assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
        names = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        result = []
        for name in names:
            assert re.fullmatch(r'[A-Za-z0-9_]+', name)
            rows = db.execute(f'SELECT * FROM "{name}"').fetchall()
            encoded = sorted(json.dumps(row, ensure_ascii=False, default=lambda value: value.hex(), separators=(',', ':')) for row in rows)
            result.append({'table': name, 'rows': len(rows), 'sha256': hashlib.sha256('\n'.join(encoded).encode()).hexdigest()})
        return result
    finally:
        db.close()

def checkpoint_copy(path):
    if not path.exists(): return
    db=sqlite3.connect(path)
    try:
        busy,_,_=db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
        if busy: raise RuntimeError('备份副本的草稿检查点未完成')
    finally: db.close()

def file_hash(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()

def private_json(path, value):
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n')
    temporary.chmod(0o600)
    temporary.replace(path)
