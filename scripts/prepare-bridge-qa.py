#!/usr/bin/env python3
from pathlib import Path
import secrets
import json

root = Path(__file__).resolve().parents[1]
qa = root / '.qa'
qa.mkdir(exist_ok=True)
qa.chmod(0o700)
env = qa / '.env'
if env.exists():
    raise SystemExit('A QA run already exists. Inspect its owner file before reusing or cleaning it.')
project = 'ea-shortcut-qa-' + secrets.token_hex(3)
values = {
    'QA_PROJECT': project,
    'DB_PASSWORD': secrets.token_hex(24),
    'TRIAL_USERNAME': 'bridge-qa',
    'TRIAL_PASSWORD': secrets.token_urlsafe(20),
    'MOBILE_TOKEN': secrets.token_urlsafe(32),
    'TRIAL_PORT': '10679',
    'TRIAL_BIND': '127.0.0.1',
    'DATA_DIR': './.qa/data',
}
env.write_text(''.join(f'{key}={value}\n' for key,value in values.items()))
env.chmod(0o600)
(qa / 'owner.json').write_text(json.dumps({'project': project, 'purpose': 'generated integration test data only', 'thread': '00000000-0000-0000-0000-000000000000'}, indent=2))
for folder in ['sql','excel/month','excel/screen','excel/analysis','images','logs','auth','bridge']:
    (qa / 'data' / folder).mkdir(parents=True,exist_ok=True)
print(project)
