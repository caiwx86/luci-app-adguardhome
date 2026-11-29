#!/bin/sh
# Import AdGuard Home's DHCP leases into the OpenWrt dnsmasq lease file.
# Only runs in exchange mode and only when AdGuard Home's own DHCP server
# is enabled, so a disabled AGH DHCP configuration cannot wipe dnsmasq's
# live leases.

CONFIG=
WORKDIR=
LEASES_JSON=
LEASE_FILE=
MODE=
DHCP_ENABLED=
INTERVAL=

refresh_config()
{
	local cp wd lf

	CONFIG="$ADG_CONFIGPATH"
	if [ -z "$ADG_CONFIGPATH" ]; then
		cp=$(uci -q get AdGuardHome.AdGuardHome.configpath 2>/dev/null)
		[ -n "$cp" ] && CONFIG="$cp"
	fi
	[ -n "$CONFIG" ] || CONFIG=/etc/AdGuardHome.yaml

	WORKDIR="$ADG_WORKDIR"
	if [ -z "$ADG_WORKDIR" ]; then
		wd=$(uci -q get AdGuardHome.AdGuardHome.workdir 2>/dev/null)
		[ -n "$wd" ] && WORKDIR="$wd"
	fi
	[ -n "$WORKDIR" ] || WORKDIR=/etc/AdGuardHome

	LEASES_JSON="$ADG_LEASES_JSON"
	[ -n "$LEASES_JSON" ] || LEASES_JSON="$WORKDIR/data/leases.json"

	LEASE_FILE="$ADG_DHCP_LEASES"
	if [ -z "$ADG_DHCP_LEASES" ]; then
		lf=$(uci -q get dhcp.@dnsmasq[0].leasefile 2>/dev/null)
		[ -n "$lf" ] && LEASE_FILE="$lf"
	fi
	[ -n "$LEASE_FILE" ] || LEASE_FILE=/tmp/dhcp.leases

	MODE="$ADG_MODE"
	[ -n "$MODE" ] || MODE=$(uci -q get AdGuardHome.AdGuardHome.redirect 2>/dev/null)

	DHCP_ENABLED="$ADG_DHCP_ENABLED"
	if [ -z "$ADG_DHCP_ENABLED" ]; then
		DHCP_ENABLED=$(awk '
			/^dhcp:[[:space:]]*$/ { in_dhcp=1; next }
			in_dhcp && /^[^[:space:]]/ { in_dhcp=0 }
			in_dhcp && /^[[:space:]]+enabled:[[:space:]]*true/ { print "1"; exit }
		' "$CONFIG" 2>/dev/null)
	fi
}

parse_expiry()
{
	local expires="$1" clean ts
	[ -n "$expires" ] || return 1
	clean=$(printf '%s' "$expires" | sed 's/[.][0-9]*//; s/T/ /; s/Z$//')
	ts=$(date -u -d "$clean" +%s 2>/dev/null) || ts=""
	if [ -z "$ts" ]; then
		ts=$(date -u -D '%Y-%m-%d %H:%M:%S' -d "$clean" +%s 2>/dev/null) || ts=""
	fi
	[ -n "$ts" ] || return 1
	echo "$ts"
}

sync_once()
{
	local now tmp raw count parse_fail expires_ts tab

	refresh_config

	[ "$MODE" = "exchange" ] || return 0
	[ "$DHCP_ENABLED" = "1" ] || [ "$DHCP_ENABLED" = "true" ] || return 0
	[ -f "$LEASES_JSON" ] || return 0

	if ! command -v jq >/dev/null 2>&1; then
		logger -t AdGuardHome "lease sync: jq is not installed"
		return 1
	fi
	jq -e '.leases | type == "array"' "$LEASES_JSON" >/dev/null 2>&1 || return 0

	now="$ADG_NOW"
	[ -n "$now" ] || now=$(date -u +%s)
	case "$now" in
	''|*[!0-9]*) return 0 ;;
	esac

	tmp="$LEASE_FILE.agh.$$"
	raw="$tmp.raw"
	: > "$tmp" || return 1
	if ! jq -r '.leases[]? | [ (.expires // ""), (.mac // ""), (.ip // ""), (.hostname // "") ] | @tsv' "$LEASES_JSON" > "$raw" 2>/dev/null; then
		rm -f "$tmp" "$raw"
		return 1
	fi

	count=0
	parse_fail=0
	tab=$(printf '\t')
	while IFS="$tab" read -r expires mac ip hostname; do
		[ -n "$mac" ] || continue
		[ -n "$ip" ] || continue
		case "$mac" in
		*[!0-9A-Fa-f:-]*) continue ;;
		esac
		case "$ip" in
		*[!0-9A-Fa-f:.]*) continue ;;
		esac
		if ! expires_ts=$(parse_expiry "$expires"); then
			parse_fail=$((parse_fail + 1))
			continue
		fi
		[ "$expires_ts" -ge "$now" ] || continue
		case "$hostname" in
		''|*[!A-Za-z0-9._-]*) hostname='*' ;;
		esac
		echo "$expires_ts $mac $ip $hostname *" >> "$tmp"
		count=$((count + 1))
	done < "$raw"
	rm -f "$raw"

	# Do not clear a good lease file if the expiry format changed and
	# every value failed to parse.
	if [ "$parse_fail" -gt 0 ] && [ "$count" -eq 0 ]; then
		logger -t AdGuardHome "lease sync: cannot parse $parse_fail lease expiry value(s)"
		rm -f "$tmp"
		return 1
	fi
	if [ -f "$LEASE_FILE" ] && cmp -s "$tmp" "$LEASE_FILE"; then
		rm -f "$tmp"
		return 0
	fi
	if ! cat "$tmp" > "$LEASE_FILE"; then
		logger -t AdGuardHome "lease sync: failed to write $LEASE_FILE"
		rm -f "$tmp"
		return 1
	fi
	rm -f "$tmp"
	logger -t AdGuardHome "lease sync: updated $count lease(s) from AdGuard Home"
	return 0
}

INTERVAL="$AGH_LEASES_INTERVAL"
[ -n "$INTERVAL" ] || INTERVAL=30
case "$INTERVAL" in
''|*[!0-9]*|0) INTERVAL=30 ;;
esac

case "$1" in
watch)
	while :; do
		sync_once
		sleep "$INTERVAL"
	done
	;;
*)
	sync_once
	;;
esac
