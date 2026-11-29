'use strict';
'require view';
'require uci';
'require fs';
'require ui';
'require view.luci-app-adguardhome.common as common';

var REDIRECT_LABELS = {
	'none': _('未启用'),
	'dnsmasq-upstream': _('作为 dnsmasq 上游'),
	'redirect': _('53 端口劫持'),
	'exchange': _('替代 dnsmasq')
};

function dot(status) {
	return E('span', { 'class': 'adg-ov-dot ' + (status || '') });
}

function card(title, valueNode, subNode) {
	return E('div', { 'class': 'adg-ov-card' }, [
		E('div', { 'class': 'title' }, title),
		valueNode,
		subNode || ''
	]);
}

return view.extend({
	load: function() {
		return uci.load('AdGuardHome').then(function() {
			var binpath = uci.get('AdGuardHome', 'AdGuardHome', 'binpath') || '/usr/bin/AdGuardHome';
			var configpath = uci.get('AdGuardHome', 'AdGuardHome', 'configpath') || '/etc/AdGuardHome.yaml';
			return Promise.all([
				common.serviceStatus(),
				common.firewallBackend(),
				fs.stat(binpath).then(function() { return true; }).catch(function() { return false; }),
				fs.stat(configpath).then(function() { return true; }).catch(function() { return false; })
			]).then(function(r) {
				return {
					running: r[0],
					backend: r[1],
					hasBin: r[2],
					hasConfig: r[3],
					binpath: binpath,
					configpath: configpath,
					httpport: uci.get('AdGuardHome', 'AdGuardHome', 'httpport') || '3000',
					redirect: uci.get('AdGuardHome', 'AdGuardHome', 'redirect') || 'none',
					version: uci.get('AdGuardHome', 'AdGuardHome', 'version') || '-'
				};
			});
		});
	},

	render: function(data) {
		common.addStyles();
		var root = E('div', { 'class': 'adg-wrap adg-ov-root' });

		var statusValue = E('div', { 'class': 'value' }, [ dot(''), _('正在检测…') ]);
		var statusSub = E('div', { 'class': 'sub' }, '\u00a0');
		var toggle = E('input', { 'type': 'checkbox', 'id': 'adg-ov-toggle', 'checked': data.running ? 'checked' : null });
		var switchLabel = E('label', { 'class': 'adg-ov-switch', 'id': 'adg-ov-switch' }, [
			toggle,
			E('span', { 'class': 'track' }, E('span', { 'class': 'knob' }))
		]);

		function paintStatus(running) {
			statusValue.replaceChildren(dot(running ? 'ok' : ''), running ? _('运行中') : _('未运行'));
			statusSub.textContent = running ? _('AdGuardHome 正在处理 DNS 请求') : _('服务未启动');
			toggle.checked = !!running;
		}

		paintStatus(data.running);

		toggle.addEventListener('change', function() {
			var want = toggle.checked;
			switchLabel.classList.add('busy');
			toggle.disabled = true;
			common.run('/sbin/uci', [ 'set', 'AdGuardHome.AdGuardHome.enabled=' + (want ? '1' : '0') ])
			.then(function(r) {
				if (r.code !== 0) throw new Error(r.stderr || _('写入启用状态失败'));
				return common.run('/sbin/uci', [ 'commit', 'AdGuardHome' ]);
			}).then(function(r) {
				if (r.code !== 0) throw new Error(r.stderr || _('提交配置失败'));
				common.runInit(want ? 'start' : 'stop');
				window.setTimeout(function() { location.reload(); }, 2500);
			}).catch(function(err) {
				common.notify(_('切换服务状态失败：') + err, 'error');
				switchLabel.classList.remove('busy');
				toggle.disabled = false;
				toggle.checked = !want;
			});
		});

		var statusCard = E('div', { 'class': 'adg-ov-card' }, [
			E('div', { 'class': 'head' }, [
				E('div', {}, [
					E('div', { 'class': 'title' }, _('服务状态')),
					statusValue
				]),
				switchLabel
			]),
			statusSub
		]);

		var redirectLabel = REDIRECT_LABELS[data.redirect] || data.redirect;
		var redirectCard = card(_('重定向模式'),
			E('div', { 'class': 'value' }, redirectLabel),
			E('div', { 'class': 'sub sub-nowrap', 'title': _('配置「基础设置 → 重定向模式」') + ' · ' + data.backend },
				_('配置「基础设置 → 重定向模式」') + ' · ' + data.backend));

		var coreValue = E('div', { 'class': 'value' }, data.hasBin ? data.version : E('span', { 'style': 'color:#b03030;' }, _('未安装')));
		var coreSub;
		if (!data.hasConfig)
			coreSub = E('div', { 'class': 'sub' }, E('span', { 'style': 'color:#e0a02f;' }, _('配置文件缺失')));
		else if (!data.hasBin)
			coreSub = E('div', { 'class': 'sub' }, _('点击「基础设置 → 更新核心版本」下载'));
		else
			coreSub = E('div', { 'class': 'sub' }, data.binpath);
		var coreCard = E('div', { 'class': 'adg-ov-card' }, [
			E('div', { 'class': 'title' }, _('核心版本')),
			coreValue,
			coreSub
		]);

		var grid = E('div', { 'class': 'adg-ov-grid' }, [statusCard, redirectCard, coreCard]);
		var webui = E('a', {
			'class': 'primary',
			'id': 'adg-ov-webui',
			'target': '_blank',
			'rel': 'noopener',
			'href': 'http://' + window.location.hostname + ':' + data.httpport + '/'
		}, _('打开 Web 控制台') + ' :' + data.httpport);

		var actions = E('div', { 'class': 'adg-ov-actions' }, [
			webui,
			E('a', { 'href': L.url('admin', 'services', 'AdGuardHome', 'base') }, _('基础设置')),
			E('a', { 'href': L.url('admin', 'services', 'AdGuardHome', 'tools') }, _('运维')),
			E('a', { 'href': L.url('admin', 'services', 'AdGuardHome', 'log') }, _('查看日志'))
		]);

		root.appendChild(grid);
		root.appendChild(actions);

		window.setInterval(function() {
			common.serviceStatus().then(paintStatus);
		}, 5000);

		return root;
	}
});
