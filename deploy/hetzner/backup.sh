#!/bin/bash
set -euo pipefail
umask 077
exec 9<>/run/hafiz/operation.lock
flock 9
root=/var/backups/hafiz
stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$root"
folder="$root/$stamp.partial"
mkdir "$folder"
writers=(hafiz-auth hafiz-rest hafiz-storage hafiz-functions)
writers_stopped=0
writers_started=0
storage_pid=""
# Bound parallel gzip to 2 threads to stay well within hafiz-backup.service's CPUQuota=50% / 384M RAM.
tar_gz() {
  if command -v pigz >/dev/null 2>&1; then
    tar -I 'pigz -p 2' "$@"
  else
    tar -z "$@"
  fi
}
restart_writers() {
  backup_status=$?
  if [[ -n "$storage_pid" ]]; then
    wait "$storage_pid" 2>/dev/null || backup_status=1
  fi
  if [[ "$writers_stopped" == 1 ]]; then
    if [[ "$writers_started" == 0 ]]; then
      docker start "${writers[@]}" >/dev/null || backup_status=1
      writers_started=1
    fi
    ready=0
    for attempt in {1..30}; do
      if /usr/local/sbin/hafiz-health; then ready=1; break; fi
      sleep 2
    done
    [[ "$ready" == 1 ]] || backup_status=1
  fi
  exit "$backup_status"
}
/usr/local/sbin/hafiz-health
trap restart_writers EXIT
docker stop --time 30 "${writers[@]}" >/dev/null
writers_stopped=1
# Snapshot host storage in parallel with the frozen PostgreSQL dump to minimize writer downtime.
tar_gz -C /opt/hafiz/supabase -cf "$folder/storage.tar.gz" volumes/storage &
storage_pid=$!
docker exec hafiz-db pg_dump -U supabase_admin -d postgres --format=custom > "$folder/database.dump"
docker exec -i hafiz-db psql -U supabase_admin -d postgres -XAt -v ON_ERROR_STOP=1 > "$folder/fingerprints.jsonl" <<'SQL'
SELECT format(
  'SELECT json_build_object(''table'', %L, ''rows'', count(*), ''sha256'', encode(sha256(convert_to(coalesce(string_agg(h, '''' ORDER BY h), ''''), ''UTF8'')), ''hex'')) FROM (SELECT encode(sha256(convert_to(row_to_json(t)::text, ''UTF8'')), ''hex'') h FROM %I.%I t) rows;',
  schemaname || '.' || tablename, schemaname, tablename
) FROM pg_tables WHERE schemaname IN ('public', 'auth', 'storage') ORDER BY schemaname, tablename
\gexec
SQL
docker exec hafiz-db pg_dumpall -U supabase_admin --globals-only > "$folder/roles.sql"
docker exec hafiz-db tar -C /etc/postgresql-custom -czf - . > "$folder/database-config.tar.gz"
wait "$storage_pid"
storage_pid=""
# Frozen database and storage snapshots are complete; resume writers immediately so containers
# boot while host configuration archival and checksum verification finish.
docker start "${writers[@]}" >/dev/null
writers_started=1
tar_gz -cf "$folder/configuration.tar.gz" \
  /etc/hafiz /etc/caddy/hafiz.caddy /etc/systemd/system/hafiz*.service \
  /etc/systemd/system/hafiz*.timer /etc/tmpfiles.d/hafiz.conf \
  /usr/local/sbin/hafiz-* /usr/local/bin/hafiz-receive \
  /etc/sudoers.d/hafiz-deploy /var/lib/hafizdeploy/.ssh/authorized_keys \
  /opt/hafiz/supabase/volumes/functions
readlink /opt/hafiz/current > "$folder/release.txt"
(cd "$folder" && sha256sum database.dump fingerprints.jsonl roles.sql database-config.tar.gz storage.tar.gz configuration.tar.gz release.txt > SHA256SUMS)
mv "$folder" "$root/$stamp"
# Complete dated backups only. Partial backups require operator review.
find "$root" -mindepth 1 -maxdepth 1 -type d -mtime +7 \
  -regextype posix-extended -regex '.*/[0-9]{8}T[0-9]{6}Z' -exec rm -r -- {} +
echo "Backup complete: $root/$stamp"
