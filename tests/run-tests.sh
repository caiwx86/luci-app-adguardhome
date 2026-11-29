#!/bin/sh
# Functional unit tests for the AdGuardHome init script.
# Runs on a developer machine without touching the real service.

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
INIT="$ROOT/root/etc/init.d/AdGuardHome"

TMPBASE=/tmp
[ -n "$TMPDIR" ] && TMPBASE="$TMPDIR"
TMP=$(mktemp -d "$TMPBASE/adg-tests.XXXXXX") || exit 1
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

COUNT=0
PASS=0
FAIL=0

extra_command() { :; }
. "$INIT"
logger() { :; }

NET="$TMP/net"
PROC="$TMP/proc"
mkdir -p "$NET" "$PROC"

cat > "$NET/tcp" <<'EOF'
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:0035 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 111 1 0000000000000000 100 0 0 10 0
   1: 00000000:14E9 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 555 1 0000000000000000 100 0 0 10 0
   2: 00000000:0035 00000000:0000 06 00000000:00000000 00:00000000 00000000     0        0 666 1 0000000000000000 100 0 0 10 0
EOF
cat > "$NET/tcp6" <<'EOF'
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000000000000:07A1 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 333 1 0000000000000000 100 0 0 10 0
EOF
cat > "$NET/udp" <<'EOF'
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 222 1 0000000000000000 100 0 0 10 0
   1: 00000000:00FD 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 444 1 0000000000000000 100 0 0 10 0
EOF
cat > "$NET/udp6" <<'EOF'
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
EOF

mkdir -p "$PROC/100/fd" "$PROC/200/fd" "$PROC/300/fd"
echo AdGuardHome > "$PROC/100/comm"
echo dnsmasq > "$PROC/200/comm"
echo other > "$PROC/300/comm"
ln -s 'socket:[111]' "$PROC/100/fd/3"
ln -s 'socket:[222]' "$PROC/200/fd/4"
ln -s 'socket:[444]' "$PROC/300/fd/5"

TEST_FAIL=0
eq() {
    if [ "$1" = "$2" ]; then
        echo "  ok: $3"
    else
        echo "  FAIL: $3 (got '$1' want '$2')"
        TEST_FAIL=1
    fi
}

run_test() {
    COUNT=$((COUNT + 1))
    if ( "$1" ); then
        PASS=$((PASS + 1))
        echo "ok $2"
    else
        FAIL=$((FAIL + 1))
        echo "not ok $2"
    fi
}

test_port_inodes() {
    TEST_FAIL=0
    ADG_PROC_NET_DIR="$NET"
    eq "$(port_inodes 53 | sed -n '1p')" "111" "port_inodes 53 first"
    eq "$(port_inodes 53 | sed -n '2p')" "222" "port_inodes 53 udp"
    eq "$(port_inodes 1953)" "333" "port_inodes tcp6"
    eq "$(port_inodes 253)" "444" "port_inodes udp 253"
    eq "$(port_inodes 5353)" "555" "port_inodes 5353"
    case "$(port_inodes 53)" in
    *666*) TEST_FAIL=1; echo "  FAIL: TIME_WAIT inode was returned" ;;
    esac
    port_free 53
    eq "$?" "1" "port 53 occupied"
    port_free 3000
    eq "$?" "0" "port 3000 free"
    return "$TEST_FAIL"
}

test_port_pids_fallback() {
    TEST_FAIL=0
    ADG_PROC_NET_DIR="$NET"
    ADG_PROC_ROOT="$PROC"
    ADG_NETSTAT=none
    binpath=/tmp/AdGuardHome
    eq "$(port_pids 53)" "100 200" "fallback pids 53"
    eq "$(port_pids 253)" "300" "fallback pids 253"
    port_has_agh 53
    eq "$?" "0" "port 53 owned by AGH"
    port_owned_by_dnsmasq 53
    eq "$?" "0" "port 53 owned by dnsmasq"
    eq "$(pid_name 100)" "AdGuardHome" "pid_name"
    return "$TEST_FAIL"
}

