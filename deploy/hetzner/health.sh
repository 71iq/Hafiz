#!/bin/bash
set -euo pipefail
curl --fail --silent --show-error --connect-timeout 5 --max-time 10 http://127.0.0.1:8081/__release.json >/dev/null
docker exec hafiz-auth wget -q -T 10 -O /dev/null http://127.0.0.1:9999/health
docker exec hafiz-db pg_isready -U postgres -h localhost -t 10 >/dev/null
services=(hafiz-db hafiz-auth hafiz-gateway hafiz-rest hafiz-storage hafiz-imgproxy hafiz-functions)
statuses=$(docker inspect --format '{{.Name}}={{.State.Health.Status}}' "${services[@]}")
while IFS='=' read -r name status; do
  if [[ "$status" != "healthy" ]]; then
    echo "Unhealthy service: ${name#/} (${status:-unknown})" >&2
    exit 1
  fi
done <<< "$statuses"
