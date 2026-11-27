#!/usr/bin/env python3
"""Read persisted fixture data after restart; measure local API response time."""
from datetime import datetime
from decimal import Decimal
from pathlib import Path
import hashlib
import json
import os
import statistics
import subprocess
import time
import urllib.error
import urllib.request

root = Path(__file__).resolve().parents[1]
env = dict(line.split("=", 1) for line in (root / ".env").read_text().splitlines() if line and not line.startswith("#"))
fixture = json.loads((root / "evidence/seed-state.json").read_text())
initial = json.loads((root / "evidence/api-verification.json").read_text())
base = initial["base_url"]
token = None


def api(path, origin=base, payload=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = token
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(origin + "/api" + path, data, headers)
    with urllib.request.urlopen(request, timeout=15) as response:
        result = json.load(response)
    if result.get("code") != 0:
        raise RuntimeError(f"API {path}: {result.get('code')} {result.get('msg')}")
    return result["data"]


auth = {"username": env["TRIAL_USERNAME"], "password": hashlib.md5(env["TRIAL_PASSWORD"].encode()).hexdigest()}
deadline = time.monotonic() + 180
while True:
    try:
        token = api("/auth/login", payload=auth)["token"]
        break
    except (OSError, ValueError, RuntimeError):
        if time.monotonic() > deadline:
            raise RuntimeError("Backend did not recover after restart")
        time.sleep(2)

accounts = {item["id"]: item for item in api("/account/getAccount")}
expected = {"cash": "1465.00", "bank": "27000.00", "credit": "-1620.00"}
for name, amount in expected.items():
    assert Decimal(accounts[fixture["accounts"][name]]["money"]) == Decimal(amount), f"Persisted balance: {name}"
for record_id in fixture["flows"].values():
    assert api(f"/flow/getFlow/{record_id}") is not None

timings = []
for _ in range(10):
    start = time.perf_counter()
    api("/home/getHomeInfo")
    timings.append(round((time.perf_counter() - start) * 1000, 1))
lan_accounts = api("/account/getAccount", origin=initial["lan_url"])
assert len(lan_accounts) == len(accounts)

docker_env = dict(os.environ, DOCKER_HOST="unix://" + str(Path.home() / ".colima/easyaccounts/docker.sock"), DOCKER_CONFIG=str(root / ".docker"))
images = json.loads(subprocess.check_output([
    "docker", "image", "inspect",
    "775495797/easyaccounts-mysql:2.7.0", "775495797/easyaccounts-server:2.7.0", "775495797/easyaccounts-nginx:4.1.0",
], env=docker_env))
locks = [{"tag": item["RepoTags"][0], "digests": item["RepoDigests"], "architecture": item["Architecture"], "image_id": item["Id"]} for item in images]
(root / "evidence/image-lock.json").write_text(json.dumps(locks, indent=2))

sources = {}
for repo in ("source", "deployment"):
    sources[repo] = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root / repo, text=True).strip()
    assert not subprocess.check_output(["git", "status", "--porcelain"], cwd=root / repo, text=True).strip(), f"Unexpected changes in upstream {repo}"
backup = root / "data/sql" / next(item["details"]["filename"] for item in initial["checks"] if item["name"] == "sql_backup_written")
backup.chmod(0o600)
backup_text = backup.read_text()
assert "【虚拟示例】" in backup_text and "示例·信用卡" in backup_text

report = {
    "checked_at": datetime.now().isoformat(), "state": "passed", "sources": sources,
    "restart_persistence": {"accounts": len(fixture["accounts"]), "flows": len(fixture["flows"]), "balances": expected},
    "lan_api": {"url": initial["lan_url"], "account_count": len(lan_accounts), "passed": True},
    "local_api_ms": {"samples": timings, "median": statistics.median(timings), "max": max(timings)},
    "backup_contains_fixture": True, "browser_verified": False, "iphone_verified": False,
}
(root / "evidence/runtime-verification.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
print(json.dumps(report, ensure_ascii=False, indent=2))