test_port_pids_netstat() {
    TEST_FAIL=0
    ADG_PROC_NET_DIR="$NET"
    ADG_PROC_ROOT="$PROC"
    cat > "$TMP/netstat.out" <<'EOF'
tcp        0      0 0.0.0.0:53              0.0.0.0:*               LISTEN      777/AdGuardHome
udp        0      0 0.0.0.0:53              0.0.0.0:*                           888/dnsmasq
tcp        0      0 0.0.0.0:253             0.0.0.0:*               LISTEN      999/other
EOF
    cat > "$TMP/fake-netstat" <<EOF
#!/bin/sh
cat "$TMP/netstat.out"
EOF
    chmod +x "$TMP/fake-netstat"
    ADG_NETSTAT="$TMP/fake-netstat"
    eq "$(port_pids 53)" "777 888" "netstat pids 53"
    eq "$(port_pids 253)" "999" "netstat pids 253"
    return "$TEST_FAIL"
}

test_config_editor() {
    TEST_FAIL=0
    local f="$TMP/adg.yaml"
    cat > "$f" <<'EOF'
users:
- name: admin
  password: OLD
dns:
  bind_hosts:
  - 0.0.0.0
  port: 5553
tls:
  port: 443
EOF
    config_editor "users.password" "NEW" "$f"
    eq "$?" "0" "write users.password"
    config_editor "dns.port" "1953" "$f"
    eq "$?" "0" "write dns.port"
    eq "$(config_editor "dns.port" "" "$f" 1)" "1953" "read dns.port"
    eq "$(config_editor "users.password" "" "$f" 1)" "NEW" "read users.password"
    grep -q '^  password: NEW$' "$f"
    eq "$?" "0" "password line preserved"
    grep -q '^  port: 1953$' "$f"
    eq "$?" "0" "dns port written"
    grep -q '^  port: 443$' "$f"
    eq "$?" "0" "tls port untouched"
    return "$TEST_FAIL"
}

test_config_editor_indented() {
    TEST_FAIL=0
    local f="$TMP/adg2.yaml"
    cat > "$f" <<'EOF'
users:
  - name: admin
    password: OLD
dns:
  port: 5553
EOF
    config_editor "users.password" "NEW2" "$f"
    eq "$(config_editor "users.password" "" "$f" 1)" "NEW2" "indented users password"
    config_editor "dns.port" "1953" "$f"
    eq "$(config_editor "dns.port" "" "$f" 1)" "1953" "indented dns port"
    return "$TEST_FAIL"
}

test_prepare() {
    TEST_FAIL=0
    local CALLS OWN53
    stop_agh_processes() { CALLS="$CALLS stop"; }
    ensure_dnsmasq_port() { CALLS="$CALLS dns=$1"; return 0; }
    port_free() { [ "$1" = "53" ] && [ "$OWN53" = "1" ] && return 1; return 0; }
    port_owned_by_dnsmasq() { [ "$1" = "53" ] && [ "$OWN53" = "1" ]; }
    free_port_force() { CALLS="$CALLS free=$1"; return 0; }
    config_editor() { CALLS="$CALLS yaml=$2"; }
    wait_port_free() { return 0; }
    logger() { :; }

    OWN53=0; CALLS=""
    prepare_dns_ports exchange
    eq "$CALLS" " stop dns=253 yaml=53" "exchange ports"

    OWN53=0; CALLS=""
    prepare_dns_ports redirect
    eq "$CALLS" " stop dns=53 yaml=1953" "redirect ports"

    OWN53=1; CALLS=""
    ensure_dnsmasq_port() { CALLS="$CALLS dns=$1"; return 1; }
    prepare_dns_ports exchange
    eq "$CALLS" " stop dns=253 dns=253 yaml=53" "dnsmasq stuck on 53 not killed"
    return "$TEST_FAIL"
}

