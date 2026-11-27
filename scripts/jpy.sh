#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/homebrew/bin:$HOME/.local-node-v24.20.0/bin:$PATH"
export DOCKER_CONFIG="$root/.docker"
export DOCKER_HOST="unix://$HOME/.colima/easyaccounts/docker.sock"
cd "$root"
compose(){ docker-compose -p easyaccounts-jpy --env-file .env.jpy -f compose.yaml "$@"; }
case "${1:-status}" in
  start) python3 scripts/init-jpy.py; colima start --profile easyaccounts --vm-type vz --cpu 2 --memory 2 --disk 16 --activate=false --ssh-config=false; compose up -d --no-build --no-recreate ;;
  status) compose ps ;;
  stop) compose stop ;;
  restart) compose restart ;;
  backup) python3 scripts/backup-full.py --profile jpy ;;
  *) printf 'Usage: %s {start|status|stop|restart|backup}\n' "$0" >&2;exit 2 ;;
esac
