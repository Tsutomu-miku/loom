#!/bin/sh
set -eu
umask 077

root=${1:?Specify the persistent Loom runtime directory}
target=${LOOM_CLOUD_TUNNEL_TARGET:-$(cat "$root/secrets/cloud-tunnel.target")}
port=${LOOM_PORT:-${NASHUB_PORT:-3090}}
test -r "$root/secrets/cloud-tunnel.key"
test -s "$root/secrets/cloud-tunnel.known_hosts"
mkdir -p "$root/logs"

exec 9>"$root/cloud-tunnel.lock"
flock -n 9 || exit 0
exec >>"$root/logs/cloud-tunnel.log" 2>&1
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy

child=
stop() {
  trap - TERM INT
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 0
}
trap stop TERM INT

delay=2
while :; do
  started=$(date +%s)
  ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes \
    -o "UserKnownHostsFile=$root/secrets/cloud-tunnel.known_hosts" \
    -o IdentitiesOnly=yes -i "$root/secrets/cloud-tunnel.key" \
    -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes -NT -R "127.0.0.1:13081:127.0.0.1:$port" \
    -- "$target" </dev/null 9>&- &
  child=$!
  wait "$child" || true
  child=

  if [ "$(date +%s)" -ge "$((started + 30))" ]; then delay=2; fi
  printf '%s Tunnel disconnected. Retrying in %s seconds.\n' "$(date -u +%FT%TZ)" "$delay"
  sleep "$delay" 9>&- &
  child=$!
  wait "$child" || true
  child=
  delay=$((delay * 2))
  if [ "$delay" -gt 30 ]; then delay=30; fi
done
