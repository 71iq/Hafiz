#!/bin/bash
# Engagement WP-29 (spec v4, 3.15): calls the web-push Edge Function, which sends the web push
# reminders that are due. Installed as /usr/local/sbin/hafiz-webpush and run by hafiz-webpush.timer.
# The function is reached over the loopback gateway only; Caddy has no public route to it. The server
# key and the anon key are passed to curl on standard input, so neither shows in the process list.
# Until an administrator sets WEB_PUSH_SERVER_KEY in /etc/hafiz/functions.env this does nothing.
set -euo pipefail
read_value() { sed -n "s/^$1=//p" "$2" | tr -d '\r' | tail -n 1; }
server_key="$(read_value WEB_PUSH_SERVER_KEY /etc/hafiz/functions.env)"
anon_key="$(read_value ANON_KEY /etc/hafiz/supabase.env)"
if [[ -z $server_key || -z $anon_key ]]; then
  echo "web push is not configured; nothing sent"
  exit 0
fi
curl --config - <<CONFIG
url = "http://127.0.0.1:8100/functions/v1/web-push"
request = "POST"
fail
silent
show-error
connect-timeout = 10
max-time = 140
output = "/dev/null"
header = "apikey: ${anon_key}"
header = "Authorization: Bearer ${anon_key}"
header = "x-hafiz-webpush-key: ${server_key}"
header = "Content-Type: application/json"
data = "{}"
CONFIG
