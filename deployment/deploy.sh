#!/usr/bin/env bash
# Deploy the backend + redis stack to the EC2 host, from CI (or a laptop).
# Connects over SSH with a private-key file, then pulls latest main and
# rebuilds/restarts the services on the host.
#
# Required environment:
#   EC2_HOST — host name or IP of the EC2 instance
#   EC2_KEY  — path to the SSH private key file (the key VALUE is never
#              handled here; CI writes the SSH_PRIVATE_KEY secret to a
#              temp file and passes its path)
# Optional:
#   EC2_USER        — SSH user (default: ubuntu)
#   REMOTE_REPO_DIR — repo checkout on the host (default: ~/ilmutreasury)
#
# Usage: EC2_HOST=1.2.3.4 EC2_KEY=./ec2_key ./deployment/deploy.sh

set -euo pipefail

EC2_HOST="${EC2_HOST:-}"
EC2_KEY="${EC2_KEY:-}"
EC2_USER="${EC2_USER:-ubuntu}"
# Empty default: $HOME must expand on the REMOTE host, not locally
# (a local default like $HOME/ilmutreasury would resolve to the CI
# runner's home). The remote script applies the fallback.
REMOTE_REPO_DIR="${REMOTE_REPO_DIR:-}"

if [ -z "$EC2_HOST" ]; then
  echo "deploy.sh: EC2_HOST is required (host name or IP)" >&2
  exit 1
fi
if [ -z "$EC2_KEY" ]; then
  echo "deploy.sh: EC2_KEY is required (path to the SSH private key file)" >&2
  exit 1
fi
if [ ! -f "$EC2_KEY" ]; then
  echo "deploy.sh: key file not found: $EC2_KEY" >&2
  exit 1
fi

echo "==> Connecting as $EC2_USER@$EC2_HOST"
ssh -i "$EC2_KEY" \
    -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=accept-new \
    -o BatchMode=yes \
    "$EC2_USER@$EC2_HOST" REMOTE_REPO_DIR="$REMOTE_REPO_DIR" bash -s <<'EOF'
set -euo pipefail

REPO_DIR="${REMOTE_REPO_DIR:-$HOME/ilmutreasury}"
if [ ! -d "$REPO_DIR" ]; then
  echo "deploy.sh: repo directory not found on the host: $REPO_DIR" >&2
  echo "Clone the repo first, or set REMOTE_REPO_DIR to its location." >&2
  exit 1
fi

cd "$REPO_DIR"
echo "==> Pulling latest main in $REMOTE_REPO_DIR"
git pull origin main

echo "==> Rebuilding and restarting backend + redis"
cd deployment
docker compose -f docker-compose.yml up -d --build backend redis

echo "==> Done. Current state:"
docker compose -f docker-compose.yml ps
EOF
