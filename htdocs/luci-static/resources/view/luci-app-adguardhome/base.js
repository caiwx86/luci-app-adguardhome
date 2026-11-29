'use strict';
'require view';
'require form';
'require uci';
'require fs';
'require ui';
'require view.luci-app-adguardhome.common as common';

var REDIRECTS = [
	{ value: 'redirect', title: _('53 端口劫持'), badge: _('推荐'),
	  desc: _('把发往路由器的 53 端口 DNS 请求重定向到 AdGuard Home，客户端继续使用路由器地址即可；AdGuardHome=1953，dnsmasq=53，自动适配 fw4 nftables 与 fw3 iptables。') },
	{ value: 'dnsmasq-upstream', title: _('作为 dnsmasq 上游'),
	  desc: _('由 dnsmasq 把 DNS 查询转发给 AdGuard Home，保留 DHCP 与本地域名解析；dnsmasq=53，AdGuardHome=1953，不劫持 53 端口。') },
	{ value: 'exchange', title: _('替代 dnsmasq'),
	  desc: _('AdGuard Home 直接监听 53 端口，dnsmasq 自动改到 253；可能与依赖 53 端口的插件冲突。') },
	{ value: 'none', title: _('不接管 DNS'),
	  desc: _('只运行 AdGuard Home，不修改路由器 DNS；AdGuardHome=1953，dnsmasq=53，适合仅使用 Web 面板或手动配置上游。') }
];

function pill(text, status) {
	return E('span', { 'class': 'adg-redir-pill ' + (status || '') }, text);
}

function enhanceRedirect(root, data) {
	var select = root.querySelector('select[id="cbid.AdGuardHome.AdGuardHome.redirect"]') ||
	             root.querySelector('select[id$=".redirect"]');
	if (!select)
		return;

	select.style.display = 'none';
	var field = select.parentNode;
	var current = select.value || 'none';
	var list = E('div', { 'class': 'adg-redir-list' });

	REDIRECTS.forEach(function(item) {
		var label = E('label', { 'class': 'adg-redir-option' + (current === item.value ? ' is-active' : '') }, [
			E('input', { 'type': 'radio', 'name': 'adg-redirect-choice', 'value': item.value, 'checked': current === item.value ? 'checked' : null }),
			E('span', { 'class': 'adg-redir-text' }, [
				E('span', { 'class': 'adg-redir-title' }, [
					item.title,
					item.badge ? E('span', { 'class': 'adg-redir-badge' }, item.badge) : ''
				]),
				E('span', { 'class': 'adg-redir-desc' }, item.desc)
			])
		]);
		label.querySelector('input').addEventListener('change', function() {
			list.querySelectorAll('.adg-redir-option').forEach(function(n) { n.classList.remove('is-active'); });
			label.classList.add('is-active');
			select.value = item.value;
			select.dispatchEvent(new Event('change', { bubbles: true }));
		});
		list.appendChild(label);
	});

	var meta = E('div', { 'class': 'adg-redir-meta' }, [
		pill(_('服务：') + (data.running ? _('运行中') : _('未运行')), data.running ? 'is-ok' : 'is-bad'),
		pill(_('后端：') + data.backend, data.backend === 'unknown' ? 'is-warn' : 'is-ok'),
		pill(_('DNS 端口：') + data.port),
		current !== 'none' ? pill(_('接管：') + (data.applied ? _('已生效') : _('未生效')), data.applied ? 'is-ok' : 'is-warn') : '',
		E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply' }, _('检测并修复'))
	]);

	meta.querySelector('button').addEventListener('click', function(ev) {
		ev.preventDefault();
		var btn = ev.currentTarget;
		btn.disabled = true;
		common.notify(_('正在检测并修复…'));
		common.runInit('repair').then(function(r) {
			common.notify(r.code === 0 ? _('修复完成，页面即将刷新') : _('修复失败，请查看系统日志'), r.code === 0 ? 'info' : 'error');
			window.setTimeout(function() { location.reload(); }, 2200);
		});
	});

	field.appendChild(meta);
	field.appendChild(list);
}