test_ensure_dnsmasq() {
    TEST_FAIL=0
    local CUR OWN RESTARTS STOPS
    uci() {
        local a
        for a in "$@"; do
            case "$a" in
            *".port="*) CUR="$(printf '%s' "$a" | cut -d= -f2)" ;;
            esac
        done
        case "$*" in
        *"get dhcp.@dnsmasq[0].port"*) echo "$CUR" ;;
        esac
    }
    port_owned_by_dnsmasq() { [ "$1" = "$CUR" ] && [ "$OWN" = "1" ]; }
    port_free() { return 0; }
    free_port_force() { :; }
    restart_dnsmasq_on() { RESTARTS="$RESTARTS $1/$2"; CUR="$1"; return 0; }
    wait_port_listen() { return 0; }
    dnsmasq_stop() { STOPS=$((STOPS + 1)); }
    dnsmasq_start() { :; }

    CUR=53; OWN=0; RESTARTS=""; STOPS=0
    ensure_dnsmasq_port 253
    eq "$CUR" "253" "ensure moves to 253"
    eq "$RESTARTS" " 253/53" "ensure restart args"

    CUR=253; OWN=1; RESTARTS=""; STOPS=0
    ensure_dnsmasq_port 253
    eq "$RESTARTS" "" "ensure stays when listening"

    CUR=53; OWN=0; RESTARTS=""; STOPS=0
    restart_dnsmasq_on() { return 1; }
    ensure_dnsmasq_port 253
    eq "$STOPS" "1" "ensure stop/start fallback"
    eq "$CUR" "253" "ensure UCI after fallback"
    return "$TEST_FAIL"
}

test_reload_order() {
    TEST_FAIL=0
    stop() { echo STOP; }
    start() { echo START; }
    local out want
    out="$(reload_service)"
    want='AdGuardHome reloading
STOP
START'
    eq "$out" "$want" "reload stop before start"
    return "$TEST_FAIL"
}

test_stop_agh() {
    TEST_FAIL=0
    local AGH_RUNNING=1
    binpath=/tmp/AdGuardHome
    agh_pids() { [ "$AGH_RUNNING" = "1" ] && echo 4242; }
    kill() {
        case "$1" in
        -TERM) AGH_RUNNING=0 ;;
        esac
        return 0
    }
    logger() { :; }
    stop_agh_processes
    eq "$?" "0" "stop_agh return"
    eq "$AGH_RUNNING" "0" "stop_agh terminated process"
    return "$TEST_FAIL"
}

test_nft() {
    TEST_FAIL=0
    local RULES="$TMP/nft.rules"
    : > "$RULES"
    nft() { [ "$1" = "-f" ] && cat > "$RULES"; return 0; }
    uci() { case "$*" in *wan_ifname*) echo "wan0 wan1" ;; *) return 1 ;; esac; }
    logger() { :; }
    set_nft_rules 1953
    eq "$?" "0" "nft install"
    grep -q 'iifname { "wan0", "wan1" } return' "$RULES"
    eq "$?" "0" "nft WAN return"
    grep -q 'redirect to :1953' "$RULES"
    eq "$?" "0" "nft redirect port"
    set_nft_rules ""
    eq "$?" "1" "nft invalid port"
    return "$TEST_FAIL"
}

test_legacy() {
    TEST_FAIL=0
    local LOG="$TMP/iptables.log"
    : > "$LOG"
    iptables() { echo "ipt $*" >> "$LOG"; case "$*" in *" -C "*) return 1 ;; esac; return 0; }
    ip6tables() { echo "ip6 $*" >> "$LOG"; case "$*" in *" -C "*) return 1 ;; esac; return 0; }
    ip() {
        case "$*" in
        *"-4 addr"*) echo "    inet 192.168.1.1/24 brd 192.168.1.255 scope global br-lan" ;;
        *"-6 addr"*) echo "    inet6 240e::1/64 scope global" ;;
        esac
    }
    uci() {
        case "$*" in
        *"firewall.AdGuardHome.type"*) echo script ;;
        *"firewall.AdGuardHome.path"*) echo /usr/share/AdGuardHome/firewall.start ;;
        *"firewall.AdGuardHome.reload"*) echo 1 ;;
        *wan_ifname*) echo wan0 ;;
        *) return 1 ;;
        esac
    }
    logger() { :; }
    set_legacy_rules 1953 1
    eq "$?" "0" "iptables install"
    grep -q -- '--to-ports 1953' "$LOG"
    eq "$?" "0" "iptables redirect port"
    grep -q -- '-i wan0 -p udp --dport 53 -j RETURN' "$LOG"
    eq "$?" "0" "iptables WAN return"
    return "$TEST_FAIL"
}

