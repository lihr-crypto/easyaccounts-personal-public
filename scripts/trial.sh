#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/homebrew/bin:$HOME/.local-node-v24.20.0/bin:$PATH"
export DOCKER_CONFIG="$root/.docker"
export DOCKER_HOST="unix://$HOME/.colima/easyaccounts/docker.sock"
cd "$root"
mkdir -p "$DOCKER_CONFIG"

compose() {
  docker-compose --env-file "$root/.env" -f "$root/compose.yaml" "$@"
}

case "${1:-status}" in
  start)
    python3 scripts/init-trial.py
    colima start --profile easyaccounts --vm-type vz --cpu 2 --memory 2 --disk 16 --activate=false --ssh-config=false
    compose up -d --build
    ;;
  stop)
    compose stop
    colima stop --profile easyaccounts
    ;;
  status)
    colima status --profile easyaccounts
    compose ps
    ;;
  restart)
    compose restart
    ;;
  logs)
    compose logs --tail 80
    ;;
  *)
    printf 'Usage: %s {start|stop|restart|status|logs}\n' "$0" >&2
    exit 2
    ;;
esac
