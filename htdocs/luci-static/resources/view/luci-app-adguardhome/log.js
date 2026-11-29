'use strict';
'require view';
'require uci';
'require fs';
'require ui';
'require view.luci-app-adguardhome.common as common';

function pad(n) { return n < 10 ? '0' + n : '' + n; }

function lineToLocal(line) {
	var m = line.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
	if (!m) {
		m = line.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
	}
	if (!m) return line;
	var dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
	if (isNaN(dt.getTime())) return line;
	return dt.getFullYear() + '/' + pad(dt.getMonth() + 1) + '/' + pad(dt.getDate()) + ' ' +
		pad(dt.getHours()) + ':' + pad(dt.getMinutes()) + ':' + pad(dt.getSeconds()) + line.substring(m[0].length);
}

function lineToUTC(line) {
	var m = line.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
	if (!m) return line;
	var dt = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
	if (isNaN(dt.getTime())) return line;
	return dt.getUTCFullYear() + '/' + pad(dt.getUTCMonth() + 1) + '/' + pad(dt.getUTCDate()) + ' ' +
		pad(dt.getUTCHours()) + ':' + pad(dt.getUTCMinutes()) + ':' + pad(dt.getUTCSeconds()) + line.substring(m[0].length);
}

function highlight(line, isError) {
	var cls = 'adg-info';
	var l = line.toLowerCase();
	if (l.indexOf('error') >= 0 || l.indexOf('fatal') >= 0 || l.indexOf('panic') >= 0) cls = 'adg-error';
	else if (l.indexOf('warn') >= 0) cls = 'adg-warn';
	else if (l.indexOf('debug') >= 0 || l.indexOf('trace') >= 0) cls = 'adg-debug';
	var span = E('span', { 'class': 'adg-line ' + cls });
	span.textContent = line;
	return span;
}

return view.extend({
	load: function() {
		return uci.load('AdGuardHome').then(function() {
			var logfile = uci.get('AdGuardHome', 'AdGuardHome', 'logfile') || '';
			var readPath = logfile;
			var boot = Promise.resolve();
			if (logfile === 'syslog') {
				readPath = '/tmp/AdGuardHometmp.log';
				boot = common.run('/usr/share/AdGuardHome/getsyslog.sh', []).catch(function() {});
			}
			return boot.then(function() {
				return fs.read(readPath).catch(function() { return ''; });
			}).then(function(text) {
				return { logfile: logfile, readPath: readPath, text: text || '' };
			});
		});
	},

	render: function(data) {
		common.addStyles();
		var root = E('div', { 'class': 'adg-wrap' });
		var noLog = !data.logfile;
		var isReverse = true;
		var isLocal = data.logfile !== 'syslog';
		var pane = E('pre', { 'class': 'adg-log-pane' });
		var syslogPane = E('pre', { 'class': 'adg-log-pane', 'style': 'height:22vh;min-height:140px;display:none;margin-top:6px;' });

		if (noLog) {
			root.appendChild(E('div', { 'class': 'adg-empty-state warn' }, [
				E('div', { 'class': 'adg-empty-icon' }, '!'),
				E('div', { 'class': 'adg-empty-body' }, [
					E('div', { 'class': 'adg-empty-title' }, _('运行日志未配置')),
					E('div', { 'class': 'adg-empty-desc' }, _('请在「基础设置 → 路径与日志 → 运行日志」填入日志路径（如 /tmp/AdGuardHome.log），或填 syslog 写入系统日志。')),
					E('a', { 'class': 'btn cbi-button cbi-button-apply', 'href': L.url('admin', 'services', 'AdGuardHome', 'base') }, _('去设置'))
				])
			]));
			return root;
		}

		var reverseBox = E('input', { 'type': 'checkbox', 'checked': 'checked' });
		var localBox = E('input', { 'type': 'checkbox', 'checked': isLocal ? 'checked' : null });
		var controls = E('div', { 'class': 'adg-log-controls' }, [
			E('label', { 'class': 'adg-check' }, [ reverseBox, E('span', {}, _('reverse')) ]),
			data.logfile !== 'syslog' ? E('label', { 'class': 'adg-check' }, [ localBox, E('span', {}, _('localtime')) ]) : ''
		]);

		function transform(text) {
			var lines = (text || '').split('\n');
			if (!lines.length || (lines.length === 1 && lines[0] === '')) return [];
			if (data.logfile !== 'syslog' && localBox.checked)
				lines = lines.map(lineToLocal);
			if (reverseBox.checked)
				lines = lines.slice().reverse();
			return lines;
		}

		function paint(text) {
			var lines = transform(text);
			pane.replaceChildren();
			lines.forEach(function(line) { pane.appendChild(highlight(line)); });
			pane.scrollTop = reverseBox.checked ? 0 : pane.scrollHeight;
		}

		paint(data.text);

		reverseBox.addEventListener('change', function() { paint(lastText); });
		localBox.addEventListener('change', function() { paint(lastText); });

		var lastText = data.text;

		var del = E('input', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply', 'value': _('dellog') });
		del.addEventListener('click', function() {
			fs.write(data.readPath, '').then(function() {
				lastText = '';
				paint('');
				common.notify(_('日志已清空'));
			}).catch(function(err) { common.notify(_('清空日志失败：') + err, 'error'); });
		});

		var download = E('input', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply', 'value': _('download log') });
		download.addEventListener('click', function() {
			var dt = new Date();
			var ts = (dt.getMonth() + 1) + '-' + dt.getDate() + '-' + dt.getHours() + '_' + dt.getMinutes();
			var blob = new Blob([pane.textContent || '']);
			var a = E('a', { 'download': 'AdGuardHome' + ts + '.log', 'href': URL.createObjectURL(blob) });
			a.click();
			URL.revokeObjectURL(a.href);
		});

		var actions = E('div', { 'class': 'adg-log-actions' }, [ del, download ]);
		var sysHead = E('div', { 'class': 'adg-syslog-head' }, [
			E('span', {}, _('系统日志（procd / AGH stderr）')),
			E('input', { 'type': 'button', 'class': 'btn cbi-button', 'value': _('加载 / 刷新'), 'click': loadSyslog }),
			E('input', { 'type': 'button', 'class': 'btn cbi-button', 'value': _('下载'), 'click': downloadSyslog })
		]);

		function loadSyslog() {
			syslogPane.style.display = 'block';
			syslogPane.textContent = _('加载中…');
			common.run('/sbin/logread', [ '-e', 'AdGuardHome' ]).then(function(r) {
				syslogPane.textContent = (r.stdout || '').trim() || _('（无系统日志）');
			}).catch(function(err) { syslogPane.textContent = String(err); });
			return false;
		}

		function downloadSyslog() {
			var dt = new Date();
			var ts = (dt.getMonth() + 1) + '-' + dt.getDate() + '-' + dt.getHours() + '_' + dt.getMinutes();
			var blob = new Blob([syslogPane.textContent || '']);
			var a = E('a', { 'download': 'AdGuardHome-syslog-' + ts + '.log', 'href': URL.createObjectURL(blob) });
			a.click();
			URL.revokeObjectURL(a.href);
			return false;
		}

		root.appendChild(controls);
		root.appendChild(pane);
		root.appendChild(actions);
		root.appendChild(sysHead);
		root.appendChild(syslogPane);

		window.setInterval(function() {
			fs.read(data.readPath).then(function(text) {
				lastText = text || '';
				paint(lastText);
			}).catch(function() {});
		}, 3000);

		return root;
	}
});
