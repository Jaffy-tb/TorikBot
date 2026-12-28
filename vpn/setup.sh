#!/usr/bin/env bash
# Builds docker-compose.vpn.yml from the VPN folders in vpn/.
# One folder = one VPN = one Gluetun container = one IP.
#
#   vpn/<name>/*.conf   WireGuard profile
#   vpn/<name>/*.ovpn   OpenVPN profile (put the login in vpn/<name>/vpn.env)
#   vpn/<name>/vpn.env  optional extra Gluetun settings, or on its own a built-in
#                       provider (e.g. VPN_SERVICE_PROVIDER=windscribe)
#
# Folder names: lowercase letters, numbers and dashes. Folders starting with _ are skipped.
# Run it again whenever you add, change or remove a VPN, then: docker compose up -d
set -euo pipefail
cd "$(dirname "$0")/.."

ROOT=$(pwd)
OUT=docker-compose.vpn.yml
GLUETUN_IMAGE="${GLUETUN_IMAGE:-qmcgaw/gluetun:v3}"
names=()
services=""

# Gluetun needs an IP address as the VPN server, but many providers (Windscribe
# included) put a hostname in their profiles, and IPv6 addresses Gluetun rejects.
# We fix both in a copy under vpn/<name>/.resolved/; the original is never changed.
is_ip() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ || "$1" == *:* ]]; }
resolve_ip() {
  local ip
  ip=$(getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1{print $1}')
  [ -n "$ip" ] || ip=$(getent hosts "$1" 2>/dev/null | awk 'NR==1{print $1}')
  printf '%s' "$ip"
}
# resolved_copy <src> <name> <kind>: prints the path to mount (the original, or a
# corrected copy in vpn/<name>/.resolved/); returns 1 if the VPN can't be used.
# Corrections: hostname server -> IP (Gluetun needs an IP), and for WireGuard,
# IPv6 entries dropped from Address/AllowedIPs/DNS (Gluetun runs IPv4 only here).
resolved_copy() {
  local src=$1 name=$2 kind=$3 host ip="" dest has_v6=0
  if [ "$kind" = wireguard ]; then
    host=$(awk -F= 'tolower($1) ~ /^[ \t]*endpoint[ \t]*$/ {v=$2; sub(/^[ \t]+/,"",v); sub(/[ \t\r]+$/,"",v); sub(/:[0-9]+$/,"",v); gsub(/[][]/,"",v); print v; exit}' "$src")
    awk -F= 'tolower($1) ~ /^[ \t]*(address|allowedips|dns)[ \t]*$/ && $2 ~ /:/ {f=1} END{exit !f}' "$src" && has_v6=1
  else
    host=$(awk 'tolower($1)=="remote"{print $2; exit}' "$src")
  fi
  if [ -z "$host" ]; then echo "Warning: no server address found in $src" >&2; fi
  if [ -n "$host" ] && ! is_ip "$host"; then
    ip=$(resolve_ip "$host")
    if [ -z "$ip" ]; then echo "Skipping vpn/$name: could not look up $host (check this server's internet/DNS)." >&2; return 1; fi
  fi
  if [ -z "$ip" ] && [ "$has_v6" = 0 ]; then printf '%s' "$src"; return 0; fi
  mkdir -p "vpn/$name/.resolved"
  dest="vpn/$name/.resolved/$(basename "$src")"
  if [ "$kind" = wireguard ]; then
    awk -v ip="$ip" '
      function key(line,  k) { k=line; sub(/=.*/,"",k); gsub(/[ \t]/,"",k); return tolower(k) }
      {
        sub(/\r$/,"")
        k = key($0)
        if (k=="endpoint" && ip!="") { port=$0; sub(/.*:/,"",port); print "Endpoint = " ip ":" port; next }
        if (k=="address" || k=="allowedips" || k=="dns") {
          v=$0; sub(/^[^=]*=/,"",v); n=split(v, parts, ","); out=""
          for (i=1;i<=n;i++) { p=parts[i]; gsub(/[ \t]/,"",p); if (p!="" && p !~ /:/) out = out (out==""?"":", ") p }
          if (out=="") next
          name = (k=="address"?"Address":(k=="allowedips"?"AllowedIPs":"DNS"))
          print name " = " out; next
        }
        print
      }' "$src" > "$dest"
    if ! grep -qiE '^[[:space:]]*Address[[:space:]]*=' "$dest"; then echo "Skipping vpn/$name: its WireGuard profile has no IPv4 address (Address line). Generate an IPv4 profile." >&2; return 1; fi
    [ "$has_v6" = 1 ] && echo "  removed IPv6 entries (Gluetun here is IPv4 only)" >&2
  else
    # Only the first "remote" line is used by Gluetun; point it at the IP.
    awk -v ip="$ip" 'tolower($1)=="remote" && !done {$2=ip; done=1} {print}' "$src" > "$dest"
  fi
  chmod 600 "$dest" 2>/dev/null || true
  [ -n "$ip" ] && echo "  $host -> $ip (run this script again if the VPN stops working; the IP may change)" >&2
  echo "  using corrected copy $dest (your original is unchanged)" >&2
  printf '%s' "$dest"
}

for dir in vpn/*/; do
  [ -d "$dir" ] || continue
  name=$(basename "$dir")
  case "$name" in _*) continue ;; esac
  if ! [[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]]; then
    echo "Skipping vpn/$name: use lowercase letters, numbers and dashes only (e.g. windscribe-nl)." >&2
    continue
  fi
  wg=$(find "$dir" -maxdepth 1 -type f -name '*.conf' | sort | head -n1)
  ovpn=$(find "$dir" -maxdepth 1 -type f -name '*.ovpn' | sort | head -n1)
  envfile="${dir}vpn.env"
  env_lines="      HTTPPROXY: \"on\"
      HTTPPROXY_LOG: \"off\"
      TZ: \"\${TZ:-UTC}\""
  volume_lines=""
  if [ -n "$wg" ]; then
    kind="WireGuard ($(basename "$wg"))"
    wg=$(resolved_copy "$wg" "$name" wireguard) || continue
    env_lines="      VPN_SERVICE_PROVIDER: custom
      VPN_TYPE: wireguard
$env_lines"
    volume_lines="    volumes:
      - ./$wg:/gluetun/wireguard/wg0.conf:ro"
  elif [ -n "$ovpn" ]; then
    kind="OpenVPN ($(basename "$ovpn"))"
    ovpn=$(resolved_copy "$ovpn" "$name" openvpn) || continue
    env_lines="      VPN_SERVICE_PROVIDER: custom
      VPN_TYPE: openvpn
      OPENVPN_CUSTOM_CONFIG: /gluetun/custom.ovpn
$env_lines"
    volume_lines="    volumes:
      - ./$ovpn:/gluetun/custom.ovpn:ro"
    [ -f "$envfile" ] || echo "Note: vpn/$name has no vpn.env. Most OpenVPN providers need OPENVPN_USER and OPENVPN_PASSWORD there." >&2
  elif [ -f "$envfile" ]; then
    kind="provider settings from vpn.env"
  else
    echo "Skipping vpn/$name: no .conf, .ovpn or vpn.env inside." >&2
    continue
  fi
  env_file_lines=""
  [ -f "$envfile" ] && env_file_lines="    env_file:
      - ./${envfile}"
  services+="
  gluetun-$name:
    image: $GLUETUN_IMAGE
    container_name: torikbot-vpn-$name
    restart: unless-stopped
    cap_add:
      - NET_ADMIN
    devices:
      - /dev/net/tun:/dev/net/tun
    environment:
$env_lines
${env_file_lines:+$env_file_lines
}${volume_lines:+$volume_lines
}"
  names+=("$name")
  echo "VPN $name: $kind"
done

joined=$(IFS=,; echo "${names[*]:-}")
# TorikBot reads the VPN list from vpn/active.txt when docker-compose.yml mounts ./vpn,
# so adding or removing a VPN doesn't restart TorikBot. Older compose files without
# that mount get the list as TORIKBOT_VPNS instead.
printf '%s\n' "${names[@]:-}" | sed '/^$/d' > vpn/active.txt
vpn_mounted=0
grep -Eq '^[[:space:]]*-[[:space:]]*"?\./vpn:/app/vpn' docker-compose.yml 2>/dev/null && vpn_mounted=1
{
  echo "# Generated by vpn/setup.sh. Do not edit: change the folders in vpn/ and run the script again."
  if [ -z "$services" ] && [ "$vpn_mounted" = 1 ]; then
    echo "services: {}"
  else
    echo "services:"
    printf '%s' "$services"
    if [ "$vpn_mounted" = 0 ]; then
      echo "  minecraft-storage:"
      echo "    environment:"
      echo "      TORIKBOT_VPNS: \"$joined\""
    fi
  fi
} > "$OUT"

# Make plain "docker compose" commands include the VPN file.
touch .env
if grep -qx 'COMPOSE_FILE=docker-compose.yml:docker-compose.vpn.yml' .env; then
  :   # already right; leave .env (and its owner) alone
elif grep -q '^COMPOSE_FILE=' .env; then
  sed -i 's|^COMPOSE_FILE=.*|COMPOSE_FILE=docker-compose.yml:docker-compose.vpn.yml|' .env
else
  printf '\n# Added by vpn/setup.sh so docker compose also loads the VPN containers.\nCOMPOSE_FILE=docker-compose.yml:docker-compose.vpn.yml\n' >> .env
fi

echo
if [ ${#names[@]} -eq 0 ]; then
  echo "No VPNs found. Bots will connect from this server's own IP."
else
  echo "Wrote $OUT with ${#names[@]} VPN(s): $joined"
fi
echo "Now run (from any folder):"
echo "  cd \"$ROOT\" && docker compose up -d --remove-orphans"
echo "docker compose only picks up the VPNs when run from that folder (it reads COMPOSE_FILE from .env there)."
