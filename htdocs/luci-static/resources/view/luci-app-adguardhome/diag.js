'use strict';
'require view';
'require uci';
'require fs';
'require ui';
'require view.luci-app-adguardhome.common as common';

function shq(v) {
	return "'" + String(v == null ? '' : v).replace(/'/g, "'\\''") + "'";
}

function section(text, name) {
	var marker = '===' + name + '===';
	var start = text.indexOf(marker);
	if (start < 0) return '';
	start += marker.length;
	var rest = text.slice(start);
	var next = rest.indexOf('===');
	return (next >= 0 ? rest.slice(0, next) : rest).replace(/^\s+|\s+$/g, '');
}

function firstline(text) {
	return (text || '').split('\n')[0] || '';
}

function badge(state) {
	return state === 'ok' ? _('正常') : state === 'warn' ? _('注意') : _('异常');
}

function check(name, state, detail) {
	return E('div', { 'class': 'adg-check' }, [
		E('span', { 'class': 'adg-badge ' + state }, badge(state)),
		E('span', { 'class': 'adg-check-body' }, [
			E('span', { 'class': 'adg-check-name' }, name),
			E('br'),
			E('span', { 'class': 'adg-check-detail' }, detail || '')
		])
	]);
}

return view.extend({
	load: function() {
		return uci.load('AdGuardHome').then(function() {
			var configpath = uci.get('AdGuardHome', 'AdGuardHome', 'configpath') || '/etc/AdGuardHome.yaml';
			var binpath = uci.get('AdGuardHome', 'AdGuardHome', 'binpath') || '/usr/bin/AdGuardHome';
			var workdir = uci.get('AdGuardHome', 'AdGuardHome', 'workdir') || '/etc/AdGuardHome';
			var logfile = uci.get('AdGuardHome', 'AdGuardHome', 'logfile') || '';
			var mode = uci.get('AdGuardHome', 'AdGuardHome', 'redirect') || 'none';
			var enabled = uci.get('AdGuardHome', 'AdGuardHome', 'enabled') === '1';
			var httpPort = uci.get('AdGuardHome', 'AdGuardHome', 'httpport') || '3000';
			var script = [
				'echo "===VERSION==="; ' + shq(binpath) + ' --version 2>&1 | head -n 1',
				'echo "===CHECK==="; ' + shq(binpath) + ' -c ' + shq(configpath) + ' --check-config >/tmp/adg_diag_check.log 2>&1; echo "RC:$?"; head -n 8 /tmp/adg_diag_check.log',
				'echo "===PORTS==="; (netstat -lnp 2>/dev/null || netstat -ln 2>/dev/null || ss -lnp 2>/dev/null) | grep -E ":(53|1953|' + httpPort + ') " | head -n 20',
				'echo "===RULES==="; nft list table inet adguardhome 2>/dev/null || iptables -t nat -S PREROUTING 2>/dev/null | grep -F -- "--dport 53"',
				'echo "===DISK==="; df -k ' + shq(workdir) + ' 2>/dev/null | tail -n 1',
				'echo "===MEM==="; free -m 2>/dev/null | head -n 2 || (grep MemTotal /proc/meminfo; grep MemAvailable /proc/meminfo)',
				'echo "===LOGS==="; logread -e AdGuardHome 2>/dev/null | tail -n 40',
				'echo "===FILELOG==="; tail -n 40 ' + shq(logfile || '/dev/null') + ' 2>/dev/null',
				'echo "===BACKUPS==="; ls -1t ' + shq(configpath) + '.bak* 2>/dev/null | head -n 20',
				'echo "===OLD==="; test -e ' + shq(binpath + '.old') + ' && echo yes || echo no',
				'echo "===LOCK==="; test -e /var/run/update_core && echo yes || echo no'
			].join('; ');
			return Promise.all([
				common.serviceStatus(),
				common.firewallBackend(),
				common.readDnsPort(configpath),
				fs.read('/var/run/AdGredir').catch(function() { return ''; }),
				fs.stat(configpath).then(function() { return true; }).catch(function() { return false; }),
				fs.stat(binpath).then(function() { return true; }).catch(function() { return false; }),
				common.run('/bin/sh', [ '-c', script ])
			]).then(function(r) {
				var out = r[6].stdout || '';
				return {
					running: r[0], backend: r[1], dnsPort: r[2], applied: (r[3] || '').trim() === '1',
					hasConfig: r[4], hasBin: r[5], out: out,
					configpath: configpath, binpath: binpath, workdir: workdir, logfile: logfile,
					mode: mode, enabled: enabled, httpPort: httpPort,
					version: firstline(section(out, 'VERSION')) || '-',
					check: section(out, 'CHECK'),
					ports: section(out, 'PORTS').trim(),
					rules: section(out, 'RULES').trim(),
					disk: section(out, 'DISK').trim(),
					mem: section(out, 'MEM').trim(),
					logs: section(out, 'LOGS').trim(),
					filelog: section(out, 'FILELOG').trim(),
					backups: section(out, 'BACKUPS').trim(),
					old: section(out, 'OLD').trim() === 'yes',
					lock: section(out, 'LOCK').trim() === 'yes'
				};
			});
		});
	},

	render: function(data) {
		common.addStyles();
		var root = E('div', { 'class': 'adg-wrap adg-diag' });
		var checkText = data.check;
		var rc = (checkText.match(/RC:(\d+)/) || [])[1];
		var configOk = rc === '0' ? true : (rc ? false : null);
		var configDetail = firstline(checkText.replace(/RC:\d+/, '').trim()) || (configOk ? _('通过') : _('跳过或失败'));
		var portLines = data.ports ? data.ports.split('\n') : [];
		var dnsSeen = portLines.some(function(l) { return l.indexOf(':' + data.dnsPort) >= 0; });
		var webSeen = portLines.some(function(l) { return l.indexOf(':' + data.httpPort) >= 0; });
		var diskPct = (data.disk.match(/(\d+)%/) || [])[1];
		var checks = [
			check(_('服务进程'), data.running ? 'ok' : (data.enabled ? 'bad' : 'warn'), data.running ? _('运行中') : (data.enabled ? _('已启用但未运行') : _('服务未启用'))),
			check(_('核心文件'), data.hasBin ? 'ok' : 'bad', data.binpath + ' · ' + data.version),
			check(_('配置文件'), data.hasConfig ? 'ok' : 'bad', data.configpath),
			check(_('配置校验'), configOk == null ? 'warn' : (configOk ? 'ok' : 'bad'), configDetail),
			check(_('防火墙后端'), data.backend !== 'unknown' ? 'ok' : 'bad', data.backend),
			check(_('重定向模式'), data.mode === 'none' ? 'warn' : (data.applied ? 'ok' : 'bad'), data.mode === 'none' ? _('未接管 DNS') : (data.applied ? _('已生效') : _('未生效'))),
			check(_('DNS 端口监听'), !data.running ? 'warn' : (dnsSeen ? 'ok' : 'bad'), _('端口 ') + data.dnsPort),
			check(_('Web 端口监听'), !data.running ? 'warn' : (webSeen ? 'ok' : 'warn'), _('端口 ') + data.httpPort),
			check(_('工作目录磁盘'), diskPct >= 95 ? 'bad' : diskPct >= 85 ? 'warn' : 'ok', data.disk || _('无法读取')),
			check(_('核心更新锁'), data.lock ? 'warn' : 'ok', data.lock ? _('更新进行中') : _('空闲'))
		];

		function pre(text) {
			var p = E('pre', { 'class': 'adg-diag-pre' });
			p.textContent = text || _('（无）');
			return p;
		}

		var report = [
			'=== AdGuardHome 诊断 ===',
			'启用: ' + data.enabled + ' / 运行: ' + data.running,
			'核心: ' + data.binpath + ' (' + data.version + ')',
			'配置: ' + data.configpath,
			'校验: ' + configDetail,
			'模式: ' + data.mode + ' / 生效: ' + data.applied + ' / 后端: ' + data.backend,
			'DNS 端口: ' + data.dnsPort + ' / Web 端口: ' + data.httpPort,
			'磁盘: ' + data.disk,
			'内存: ' + data.mem.replace(/\n/g, ' | '),
			'备份: ' + data.backups.replace(/\n/g, ' ') || _('（无）'),
			'旧核心: ' + data.old,
			'--- 端口 ---', data.ports,
			'--- 规则 ---', data.rules,
			'--- 系统日志 ---', data.logs,
			'--- 运行日志 ---', data.filelog
		].join('\n');

		var reportPane = pre(report);
		reportPane.id = 'adg-report';
		var msg = E('span', { 'class': 'adg-actmsg' });

		var refresh = E('a', { 'class': 'btn cbi-button', 'href': '?' }, _('Refresh'));
		var copy = E('button', { 'type': 'button', 'class': 'btn cbi-button' }, _('Copy diagnostics'));
		var backup = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply' }, _('Backup config'));
		var restore = E('button', { 'type': 'button', 'class': 'btn cbi-button' }, _('Restore config'));
		var rollback = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'disabled': data.old ? null : 'disabled' }, _('Rollback core'));

		copy.addEventListener('click', function() {
			var text = reportPane.textContent || '';
			if (navigator.clipboard) navigator.clipboard.writeText(text).then(function() { msg.textContent = _('已复制'); }).catch(function() {});
			else {
				var ta = E('textarea', {}); ta.value = text; document.body.appendChild(ta); ta.select();
				try { document.execCommand('copy'); msg.textContent = _('已复制'); } catch (e) {}
				ta.remove();
			}
		});

		function action(script, question) {
			if (question && !window.confirm(question)) return;
			msg.textContent = _('处理中…');
			common.run('/bin/sh', [ '-c', script ]).then(function(r) {
				if (r.code !== 0) {
					msg.textContent = (r.stderr || r.stdout || _('操作失败')).trim();
					common.notify(msg.textContent, 'error');
					return;
				}
				msg.textContent = _('完成，正在刷新…');
				window.setTimeout(function() { location.reload(); }, 700);
			}).catch(function(err) { msg.textContent = String(err); });
		}

		backup.addEventListener('click', function() {
			action('cp -p ' + shq(data.configpath) + ' ' + shq(data.configpath) + '.bak.$(date +%Y%m%d-%H%M%S) && ls -1t ' + shq(data.configpath) + '.bak.* 2>/dev/null | tail -n +6 | xargs -r rm -f');
		});
		restore.addEventListener('click', function() {
			action('src=$(ls -1t ' + shq(data.configpath) + '.bak* 2>/dev/null | grep -v before-restore | head -n1); [ -n "$src" ] || { echo "没有可用备份"; exit 1; }; cp -p ' + shq(data.configpath) + ' ' + shq(data.configpath) + '.before-restore 2>/dev/null; cp -p "$src" ' + shq(data.configpath) + '; /etc/init.d/AdGuardHome reload >/dev/null 2>&1 &', _('恢复最近的配置备份？当前配置会保存为 .before-restore'));
		});
		rollback.addEventListener('click', function() {
			action('test -e ' + shq(data.binpath + '.old') + ' || { echo "没有可回滚的核心"; exit 1; }; cp -p ' + shq(data.binpath + '.old') + ' ' + shq(data.binpath) + ' && chmod 755 ' + shq(data.binpath) + '; /etc/init.d/AdGuardHome reload >/dev/null 2>&1 &', _('回滚到上一版核心？'));
		});

		var toolbar = E('div', { 'class': 'adg-diag-toolbar' }, [ refresh, copy, backup, restore, rollback, msg ]);
		root.appendChild(toolbar);
		root.appendChild(E('div', { 'class': 'adg-diag-grid' }, checks));
		[ [ _('端口监听'), data.ports ], [ _('重定向规则'), data.rules ], [ _('磁盘 / 内存'), data.disk + '\n' + data.mem ], [ _('配置备份'), data.backups ], [ _('系统日志（logread -e AdGuardHome）'), data.logs ], [ _('运行日志'), data.filelog ], [ _('完整诊断报告'), report ] ].forEach(function(item, i) {
			root.appendChild(E('div', { 'class': 'adg-diag-section' }, item[0]));
			root.appendChild(i === 6 ? reportPane : pre(item[1]));
		});
		return root;
	}
});
