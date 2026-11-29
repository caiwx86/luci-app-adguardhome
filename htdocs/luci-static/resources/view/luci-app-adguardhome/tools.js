'use strict';
'require view';
'require uci';
'require fs';
'require ui';
'require view.luci-app-adguardhome.common as common';

var REDIRECT_LABELS = {
	'none': _('未接管 DNS'),
	'dnsmasq-upstream': _('dnsmasq 上游'),
	'redirect': _('53 端口劫持'),
	'exchange': _('替代 dnsmasq')
};

var UPPROTECT = [
	[ '$binpath', _('核心执行文件 (覆盖固件自带核心)') ],
	[ '$configpath', _('配置文件 (必选)') ],
	[ '$logfile', _('日志文件') ],
	[ '$workdir/data/sessions.db', _('登录会话 sessions.db (推荐)') ],
	[ '$workdir/data/stats.db', _('统计 stats.db (推荐)') ],
	[ '$workdir/data/querylog.json', _('查询日志 querylog.json (占空间)') ],
	[ '$workdir/data/filters', _('过滤规则 filters (推荐)') ]
];

var BACKUPFILES = [
	[ 'filters', 'filters' ],
	[ 'stats.db', 'stats.db' ],
	[ 'querylog.json', 'querylog.json' ],
	[ 'sessions.db', 'sessions.db' ]
];

var CRONTAB = [
	[ 'autoupdate', _('Auto update core') ],
	[ 'cutquerylog', _('Auto tail querylog') ],
	[ 'cutruntimelog', _('Auto tail runtime log') ],
	[ 'autohost', _('Auto update ipv6 hosts and restart adh') ]
];

function arr(value) {
	if (Array.isArray(value)) return value;
	if (typeof value === 'string' && value !== '') return value.split(/\s+/);
	return [];
}

function loadScript(src) {
	if (document.querySelector('script[src="' + src + '"]')) return Promise.resolve();
	return new Promise(function(resolve) {
		var s = E('script', { 'src': src });
		s.onload = resolve;
		s.onerror = resolve;
		document.head.appendChild(s);
	});
}

function row(title, desc, field) {
	return E('div', { 'class': 'cbi-value adg-tools-row' }, [
		E('label', { 'class': 'cbi-value-title' }, title),
		E('div', { 'class': 'cbi-value-field' }, [ field, desc ? E('div', { 'class': 'cbi-value-description' }, desc) : '' ])
	]);
}

function checks(values, selectedValues) {
	var box = E('div', { 'class': 'adg-tools-checks' });
	values.forEach(function(item) {
		var input = E('input', { 'type': 'checkbox', 'value': item[0], 'checked': selectedValues.indexOf(item[0]) >= 0 ? 'checked' : null });
		box.appendChild(E('label', { 'class': 'adg-tools-check' }, [ input, E('span', {}, item[1]) ]));
	});
	return box;
}

function selected(box) {
	return Array.from(box.querySelectorAll('input[type="checkbox"]:checked')).map(function(i) { return i.value; });
}

function uciRun(args) {
	return common.run('/sbin/uci', args);
}

function setList(option, values) {
	return uciRun([ '-q', 'delete', 'AdGuardHome.AdGuardHome.' + option ]).then(function() {
		var p = Promise.resolve();
		values.forEach(function(v) {
			p = p.then(function() {
				return uciRun([ 'add_list', 'AdGuardHome.AdGuardHome.' + option + '=' + v ]);
			});
		});
		return p;
	});
}