function inlineBasicFields(root) {
	var port = root.querySelector('.cbi-value[data-field="cbid.AdGuardHome.AdGuardHome.httpport"]');
	var channel = root.querySelector('.cbi-value[data-field="cbid.AdGuardHome.AdGuardHome.release_channel"]');
	var update = null;
	var values = root.querySelectorAll('.cbi-value');
	for (var i = 0; i < values.length; i++) {
		var title = values[i].querySelector('.cbi-value-title');
		if (title && title.textContent.trim() === _('更新')) {
			update = values[i];
			break;
		}
	}
	if (!port || !channel || !update || !port.parentNode)
		return;

	var row = E('div', { 'class': 'adg-basic-inline' });
	var wrap = E('div', { 'class': 'cbi-value adg-basic-inline-wrap' }, [
		E('div', { 'class': 'cbi-value-title' }),
		E('div', { 'class': 'cbi-value-field' }, [ row ])
	]);
	port.parentNode.insertBefore(wrap, port);
	row.appendChild(port);
	row.appendChild(update);
	row.appendChild(channel);
}

function collapseSection(root, title) {
	var sections = root.querySelectorAll('.cbi-section');
	for (var i = 0; i < sections.length; i++) {
		var section = sections[i];
		var heading = section.querySelector('.cbi-section-title') || section.querySelector('h3');
		if (!heading || heading.textContent.trim() !== title)
			continue;

		var body = E('div', { 'class': 'adg-collapse-body' });
		while (section.lastElementChild && section.lastElementChild !== heading)
			body.insertBefore(section.lastElementChild, body.firstChild);
		section.appendChild(body);
		section.classList.add('adg-collapsible', 'is-collapsed');
		heading.setAttribute('role', 'button');
		heading.setAttribute('tabindex', '0');
		heading.setAttribute('aria-expanded', 'false');

		function toggle() {
			var collapsed = section.classList.toggle('is-collapsed');
			heading.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
		}
		heading.addEventListener('click', toggle);
		heading.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter' || ev.key === ' ') {
				ev.preventDefault();
				toggle();
			}
		});
		return;
	}
}

function collapseSettings(root) {
	collapseSection(root, _('路径与日志'));
	collapseSection(root, _('高级设置'));
}

