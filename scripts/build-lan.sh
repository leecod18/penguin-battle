#!/usr/bin/env sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT/frontend"
npm ci
npm run build
cd "$ROOT/backend"
sh ./mvnw clean package "$@"
printf '\nSẵn sàng: java -jar backend/target/penguin-battle.jar\n'