test_redirect_state() {
    TEST_FAIL=0
    local S="$TMP/redirect"
    mkdir -p "$S"
    printf 'dns:
  port: 1953
' > "$S/config"
    : > "$S/rules"; : > "$S/clear"; : > "$S/forward"; : > "$S/stopforward"

    config_load() { :; }
    config_get() {
        case "$3" in
        configpath) eval "$1=$S/config" ;;
        binpath) eval "$1=/tmp/AdGuardHome" ;;
        redirect) eval "$1=$(cat "$S/redirect")" ;;
        old_redirect) eval "$1=$(cat "$S/old_red")" ;;
        old_port) eval "$1=$(cat "$S/old_port")" ;;
        old_enabled) eval "$1=$(cat "$S/old_en")" ;;
        esac
    }
    config_editor() { if [ "$4" = "1" ]; then cat "$S/agh"; else echo "$2" > "$S/agh"; fi; }
    uci() {
        local a
        for a in "$@"; do
            case "$a" in
            *".port="*) printf '%s
' "$(printf '%s' "$a" | cut -d= -f2)" > "$S/dns" ;;
            *old_redirect=*) printf '%s
' "$(printf '%s' "$a" | cut -d= -f2)" > "$S/old_red" ;;
            *old_port=*) printf '%s
' "$(printf '%s' "$a" | cut -d= -f2)" > "$S/old_port" ;;
            *old_enabled=*) printf '%s
' "$(printf '%s' "$a" | cut -d= -f2)" > "$S/old_en" ;;
            esac
        done
        case "$*" in
        *"get dhcp.@dnsmasq[0].port"*) cat "$S/dns" ;;
        *"delete AdGuardHome.@AdGuardHome[0].old_redirect"*) : > "$S/old_red" ;;
        *"delete AdGuardHome.@AdGuardHome[0].old_port"*) : > "$S/old_port" ;;
        *"delete AdGuardHome.@AdGuardHome[0].old_enabled"*) : > "$S/old_en" ;;
        esac
    }
    set_redirect_rules() { echo "$1 $2" >> "$S/rules"; }
    clear_redirect_rules() { echo "$1 $2" >> "$S/clear"; }
    set_forward_dnsmasq() { echo "$1" >> "$S/forward"; }
    stop_forward_dnsmasq() { echo "$1" >> "$S/stopforward"; }
    logger() { :; }
    flock() { return 0; }

    set_state() {
        echo "$1" > "$S/redirect"
        echo "$2" > "$S/old_red"
        echo "$3" > "$S/old_port"
        echo "$4" > "$S/old_en"
        echo "$5" > "$S/agh"
        echo "$6" > "$S/dns"
        : > "$S/rules"; : > "$S/clear"; : > "$S/forward"; : > "$S/stopforward"
    }

    set_state redirect none 0 0 1953 53
    _do_redirect 1 2>/dev/null
    eq "$(cat "$S/rules")" "1953 1" "redirect rules use 1953"
    eq "$(cat "$S/old_red")" "redirect" "redirect old mode"
    eq "$(cat "$S/old_port")" "1953" "redirect old port"

    set_state exchange redirect 1953 1 53 253
    _do_redirect 1 2>/dev/null
    eq "$(cat "$S/clear")" "1953 1" "leave redirect clears 1953"
    eq "$(cat "$S/rules")" "" "exchange has no rules"
    eq "$(cat "$S/old_red")" "exchange" "exchange old mode"
    eq "$(cat "$S/old_port")" "53" "exchange old port"

    set_state dnsmasq-upstream exchange 53 1 1953 53
    _do_redirect 1 2>/dev/null
    eq "$(cat "$S/forward")" "1953" "upstream points to 1953"
    eq "$(cat "$S/old_red")" "dnsmasq-upstream" "upstream old mode"
    eq "$(cat "$S/old_port")" "1953" "upstream old port"

    set_state dnsmasq-upstream dnsmasq-upstream 1953 1 1953 53
    _do_redirect 0 2>/dev/null
    eq "$(cat "$S/stopforward")" "1953" "disable removes upstream"
    eq "$(cat "$S/old_en")" "0" "disable state"
    return "$TEST_FAIL"
}