return view.extend({
	load: function() {
		return uci.load('AdGuardHome').then(function() {
			return uci.load('network');
		}).then(function() {
			var configpath = uci.get('AdGuardHome', 'AdGuardHome', 'configpath') || '/etc/AdGuardHome.yaml';
			return Promise.all([
				common.serviceStatus(),
				common.firewallBackend(),
				common.readDnsPort(configpath),
				common.readRedirectState(),
				fs.read('/proc/meminfo').catch(function() { return ''; })
			]).then(function(r) {
				var total = 0;
				var m = (r[4] || '').match(/MemTotal:\s+(\d+)/);
				if (m) total = Math.floor(parseInt(m[1], 10) / 1024 / 2);
				return {
					running: r[0],
					backend: r[1],
					port: r[2],
					applied: !!(r[3] && r[3].applied),
					memSuggest: total || 128,
					wanDev: common.wanDevice(),
					configpath: configpath
				};
			});
		});
	},

	render: function(data) {
		common.addStyles();
		var m = new form.Map('AdGuardHome', _('AdGuard Home'),
			_('Free and open source, powerful network-wide ads & trackers blocking DNS server.'));

		var s = m.section(form.NamedSection, 'AdGuardHome', 'AdGuardHome', _('基本设置'));

		var enabled = s.option(form.Flag, 'enabled', _('启用'));
		enabled.default = '0';
		enabled.rmempty = false;

		var httpport = s.option(form.Value, 'httpport', _('网页管理端口'));
		httpport.default = '3000';
		httpport.placeholder = '3000';
		httpport.datatype = 'port';
		httpport.rmempty = false;

		var update = s.option(form.Button, '_update_core', _('更新'));
		update.inputtitle = _('更新核心版本');
		update.onclick = function() {
			common.notify(_('正在启动核心更新…'));
			return common.run('/usr/share/AdGuardHome/update_core.sh', []).then(function(r) {
				common.notify(r.code === 0 ? _('核心更新已启动') : _('核心更新失败，请查看系统日志'), r.code === 0 ? 'info' : 'error');
				return false;
			});
		};

		var channel = s.option(form.ListValue, 'release_channel', _('更新通道'),
			_('正式版稳定；预发布版抢先体验 AdGuard 团队 beta 构建。'));
		channel.value('stable', _('正式版 (stable)'));
		channel.value('beta', _('预发布版 (beta)'));
		channel.default = 'stable';
		channel.rmempty = false;

		var redirect = s.option(form.ListValue, 'redirect', _('重定向模式'));
		REDIRECTS.forEach(function(item) { redirect.value(item.value, item.title); });
		redirect.default = 'none';
		redirect.rmempty = true;
		var wan = s.option(form.Flag, 'wan_exclude',
			_('排除 WAN 接口') + ' (' + data.wanDev + ')',
			_('勾选后，从 WAN 接口进入的 53 端口 DNS 请求不会重定向到 AdGuard Home，避免在 WAN 侧形成开放解析器。'));
		wan.default = '0';
		wan.rmempty = true;

		var paths = m.section(form.NamedSection, 'AdGuardHome', 'AdGuardHome', _('路径与日志'));

		var binpath = paths.option(form.Value, 'binpath', _('Bin Path'),
			_('AdGuardHome Bin path if no bin will auto download'));
		binpath.default = '/usr/bin/AdGuardHome';
		binpath.rmempty = false;

		var configpath = paths.option(form.Value, 'configpath', _('Config Path'),
			_('AdGuardHome config path'));
		configpath.default = '/etc/AdGuardHome.yaml';
		configpath.rmempty = false;

		var workdir = paths.option(form.Value, 'workdir', _('Work dir'),
			_('AdGuardHome work dir include rules,audit log and database'));
		workdir.default = '/etc/AdGuardHome';
		workdir.rmempty = false;

		var logfile = paths.option(form.Value, 'logfile', _('Runtime log file'),
			_("AdGuardHome runtime Log file if 'syslog': write to system log;if empty no log"));
		logfile.rmempty = true;

		var verbose = paths.option(form.Flag, 'verbose', _('Verbose log'));
		verbose.default = '0';
		verbose.rmempty = true;

		var advanced = m.section(form.NamedSection, 'AdGuardHome', 'AdGuardHome', _('高级设置'));

		var upx = advanced.option(form.ListValue, 'upxflag', _('use upx to compress bin after download'));
		upx.value('', _('none'));
		upx.value('-1', _('compress faster'));
		upx.value('-9', _('compress better'));
		upx.value('--best', _('compress best(can be slow for big files)'));
		upx.value('--brute', _('try all available compression methods & filters [slow]'));
		upx.value('--ultra-brute', _('try even more compression variants [very slow]'));
		upx.default = '';
		upx.description = _('bin use less space,but may have compatibility issues');
		upx.rmempty = true;

		var user = advanced.option(form.Value, 'user', _('Service user'),
			_("User the service runs under. If empty, defaults to 'adguardhome'."));
		user.placeholder = 'adguardhome';
		user.rmempty = true;

		var group = advanced.option(form.Value, 'group', _('Service group'),
			_("Group the service runs under. If empty, defaults to 'adguardhome'."));
		group.placeholder = 'adguardhome';
		group.rmempty = true;

		var jailro = advanced.option(form.DynamicList, 'jail_mount', _('只读文件访问'),
			_('AdGuardHome 可以读取的目录或文件路径，每行一项。'));
		jailro.placeholder = '/etc/hosts';
		jailro.rmempty = true;

		var jailrw = advanced.option(form.DynamicList, 'jail_mount_rw', _('读写文件访问'),
			_('AdGuardHome 可以读写的目录或文件路径，每行一项。'));
		jailrw.placeholder = '/var/log/AdGuardHome';
		jailrw.rmempty = true;

		var mem = advanced.option(form.Value, 'memlimit', _('内存上限 (MiB)'),
			_('达到阈值时主动触发 GC，避免被系统 OOM 杀进程。留空 = 不限制。建议设为系统内存的 50%。'));
		mem.datatype = 'uinteger';
		mem.placeholder = _('推荐 ') + data.memSuggest;
		mem.rmempty = true;

		var jail = advanced.option(form.Flag, 'jail', _('启用 procd 文件隔离（实验性）'));
		jail.default = '0';
		jail.rmempty = true;
		jail.description = _('开启后，上面的“只读/读写文件访问”列表才会生效。需要内核支持 namespaces，可能影响证书或数据目录读取，默认关闭。');

		var wait = advanced.option(form.Flag, 'waitonboot', _('On boot when network ok restart'));
		wait.default = '1';
		wait.rmempty = true;

		var node = m.render();
		if (node && typeof node.then === 'function') {
			return node.then(function(n) {
				enhanceRedirect(n, data);
				inlineBasicFields(n);
				collapseSettings(n);
				return E('div', { 'class': 'adg-wrap' }, [ n ]);
			});
		}
		enhanceRedirect(node, data);
		inlineBasicFields(node);
		collapseSettings(node);
		return E('div', { 'class': 'adg-wrap' }, [ node ]);
	}
});
