#!/usr/bin/env python3
from pathlib import Path
import secrets
root=Path(__file__).resolve().parents[1]
env=root/'.env.jpy'
if not env.exists():
    values={'DB_PASSWORD':secrets.token_hex(24),'TRIAL_USERNAME':'jpy','TRIAL_PASSWORD':secrets.token_urlsafe(20),
        'MOBILE_TOKEN':secrets.token_urlsafe(32),'TRIAL_PORT':'10670','TRIAL_BIND':'0.0.0.0','DATA_DIR':'./data-jpy','BOOK_CURRENCY':'JPY'}
    env.write_text(''.join(f'{key}={value}\n' for key,value in values.items()));env.chmod(0o600)
data=root/'data-jpy';data.mkdir(exist_ok=True);data.chmod(0o700)
for folder in ['sql','excel/month','excel/screen','excel/analysis','images','logs','auth','bridge']:
    path=root/'data-jpy'/folder;path.mkdir(parents=True,exist_ok=True);path.chmod(0o700)
print('Separate JPY environment prepared; CNY data unchanged')
