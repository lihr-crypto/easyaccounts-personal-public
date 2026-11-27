#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/homebrew/bin:$HOME/.local-node-v24.20.0/bin:$PATH"
export DOCKER_CONFIG="$root/.docker"
export DOCKER_HOST="unix://$HOME/.colima/easyaccounts/docker.sock"
cd "$root"
profile="${1:-cny}"
case "$profile" in
  cny) ledger_env=.env; ledger_project=easyaccounts-trial ;;
  jpy) ledger_env=.env.jpy; ledger_project=easyaccounts-jpy ;;
  *) printf '请选择 cny 或 jpy 账本\n' >&2;exit 2 ;;
esac
node scripts/check-recognition.mjs "$profile"
docker-compose -p "$ledger_project" --env-file "$ledger_env" -f compose.yaml up -d --no-build --no-deps --force-recreate bridge
printf '识别服务配置已应用。请在 iPhone 选择截图，核对草稿后再保存。\n'