test_free_port_force() {
    TEST_FAIL=0
    local KILLED=0
    port_pids() { [ "$1" = "53" ] && echo 4242; }
    pid_name() { echo evil; }
    dns_service_for() { :; }
    init_service_stop() { :; }
    port_free() { [ "$KILLED" = "1" ]; }
    kill() { [ "$1" = "-TERM" ] && KILLED=1; return 0; }
    logger() { :; }
    free_port_force 53 test
    eq "$?" "0" "free_port_force rc"
    eq "$KILLED" "1" "free_port_force TERM"
    return "$TEST_FAIL"
}

test_restore_normal() {
    TEST_FAIL=0
    configpath=/tmp/anything
    config_editor() { echo "yaml:$1:$2"; }
    ensure_dnsmasq_port() { echo "dns:$1"; }
    local out
    out="$(restore_normal_dns)"
    case "$out" in
    *"yaml:dns.port:1953"*"dns:53"*) ;;
    *) TEST_FAIL=1; echo "  FAIL: restore_normal_dns output: $out" ;;
    esac
    return "$TEST_FAIL"
}

test_config_editor_missing() {
    TEST_FAIL=0
    local f="$TMP/adg3.yaml"
    cat > "$f" <<'EOF'
dns:
  bind_hosts:
  - 0.0.0.0
EOF
    config_editor "dns.port" "1953" "$f"
    eq "$?" "2" "missing key returns 2"
    eq "$(config_editor "dns.port" "" "$f" 1)" "" "missing key read empty"
    grep -q '^  port:' "$f"
    eq "$?" "1" "missing key not appended"
    return "$TEST_FAIL"
}

test_lease_sync() {
    TEST_FAIL=0
    local BIN="$TMP/leasebin"
    local SCRIPT="$ROOT/root/usr/share/AdGuardHome/agh_leases.sh"
    local LEASES="$TMP/dhcp.leases"
    mkdir -p "$BIN"
    cat > "$BIN/jq" <<'EOF'
#!/bin/sh
case "$*" in
*"-e"*) exit 0 ;;
esac
cat "$ADG_TEST_TSV"
EOF
    cat > "$BIN/date" <<'EOF'
#!/bin/sh
echo 2000000
EOF
    chmod +x "$BIN/jq" "$BIN/date"
    printf '2026-11-26T13:38:33.613Z\tAA:BB:CC:DD:EE:01\t192.168.1.10\tphone\n2026-11-26T13:38:33Z\tAA:BB:CC:DD:EE:02\t192.168.1.11\t\n' > "$TMP/leases.tsv"
    : > "$TMP/leases.json"

    export PATH="$BIN:$PATH"
    export ADG_MODE=exchange
    export ADG_DHCP_ENABLED=1
    export ADG_CONFIGPATH="$TMP/agh.yaml"
    export ADG_WORKDIR="$TMP/work"
    export ADG_LEASES_JSON="$TMP/leases.json"
    export ADG_DHCP_LEASES="$LEASES"
    export ADG_NOW=1000000
    export ADG_TEST_TSV="$TMP/leases.tsv"

    sh "$SCRIPT" once
    eq "$?" "0" "lease sync rc"
    grep -q '^2000000 AA:BB:CC:DD:EE:01 192.168.1.10 phone \*$' "$LEASES"
    eq "$?" "0" "lease sync first lease"
    grep -q '^2000000 AA:BB:CC:DD:EE:02 192.168.1.11 \* \*$' "$LEASES"
    eq "$?" "0" "lease sync empty hostname"

    echo KEEP > "$LEASES"
    export ADG_DHCP_ENABLED=0
    sh "$SCRIPT" once
    eq "$(cat "$LEASES")" "KEEP" "disabled AGH DHCP does not wipe leases"

    echo KEEP > "$LEASES"
    export ADG_DHCP_ENABLED=1
    export ADG_MODE=redirect
    sh "$SCRIPT" once
    eq "$(cat "$LEASES")" "KEEP" "non-exchange mode does not sync leases"
    return "$TEST_FAIL"
}

