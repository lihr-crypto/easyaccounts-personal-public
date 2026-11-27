#!/usr/bin/env python3
"""Exercise the real trial API with checkpointed, explicitly fictional data."""
from datetime import datetime
from decimal import Decimal
from pathlib import Path
import hashlib
import json
import subprocess
import time
import urllib.error
import urllib.request

root = Path(__file__).resolve().parents[1]
env = dict(line.split("=", 1) for line in (root / ".env").read_text().splitlines() if line and not line.startswith("#"))
base = "http://127.0.0.1:" + env["TRIAL_PORT"]
state_file = root / "evidence/seed-state.json"
report_file = root / "evidence/api-verification.json"
state = json.loads(state_file.read_text()) if state_file.exists() else {"accounts": {}, "types": {}, "flows": {}}
token = None
checks = []


def save_state():
    state_file.write_text(json.dumps(state, ensure_ascii=False, indent=2))
    state_file.chmod(0o600)


def api(path, method="GET", payload=None, authenticated=True, require_success=True):
    headers = {"Content-Type": "application/json"}
    if authenticated and token:
        headers["Authorization"] = token
    body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    request = urllib.request.Request(base + "/api" + path, body, headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.load(response)
            result["_http_status"] = response.status
    except urllib.error.HTTPError as error:
        result = json.load(error)
        result["_http_status"] = error.code
    if require_success and result.get("code") != 0:
        raise RuntimeError(f"{method} {path}: code={result.get('code')}, {result.get('msg')}")
    return result.get("data") if require_success else result


def check(name, condition, details=None):
    checks.append({"name": name, "passed": bool(condition), "details": details})
    if not condition:
        raise AssertionError(name)


def balances():
    return {str(account["id"]): Decimal(account["money"]) for account in api("/account/getAccount")}


def check_balances(name, expected):
    actual = balances()
    observed = {key: str(actual[str(state["accounts"][key])]) for key in expected}
    check(name, all(actual[str(state["accounts"][key])] == Decimal(value) for key, value in expected.items()), observed)


def ensure_account(key, name, money, account_type):
    if key in state["accounts"]:
        return state["accounts"][key]
    api("/account/addAccount", "POST", {"name": name, "money": money, "exemptMoney": "0", "accountType": account_type, "note": "虚拟数据，仅用于试用", "card": ""})
    account = next(item for item in api("/account/getAccount") if item["name"] == name)
    state["accounts"][key] = account["id"]
    save_state()
    return account["id"]


def flatten_types(items):
    for item in items:
        yield item
        yield from flatten_types(item.get("childrenTypes") or [])


def ensure_type(key, name, action):
    if key in state["types"]:
        return state["types"][key]
    api("/type/addType", "POST", {"tname": name, "parent": -1, "actionId": action, "archive": False, "analysisDisable": False})
    category = next(item for item in flatten_types(api("/type/getType")) if item["tname"] == name)
    state["types"][key] = category["id"]
    save_state()
    return category["id"]


def flow_payload(amount, action, account, category, note, target=None):
    return {"money": amount, "fDate": datetime.now().strftime("%Y-%m-%d"), "actionId": action, "accountId": account, "accountToId": target or 0, "typeId": category, "note": "【虚拟示例】" + note, "from": "试用", "collect": False, "images": []}


def ensure_flow(key, payload):
    if key not in state["flows"]:
        state["flows"][key] = api("/flow/addFlow", "POST", payload)["id"]
        save_state()
    return state["flows"][key]


def write_access():
    lan_ip = ""
    for interface in ("en0", "en1"):
        result = subprocess.run(["/usr/sbin/ipconfig", "getifaddr", interface], capture_output=True, text=True)
        candidate = result.stdout.strip()
        if result.returncode == 0 and candidate:
            lan_ip = candidate
            break
    lan_url = f"http://{lan_ip}:{env['TRIAL_PORT']}" if lan_ip else "当前没有检测到局域网地址"
    content = f"# EasyAccounts 试用入口\n\n- Mac：{base}\n- iPhone（与 Mac 同一局域网）：{lan_url}\n- 用户名：`{env['TRIAL_USERNAME']}`\n- 密码：`{env['TRIAL_PASSWORD']}`\n\n当前数据均为虚拟示例。Mac 与 Colima 必须保持运行。\n"
    path = root / "evidence/access.md"
    path.write_text(content)
    path.chmod(0o600)
    return lan_url


try:
    deadline = time.monotonic() + 180
    while True:
        try:
            api("/home/getVersion", authenticated=False, require_success=False)
            break
        except (OSError, ValueError):
            if time.monotonic() >= deadline:
                raise RuntimeError("Trial backend did not become ready within 180 seconds")
            time.sleep(2)

    auth = {"username": env["TRIAL_USERNAME"], "password": hashlib.md5(env["TRIAL_PASSWORD"].encode()).hexdigest()}
    result = api("/auth/login", "POST", auth, authenticated=False, require_success=False)
    if result.get("code") == 418:
        result = api("/auth/register", "POST", auth, authenticated=False, require_success=False)
    check("register_or_login", result.get("code") == 0)
    token = result["data"]["token"]
    initial_auth_config = api("/system/config/auth")
    checks.append({"name": "initial_auth_configuration", "passed": True, "details": initial_auth_config})
    api("/system/config/auth", "PUT", {"loginEnable": True, "singleLogin": False, "tokenExpiredMinutes": 1440})
    denied = api("/account/getAccount", authenticated=False, require_success=False)
    check("account_requires_login", denied.get("_http_status") in (401, 418) or denied.get("code") in (401, 418, 4010, 4011), {"http_status": denied.get("_http_status"), "code": denied.get("code"), "msg": denied.get("msg", denied.get("error"))})

    if not state["accounts"] and api("/account/getAccount"):
        raise RuntimeError("Untracked accounts exist; refusing to seed a potentially real ledger")

    cash = ensure_account("cash", "示例·现金", "1000.00", 0)
    bank = ensure_account("bank", "示例·银行卡", "20000.00", 0)
    credit = ensure_account("credit", "示例·信用卡", "-2000.00", 1)
    actions = {item["hname"]: item["id"] for item in api("/action/getAction")}
    expense, income, transfer = (actions[key] for key in ("支出", "收入", "内部转账"))
    food = ensure_type("food", "示例·餐饮", expense)
    salary = ensure_type("salary", "示例·工资", income)
    shopping = ensure_type("shopping", "示例·购物", expense)
    transfers = ensure_type("transfer", "示例·转账与还款", transfer)

    lunch = flow_payload("35.00", expense, cash, food, "午餐")
    ensure_flow("lunch", lunch)
    ensure_flow("salary", flow_payload("8000.00", income, bank, salary, "工资到账"))
    ensure_flow("shopping", flow_payload("120.00", expense, credit, shopping, "信用卡购物"))
    ensure_flow("cash_transfer", flow_payload("500.00", transfer, bank, transfers, "取出现金", cash))
    ensure_flow("repayment", flow_payload("500.00", transfer, bank, transfers, "信用卡还款", credit))
    state["fixture_seeded"] = True
    save_state()

    expected = {"cash": "1465.00", "bank": "27000.00", "credit": "-1620.00"}
    if not state.get("verification_complete"):
        check_balances("income_expense_transfer_repayment_balances", expected)
        try:
            edited = dict(lunch, money="40.00")
            api(f"/flow/updateFlow/{state['flows']['lunch']}", "PUT", edited)
            check_balances("edit_recalculates_balance", dict(expected, cash="1460.00"))
        finally:
            api(f"/flow/updateFlow/{state['flows']['lunch']}", "PUT", lunch)
        scratch = api("/flow/addFlow", "POST", flow_payload("9.50", expense, cash, food, "临时删除验证"))["id"]
        try:
            check_balances("temporary_expense_balance", dict(expected, cash="1455.50"))
        finally:
            api(f"/flow/deleteFlow/{scratch}", "DELETE")
        check_balances("delete_restores_balance", expected)
        total = sum(balances()[str(value)] for value in state["accounts"].values())
        home = api("/home/getHomeInfo")
        check("net_balance_matches_home", Decimal(home["netAsset"]) == total == Decimal("26845.00"), {"netAsset": str(home["netAsset"])})
        backup_name = api("/backup/backup", "POST")
        backup = root / "data/sql" / str(backup_name)
        check("sql_backup_written", backup.is_file() and backup.stat().st_size > 100, {"filename": backup.name, "bytes": backup.stat().st_size if backup.exists() else 0})
        state["verification_complete"] = True
        save_state()
    else:
        check("persisted_fixture_records_readable", all(api(f"/flow/getFlow/{flow_id}") for flow_id in state["flows"].values()))

    lan_url = write_access()
    report = {"checked_at": datetime.now().isoformat(), "base_url": base, "lan_url": lan_url, "checks": checks, "state": "passed"}
    report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))
except Exception as error:
    report = {"checked_at": datetime.now().isoformat(), "checks": checks, "state": "failed", "error": str(error)}
    report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    raise SystemExit(1)
