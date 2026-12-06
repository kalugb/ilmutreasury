#!/usr/bin/env bash
# Deploy the backend + redis stack on the EC2 host.
# Pulls latest main, rebuilds the backend image, and restarts the services.
#
# Usage: ./deployment/deploy.sh
# Override the repo location with REPO_DIR=~/somewhere ./deployment/deploy.sh

set -euo pipefail

REPO_DIR="${REPO_DIR:-$HOME/ilmutreasury}"

if [ ! -d "$REPO_DIR" ]; then
  echo "deploy.sh: repo directory not found: $REPO_DIR" >&2
  echo "Clone the repo first, or set REPO_DIR to its location." >&2
  exit 1
fi

cd "$REPO_DIR"
echo "==> Pulling latest main in $REPO_DIR"
git pull origin main

echo "==> Rebuilding and restarting backend + redis"
docker compose -f deployment/docker-compose.yml up -d --build backend redis

echo "==> Done. Current state:"
docker compose -f deployment/docker-compose.yml ps