test_start_lease_sync() {
    TEST_FAIL=0
    local BIN="$TMP/leasebin"
    local SCRIPT="$ROOT/root/usr/share/AdGuardHome/agh_leases.sh"
    export PATH="$BIN:$PATH"
    export ADG_LEASE_SCRIPT="$SCRIPT"
    procd_open_instance() { echo OPEN; }
    procd_set_param() { echo "PARAM $*"; }
    procd_close_instance() { echo CLOSE; }
    local out
    out="$(start_lease_sync)"
    case "$out" in
    *OPEN*"watch"*CLOSE*) ;;
    *) TEST_FAIL=1; echo "  FAIL: start_lease_sync output: $out" ;;
    esac
    return "$TEST_FAIL"
}

test_lease_jq_filter() {
    TEST_FAIL=0
    command -v jq >/dev/null 2>&1 || return 0
    local BIN="$TMP/leasejq"
    local SCRIPT="$ROOT/root/usr/share/AdGuardHome/agh_leases.sh"
    local LEASES="$TMP/dhcp-jq.leases"
    mkdir -p "$BIN"
    cat > "$BIN/date" <<'EOF'
#!/bin/sh
echo 2000000
EOF
    chmod +x "$BIN/date"
    cat > "$TMP/leases-jq.json" <<'EOF'
{"leases":[{"expires":"2026-11-26T13:38:33.613Z","mac":"AA:BB:CC:DD:EE:01","ip":"192.168.1.10","hostname":"phone"},{"expires":"2026-11-26T13:38:33Z","mac":"AA:BB:CC:DD:EE:02","ip":"192.168.1.11","hostname":""}]}
EOF
    PATH="$BIN:$PATH" ADG_MODE=exchange ADG_DHCP_ENABLED=1 ADG_CONFIGPATH="$TMP/agh.yaml" ADG_WORKDIR="$TMP/work" ADG_LEASES_JSON="$TMP/leases-jq.json" ADG_DHCP_LEASES="$LEASES" ADG_NOW=1000000 sh "$SCRIPT" once
    eq "$?" "0" "real jq filter rc"
    grep -q '^2000000 AA:BB:CC:DD:EE:01 192.168.1.10 phone \*$' "$LEASES"
    eq "$?" "0" "real jq first lease"
    grep -q '^2000000 AA:BB:CC:DD:EE:02 192.168.1.11 \* \*$' "$LEASES"
    eq "$?" "0" "real jq empty hostname"
    return "$TEST_FAIL"
}

test_defaults() {
    TEST_FAIL=0
    grep -q '^  port: 1953$' "$ROOT/root/etc/AdGuardHome.yaml"
    eq "$?" "0" "main config port 1953"
    grep -q '^  port: 1953$' "$ROOT/root/usr/share/AdGuardHome/AdGuardHome_template.yaml"
    eq "$?" "0" "template config port 1953"
    grep -q '^PKG_RELEASE:=18$' "$ROOT/Makefile"
    eq "$?" "0" "package release 18"
    return "$TEST_FAIL"
}

test_syntax() {
    TEST_FAIL=0
    sh -n "$INIT"
    eq "$?" "0" "init script syntax"
    sh -n "$ROOT/root/usr/share/AdGuardHome/update_core.sh"
    eq "$?" "0" "update_core syntax"
    return "$TEST_FAIL"
}

run_test test_port_inodes "port inode parsing and free check"
run_test test_port_pids_fallback "PID lookup fallback"
run_test test_port_pids_netstat "PID lookup via netstat"
run_test test_config_editor "section-aware YAML editor"
run_test test_config_editor_indented "indented users YAML layout"
run_test test_prepare "fixed port preparation"
run_test test_ensure_dnsmasq "dnsmasq port migration"
run_test test_reload_order "reload stops before start"
run_test test_stop_agh "old AGH process termination"
run_test test_nft "nftables rules"
run_test test_legacy "iptables rules"
run_test test_redirect_state "redirect state machine"
run_test test_free_port_force "force port release"
run_test test_restore_normal "normal port restore"
run_test test_config_editor_missing "missing YAML key"
run_test test_lease_sync "AGH DHCP lease sync"
run_test test_start_lease_sync "lease sync procd instance"
run_test test_lease_jq_filter "lease sync with real jq"
run_test test_defaults "fixed default ports"
run_test test_syntax "script syntax"

echo
echo "tests: $COUNT, passed: $PASS, failed: $FAIL"
[ "$FAIL" = "0" ]
