#!/usr/bin/env python3
"""Prepare local trial secrets without changing an existing environment."""
from pathlib import Path
import secrets

root = Path(__file__).resolve().parents[1]
env_file = root / ".env"
if not env_file.exists():
    env_file.write_text(
        f"DB_PASSWORD={secrets.token_hex(24)}\n"
        "TRIAL_PORT=10669\nTRIAL_BIND=0.0.0.0\n"
        "TRIAL_USERNAME=trial\n"
        f"TRIAL_PASSWORD={secrets.token_urlsafe(15)}\n"
    )
    env_file.chmod(0o600)
existing_keys = {line.split('=', 1)[0] for line in env_file.read_text().splitlines() if '=' in line}
if 'MOBILE_TOKEN' not in existing_keys:
    with env_file.open('a') as stream:
        stream.write(f'MOBILE_TOKEN={secrets.token_urlsafe(32)}\n')
for folder in ["sql", "excel/month", "excel/screen", "excel/analysis", "images", "logs", "auth"]:
    (root / "data" / folder).mkdir(parents=True, exist_ok=True)
(root / "evidence").mkdir(exist_ok=True)
(root / "data/bridge").mkdir(exist_ok=True)
(root / "data/bridge").chmod(0o700)
print("Trial configuration prepared; existing secrets and data preserved.")
