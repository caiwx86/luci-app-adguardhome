#!/bin/sh
# Functional tests for the AdGuardHome redirect/startup state machine.
# They run entirely from a temporary directory and never touch a real
# router service.

set -u
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
INIT="$ROOT/root/etc/init.d/AdGuardHome"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

export ADG_RUN_DIR="$TMP/run"
export ADG_LOCK_DIR="$TMP/lock"
export ADG_KEEP_D="$TMP/keep"
export ADG_DNSMASQ_STATE="$TMP/dnsmasq-upstream.state"
mkdir -p "$ADG_RUN_DIR" "$ADG_LOCK_DIR" "$ADG_KEEP_D" "$TMP/work"

UCI_LOG="$TMP/uci.log"
RELOAD_LOG="$TMP/reload.log"
PROCD_LOG="$TMP/procd.log"
TEST_LOG="$TMP/test.log"
: > "$UCI_LOG"; : > "$RELOAD_LOG"; : > "$PROCD_LOG"; : > "$TEST_LOG"

PASS=0
FAIL=0

ok() {
	printf 'ok %s\n' "$1"
	PASS=$((PASS + 1))
}
no() {
	printf 'FAIL %s\n' "$1"
	FAIL=$((FAIL + 1))
}

config_load() { :; }

config_get() {
	local __var="$1" __section="$2" __opt="$3" __def="${4:-}"
	case "$__opt" in
	hashpass) eval "$__var=''" ;;
	configpath) eval "$__var='$TMP/agh.yaml'" ;;
	workdir) eval "$__var='$TMP/work'" ;;
	backupfile) eval "$__var=''" ;;
	binpath) eval "$__var='$TMP/AdGuardHome'" ;;
	httpport) eval "$__var='3000'" ;;
	upprotect) eval "$__var=''" ;;
	logfile) eval "$__var=''" ;;
	user|group) eval "$__var=''" ;;
	gc|maxprocs|memlimit) eval "$__var='0'" ;;
	redirect) eval "$__var='redirect'" ;;
	old_redirect) eval "$__var='none'" ;;
	old_port) eval "$__var='0'" ;;
	old_enabled) eval "$__var='0'" ;;
	dns.port) eval "$__var='1953'" ;;
	*) eval "$__var='$__def'" ;;
	esac
}

config_get_bool() {
	local __var="$1" __opt="$3" __def="${4:-0}"
	case "$__opt" in
	enabled) eval "$__var='1'" ;;
	*) eval "$__var='$__def'" ;;
	esac
}

uci() {
	local args="$*"
	echo "uci $args" >> "$UCI_LOG"
	case "$args" in
	*"get AdGuardHome.AdGuardHome.enabled"*) echo 1 ;;
	*"get AdGuardHome.AdGuardHome.redirect"*) echo redirect ;;
	*"get AdGuardHome.AdGuardHome.binpath"*) echo "$TMP/AdGuardHome" ;;
	*"get AdGuardHome.AdGuardHome.workdir"*) echo "$TMP/work" ;;
	*"get AdGuardHome.AdGuardHome.upprotect"*) return 1 ;;
	*"get dhcp.@dnsmasq[0].port"*) echo 53 ;;
	*"commit AdGuardHome"*) echo commit >> "$RELOAD_LOG" ;;
	*) : ;;
	esac
}

nft() { :; }
iptables() { :; }
ip6tables() { :; }
logger() { echo "logger $*" >> "$TEST_LOG"; }
pgrep() { return 1; }

sleep() { :; }

procd_open_instance() { echo open >> "$PROCD_LOG"; }
procd_set_param() { echo "set $*" >> "$PROCD_LOG"; }
procd_close_instance() { echo close >> "$PROCD_LOG"; }
procd_add_jail() { :; }
procd_add_jail_mount() { :; }
procd_add_jail_mount_rw() { :; }
procd_add_reload_trigger() { :; }

. "$INIT"

# These functions are defined by the init script, so install the mocks
# after sourcing it.
config_editor() {
	case "$1" in
	dns.port) echo 1953 ;;
	*) : ;;
	esac
}
port_has_agh() { return 0; }
prepare_dns_ports() { :; }
stop_agh_processes() { :; }
restore_normal_dns() { :; }
do_crontab() { :; }
get_filesystem() { echo ext4; }
get_tz() { SET_TZ=""; }
start_lease_sync() { :; }
clear_redirect_rules() { :; }
set_redirect_rules() { :; }
stop_forward_dnsmasq() { :; }
set_forward_dnsmasq() { :; }

# Test 1: redirect state must not be written to UCI, because
# procd_add_reload_trigger would then reload the service in a loop.
: > "$UCI_LOG"; : > "$RELOAD_LOG"; rm -f "$ADG_RUN_DIR/AdGuardHome-redirect.state"
_do_redirect 1 >/dev/null 2>&1
if grep -q 'commit AdGuardHome' "$UCI_LOG"; then
	no "redirect state must not commit AdGuardHome"
else
	ok "redirect state does not commit AdGuardHome"
fi
if [ -s "$RELOAD_LOG" ]; then
	no "redirect must not trigger procd reload"
else
	ok "redirect does not trigger procd reload"
fi
if [ -f "$ADG_RUN_DIR/AdGuardHome-redirect.state" ]; then
	ok "redirect state is persisted at runtime"
else
	no "redirect state is not persisted at runtime"
fi

# Test 1b: stopping must also keep the state out of UCI.
: > "$UCI_LOG"; : > "$RELOAD_LOG"
_do_redirect 0 >/dev/null 2>&1
if grep -q 'commit AdGuardHome' "$UCI_LOG" || [ -s "$RELOAD_LOG" ]; then
	no "redirect stop must not commit/reload AdGuardHome"
else
	ok "redirect stop does not commit/reload AdGuardHome"
fi
if [ "$(cat "$ADG_RUN_DIR/AdGuardHome-redirect.state" 2>/dev/null)" = "redirect|1953|0" ]; then
	ok "redirect stop persists the disabled state"
else
	no "redirect stop does not persist the disabled state"
fi

# Test 2: a normal start_service must not commit AdGuardHome, otherwise
# procd's reload trigger restarts it immediately.
: > "$ADG_RUN_DIR/AdGuardHome-redirect.state"
printf 'dns:\n  port: 1953\n' > "$TMP/agh.yaml"
printf '#!/bin/sh\nexit 0\n' > "$TMP/AdGuardHome"
chmod +x "$TMP/AdGuardHome"
: > "$UCI_LOG"; : > "$RELOAD_LOG"; : > "$PROCD_LOG"
start_service
if [ -s "$RELOAD_LOG" ]; then
	no "start_service must not trigger a reload (loop)"
else
	ok "start_service does not trigger a reload"
fi
if grep -q '^set command' "$PROCD_LOG"; then
	ok "start_service registers a procd command"
else
	no "start_service did not register a procd command"
fi

# Test 3: no procd file watch on /etc/hosts.
if grep -q 'procd_set_param file' "$INIT"; then
	no "init must not watch /etc/hosts with procd"
else
	ok "init does not watch /etc/hosts with procd"
fi

printf '\nfunctional tests: %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
