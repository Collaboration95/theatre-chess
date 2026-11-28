#!/usr/bin/env bash
# Build locally and deploy Theatre Chess to the Lightsail box (pm2 app "theatre-chess" on :5101 behind Caddy HTTPS).
set -euo pipefail
cd "$(dirname "$0")"
IP=18.139.127.128
KEY=~/.ssh/theatre-chess.pem
SSH="ssh -i $KEY -o StrictHostKeyChecking=accept-new"
npx vite build >/dev/null
rsync -az --delete -e "$SSH" --exclude node_modules --exclude .env --exclude 'src/*-test.*' --exclude '*.log' ./ ubuntu@$IP:~/app/
$SSH ubuntu@$IP 'cd ~/app && npm i --omit=dev --no-audit --no-fund >/dev/null 2>&1 && (pm2 restart theatre-chess --update-env >/dev/null 2>&1 || PORT=5101 pm2 start server.js --name theatre-chess --node-args="--env-file=.env" >/dev/null) && pm2 save >/dev/null && sleep 1 && curl -s localhost:5101/api/health'
echo; echo "deployed → https://18-139-127-128.sslip.io/"
