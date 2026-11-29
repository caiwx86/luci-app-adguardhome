require("luci.sys")
require("luci.util")
require("io")

local m, s, o, o1
local fs = require "nixio.fs"
local uci = require "luci.model.uci".cursor()

local configpath = uci:get("AdGuardHome", "AdGuardHome", "configpath") or "/etc/AdGuardHome.yaml"
local binpath = uci:get("AdGuardHome", "AdGuardHome", "binpath") or "/usr/bin/AdGuardHome"
local httpport = uci:get("AdGuardHome", "AdGuardHome", "httpport") or "3000"

local function read_dns_port(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local in_dns = false
	-- AdGuard Home uses DNS port 53 when the YAML value is empty or omitted.
	local port = "53"
	for line in f:lines() do
		if line:match("^dns:%s*$") or line:match("^dns:%s*#") then
			in_dns = true
		elseif line:match("^%S") then
			in_dns = false
		elseif in_dns then
			local p = line:match("^%s+port:%s*(%d+)")
			if p then
				port = p == "0" and "53" or p
				break
			end
		end
	end
	f:close()
	return port
end

local firewall_backend = "unknown"
if fs.access("/sbin/fw4") or fs.access("/usr/sbin/fw4") then
	firewall_backend = "nftables (fw4)"
elseif fs.access("/sbin/iptables") or fs.access("/usr/sbin/iptables") then
	firewall_backend = "iptables (fw3)"
elseif fs.access("/sbin/nft") or fs.access("/usr/sbin/nft") then
	firewall_backend = "nftables"
end

local function service_running()
	if not fs.access(binpath) then
		return false
	end
	return luci.sys.call("/etc/init.d/AdGuardHome status >/dev/null 2>&1") == 0
end

m = Map("AdGuardHome", "AdGuard Home")
m.description = translate("Free and open source, powerful network-wide ads & trackers blocking DNS server.")

-- Inject card-style CSS for AGH pages


-- ============================================================
-- Section 1: Basic Settings
-- ============================================================
s = m:section(NamedSection, "AdGuardHome", "AdGuardHome", translate("基本设置"))

o = s:option(Flag, "enabled", translate("Enable"))
o.default = "0"
o.optional = false
o.template = "AdGuardHome/enable_switch"
o.cfgvalue = function()
	return service_running() and "1" or "0"
end

o = s:option(Value, "httpport", translate("Browser management port"))
o.placeholder = "3000"
o.default = "3000"
o.datatype = "port"
o.optional = false

o = s:option(Button, "restart", translate("Update"))
o.inputtitle = translate("Update core version")
o.template = "AdGuardHome/AdGuardHome_check"
o.showfastconfig = not fs.access(configpath)

o = s:option(ListValue, "release_channel", translate("更新通道"),
	translate("正式版稳定；预发布版抢先体验 AdGuard 团队 beta 构建。"))
o:value("stable", translate("正式版 (stable)"))
o:value("beta", translate("预发布版 (beta)"))
o.default = "stable"
o.rmempty = false

local port = read_dns_port(configpath) or "?"

o = s:option(ListValue, "redirect", translate("重定向模式"))
o.template = "AdGuardHome/redirect_mode"
o.backend = firewall_backend
o.agh_port = port
o:value("none", translate("不启用"))
o:value("dnsmasq-upstream", translate("作为 dnsmasq 上游服务器"))
o:value("redirect", translate("将 53 端口劫持到 AdGuardHome"))
o:value("exchange", translate("使用 53 端口替代 dnsmasq"))
o.default = "none"
o.optional = true

o = s:option(MultiValue, "wan_ifname", translate("WAN 侧排除接口"),
	translate("从这些接口进入的 53 端口 DNS 请求不会重定向到 AdGuard Home，避免在 WAN 侧形成开放解析器。"))
o.rmempty = true
o.cast = "string"
o.delimiter = " "
o.widget = "checkbox"

-- Enumerate configured OpenWrt network interfaces (logical WAN/WWAN/etc.),
-- rather than asking users to type kernel device names. Also add the actual
-- L3 devices currently attached to WAN interfaces when the runtime API is
-- available. Preserve any previously saved values so they remain editable
-- after a device is renamed or temporarily disconnected.
local wan_candidates, wan_seen = {}, {}
local function add_wan_candidate(name, label)
	if name and name ~= "" and not wan_seen[name] then
		wan_seen[name] = true
		wan_candidates[#wan_candidates + 1] = { name = name, label = label or name }
	end
end

local network_ok, network = pcall(require, "luci.model.network")
if network_ok and network then
	local net_ok, net = pcall(network.init)
	if net_ok and net then
		local ifaces_ok, ifaces = pcall(net.get_interfaces, net)
		if not ifaces_ok then ifaces = {} end
		for _, iface in ipairs(ifaces) do
			local name_ok, name = pcall(iface.name, iface)
			local proto_ok, proto = pcall(iface.proto, iface)
			if not name_ok then name = nil end
			if not proto_ok then proto = nil end
			if name and (name == "wan" or name:match("^wan[0-9_%-]*$") or name:match("^wwan[0-9_%-]*$")) then
				local label = name .. (proto and proto ~= "" and (" · " .. proto) or "")
				add_wan_candidate(name, label)
				local dev_ok, device = pcall(iface.get_device, iface)
				if dev_ok and device then
					local device_ok, device_name = pcall(device.name, device)
					if device_ok and device_name then
						add_wan_candidate(device_name, device_name .. " · " .. label)
					end
				end
				local l3_ok, l3_device = pcall(iface.get_l3_device, iface)
				local l3_name
				if l3_ok and type(l3_device) == "string" then
					l3_name = l3_device
				elseif l3_ok and l3_device then
					local name_ok, name = pcall(l3_device.name, l3_device)
					if name_ok then l3_name = name end
				end
				if l3_name and l3_name ~= "" then
					add_wan_candidate(l3_name, l3_name .. " · " .. label)
				end
			end
		end
	end
end

-- Fallback for older LuCI / ubus APIs: read configured logical networks.
if #wan_candidates == 0 then
	local uci_net = require("luci.model.uci").cursor()
	uci_net:foreach("network", "interface", function(section)
		local name = section[".name"]
		if name and (name == "wan" or name:match("^wan[0-9_%-]*$") or name:match("^wwan[0-9_%-]*$")) then
			add_wan_candidate(name, name .. (section.proto and (" · " .. section.proto) or ""))
		end
	end)
end

local saved_wan = uci:get_list("AdGuardHome", "AdGuardHome", "wan_ifname") or {}
for _, name in ipairs(saved_wan) do add_wan_candidate(name, name .. " · " .. translate("当前配置")) end
table.sort(wan_candidates, function(a, b) return a.name < b.name end)
for _, item in ipairs(wan_candidates) do o:value(item.name, item.label) end

-- ============================================================
-- Section 2: Paths & Logs
-- ============================================================
s = m:section(NamedSection, "AdGuardHome", "AdGuardHome", translate("路径与日志"))

o = s:option(Value, "binpath", translate("Bin Path"), translate("AdGuardHome Bin path if no bin will auto download"))
o.default = "/usr/bin/AdGuardHome"
o.datatype = "string"
o.optional = false
o.rmempty = false
o.validate = function(self, value)
	if value == "" then return nil end
	if fs.stat(value, "type") == "dir" then
		fs.rmdir(value)
	end
	if fs.stat(value, "type") == "dir" then
		m.message = (m.message or "") .. "\n" .. translate("Error: bin path is a directory")
		return nil
	end
	return value
end

o = s:option(Value, "configpath", translate("Config Path"), translate("AdGuardHome config path"))
o.default = "/etc/AdGuardHome.yaml"
o.datatype = "string"
o.optional = false
o.rmempty = false
o.validate = function(self, value)
	if not value then return nil end
	if fs.stat(value, "type") == "dir" then
		fs.rmdir(value)
	end
	if fs.stat(value, "type") == "dir" then
		m.message = (m.message or "") .. "\n" .. translate("Error: config path is a directory")
		return nil
	end
	return value
end

o = s:option(Value, "workdir", translate("Work dir"), translate("AdGuardHome work dir include rules,audit log and database"))
o.default = "/etc/AdGuardHome"
o.datatype = "string"
o.optional = false
o.rmempty = false
o.validate = function(self, value)
	if value == "" then return nil end
	if fs.stat(value, "type") == "reg" then
		m.message = (m.message or "") .. "\n" .. translate("Error: work dir is a file")
		return nil
	end
	if value:sub(-1) == "/" then
		return value:sub(1, -2)
	end
	return value
end

o = s:option(Value, "logfile", translate("Runtime log file"), translate("AdGuardHome runtime Log file if 'syslog': write to system log;if empty no log"))
o.datatype = "string"
o.rmempty = true
o.validate = function(self, value)
	if value and value ~= "" and fs.stat(value, "type") == "dir" then
		fs.rmdir(value)
	end
	if value and value ~= "" and fs.stat(value, "type") == "dir" then
		m.message = (m.message or "") .. "\n" .. translate("Error: log file is a directory")
		return nil
	end
	return value
end

o = s:option(Flag, "verbose", translate("Verbose log"))
o.default = "0"
o.optional = true

-- ============================================================
-- Section 3: Advanced Settings
-- ============================================================
s = m:section(NamedSection, "AdGuardHome", "AdGuardHome", translate("高级设置"))

o = s:option(ListValue, "upxflag", translate("use upx to compress bin after download"))
o:value("", translate("none"))
o:value("-1", translate("compress faster"))
o:value("-9", translate("compress better"))
o:value("--best", translate("compress best(can be slow for big files)"))
o:value("--brute", translate("try all available compression methods & filters [slow]"))
o:value("--ultra-brute", translate("try even more compression variants [very slow]"))
o.default = ""
o.description = translate("bin use less space,but may have compatibility issues")
o.rmempty = true

o = s:option(Value, "user", translate("Service user"), translate("User the service runs under. If empty, defaults to 'adguardhome'."))
o.placeholder = "adguardhome"
o.datatype = "string"
o.rmempty = true

o = s:option(Value, "group", translate("Service group"), translate("Group the service runs under. If empty, defaults to 'adguardhome'."))
o.placeholder = "adguardhome"
o.datatype = "string"
o.rmempty = true

-- Helper：兼容把旧的 newline-separated 字符串读成 table（仅一次性迁移期需要）
local function split_legacy_list(value)
	if type(value) ~= "string" or value == "" then return value end
	if not value:find("[\r\n]") then return value end
	local t = {}
	for rawline in value:gmatch("[^\r\n]+") do
		local line = rawline:match("^%s*(.-)%s*$")
		if line ~= "" then t[#t+1] = line end
	end
	return t
end

o = s:option(DynamicList, "jail_mount", translate("只读文件访问"),
	translate("AdGuardHome 可以读取的目录或文件路径，每行一项。"))
o.placeholder = "/etc/hosts"
o.rmempty = true
o.cfgvalue = function(self, section)
	return split_legacy_list(uci:get("AdGuardHome", section, "jail_mount"))
end

o = s:option(DynamicList, "jail_mount_rw", translate("读写文件访问"),
	translate("AdGuardHome 可以读写的目录或文件路径，每行一项。"))
o.placeholder = "/var/log/AdGuardHome"
o.rmempty = true
o.cfgvalue = function(self, section)
	return split_legacy_list(uci:get("AdGuardHome", section, "jail_mount_rw"))
end

-- Probe system memory to suggest a sane MiB cap (≈50% of total RAM)
local total_mem_kb = tonumber(luci.sys.exec("awk '/MemTotal/{print $2}' /proc/meminfo 2>/dev/null")) or 0
local mem_suggest_mib = (total_mem_kb > 0) and math.floor(total_mem_kb / 1024 / 2) or 128

o = s:option(Value, "memlimit", translate("内存上限 (MiB)"),
	translate("达到阈值时主动触发 GC，避免被系统 OOM 杀进程。留空 = 不限制。建议设为系统内存的 50%。"))
o.datatype = "uinteger"
o.placeholder = translate("推荐 ") .. tostring(mem_suggest_mib)
o.rmempty = true

o = s:option(Flag, "jail", translate("启用 procd 文件隔离（实验性）"))
o.default = "0"
o.rmempty = true
o.description = translate("开启后，上面的“只读/读写文件访问”列表才会生效。需要内核支持 namespaces，可能影响证书或数据目录读取，默认关闭。")

o = s:option(Flag, "waitonboot", translate("On boot when network ok restart"))
o.default = "1"
o.rmempty = true

-- ============================================================
-- Commit handler
-- ============================================================
fs.writefile("/var/run/lucilogpos", "0")

-- Reloads are handled by procd (ucitrack + service_triggers); the old
-- ucitracktest state machine skipped the first save and is gone.

return m
