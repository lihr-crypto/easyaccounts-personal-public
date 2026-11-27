#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/homebrew/bin:$PATH"
export DOCKER_CONFIG="$root/.docker"
export DOCKER_HOST="unix://$HOME/.colima/easyaccounts/docker.sock"
cd "$root"
project="$(python3 -c 'import json; print(json.load(open(".qa/owner.json"))["project"])')"
case "$project" in ea-shortcut-qa-??????) ;; *) printf 'Invalid QA project\n' >&2; exit 1;; esac
compose() { docker-compose -p "$project" --env-file "$root/.qa/.env" -f "$root/compose.yaml" "$@"; }
case "${1:-status}" in
  start) compose up -d --no-build ;;
  status) compose ps ;;
  restart) compose restart server bridge ;;
  logs) compose logs --tail 80 server bridge ;;
  clean) compose down --volumes ;;
  *) printf 'Usage: %s {start|status|restart|logs|clean}\n' "$0" >&2; exit 2;;
esac