return view.extend({
	load: function() {
		return uci.load('AdGuardHome').then(function() {
			return Promise.all([
				common.serviceStatus(),
				common.readRedirectState(),
				fs.read('/usr/share/AdGuardHome/links.txt').catch(function() { return ''; })
			]).then(function(r) {
				return {
					running: r[0],
					redirectMode: uci.get('AdGuardHome', 'AdGuardHome', 'redirect') || 'none',
					redirectApplied: !!(r[1] && r[1].applied),
					links: r[2] || '',
					upprotect: arr(uci.get('AdGuardHome', 'AdGuardHome', 'upprotect')),
					backupfile: arr(uci.get('AdGuardHome', 'AdGuardHome', 'backupfile')),
					backupwdpath: uci.get('AdGuardHome', 'AdGuardHome', 'backupwdpath') || '/etc/AdGuardHome',
					crontab: arr(uci.get('AdGuardHome', 'AdGuardHome', 'crontab')),
					hashpass: uci.get('AdGuardHome', 'AdGuardHome', 'hashpass') || ''
				};
			});
		});
	},

	render: function(data) {
		common.addStyles();
		var root = E('div', { 'class': 'adg-wrap adg-tools' });

		var redirectLabel = REDIRECT_LABELS[data.redirectMode] || data.redirectMode;
		var redirectClass = data.redirectMode === 'none' ? 'adg-status-redirect-no' :
			(data.redirectApplied ? 'adg-status-redirect-yes' : 'adg-status-redirect-no');
		var status = E('div', { 'class': 'adg-status-bar' }, [
			E('span', { 'class': 'adg-status-badge ' + (data.running ? 'adg-status-running' : 'adg-status-stopped') }, data.running ? _('RUNNING') : _('NOT RUNNING')),
			E('span', { 'class': 'adg-status-badge ' + redirectClass }, redirectLabel + (data.redirectMode !== 'none' && !data.redirectApplied ? ' · ' + _('未生效') : ''))
		]);

		var hash = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': data.hashpass, 'placeholder': _('留空表示不修改') });
		var hashBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply' }, _('生成哈希'));
		var hashMsg = E('div', { 'class': 'cbi-value-description' }, _('Press load culculate model and culculate finally save/apply'));
		hashBtn.addEventListener('click', function() {
			if (window.TwinBcrypt && hash.value) {
				hash.value = TwinBcrypt.hashSync(hash.value);
				hashMsg.textContent = _('哈希已生成，点击保存写入 UCI');
			} else {
				hashMsg.textContent = _('bcrypt 库未加载，可直接填写已计算好的哈希');
			}
		});

		var hashField = E('div', { 'class': 'adg-tools-inline' }, [ hash, hashBtn ]);
		var hashRow = row(_('Change browser management password'), null, hashField);
		hashRow.querySelector('.cbi-value-field').appendChild(hashMsg);

		var upprotect = checks(UPPROTECT, data.upprotect);
		var backupfile = checks(BACKUPFILES, data.backupfile);
		var backupwd = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': data.backupwdpath });
		var crontab = checks(CRONTAB, data.crontab);
		var links = E('textarea', { 'class': 'cbi-input-textarea', 'rows': '4', 'spellcheck': 'false' });
		links.value = data.links;

		var section = E('div', { 'class': 'adg-tools-section' }, [
			E('h3', {}, _('运维')),
			E('div', { 'class': 'cbi-section-node' }, [
				hashRow,
				row(_('Keep files when system upgrade'), _('刷固件 (sysupgrade) 时保留这些文件。核心执行文件不要保留，否则升级后镜像自带的新核心会被旧核心覆盖。'), upprotect),
				row(_('Backup workdir files when shutdown'), _('仅当工作目录位于 tmpfs 时勾选；持久化路径无需备份。'), backupfile),
				row(_('Backup workdir path'), '', backupwd),
				row(_('Crontab task'), _('Please change time and args in crontab'), crontab),
				row(_('Download links for update'), '每行一个下载地址，支持 Arch 与 latest_ver 变量；官方源失败后依次尝试。', links)
			])
		]);

		var save = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-save' }, _('保存'));
		var apply = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply' }, _('保存并应用'));
		var actions = E('div', { 'class': 'adg-tools-actions' }, [ save, apply ]);

		function saveAll(applyNow) {
			save.disabled = apply.disabled = true;
			var jobs = [];
			jobs.push(setList('upprotect', selected(upprotect)));
			jobs.push(setList('backupfile', selected(backupfile)));
			jobs.push(setList('crontab', selected(crontab)));
			jobs.push(uciRun([ 'set', 'AdGuardHome.AdGuardHome.backupwdpath=' + backupwd.value ]));
			if (hash.value) jobs.push(uciRun([ 'set', 'AdGuardHome.AdGuardHome.hashpass=' + hash.value ]));
			Promise.all(jobs).then(function() {
				return uciRun([ 'commit', 'AdGuardHome' ]);
			}).then(function(r) {
				if (r.code !== 0) throw new Error(r.stderr || _('保存 UCI 失败'));
				return fs.write('/usr/share/AdGuardHome/links.txt', links.value || '');
			}).then(function() {
				common.notify(_('设置已保存'));
				if (applyNow) common.runInit('reload');
			}).catch(function(err) {
				common.notify(_('保存失败：') + (err.message || err), 'error');
			}).finally(function() {
				save.disabled = apply.disabled = false;
			});
		}

		save.addEventListener('click', function() { saveAll(false); });
		apply.addEventListener('click', function() { saveAll(true); });

		root.appendChild(status);
		root.appendChild(section);
		root.appendChild(actions);

		loadScript('/luci-static/resources/twin-bcrypt.min.js');
		return root;
	}
});
