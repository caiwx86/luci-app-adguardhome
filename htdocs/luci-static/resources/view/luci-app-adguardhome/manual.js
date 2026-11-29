'use strict';
'require view';
'require uci';
'require fs';
'require ui';
'require view.luci-app-adguardhome.common as common';

var YAML_TMP = '/tmp/AdGuardHometmpconfig.yaml';
var YAML_ERR = '/tmp/AdGuardHometest.log';
var TEMPLATE = '/usr/share/AdGuardHome/AdGuardHome_template.yaml';

function loadCss(href) {
	if (document.querySelector('link[href="' + href + '"]')) return;
	document.head.appendChild(E('link', { 'rel': 'stylesheet', 'href': href }));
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

function resolvers(text) {
	var lines = (text || '').split('\n');
	var out = '';
	lines.forEach(function(line) {
		var m = line.match(/^[^#]*nameserver\s+([^\s]+)/);
		if (m) out += '  - ' + m[1] + '\n';
	});
	return out;
}

return view.extend({
	load: function() {
		return uci.load('AdGuardHome').then(function() {
			var configpath = uci.get('AdGuardHome', 'AdGuardHome', 'configpath') || '/etc/AdGuardHome.yaml';
			var binpath = uci.get('AdGuardHome', 'AdGuardHome', 'binpath') || '/usr/bin/AdGuardHome';
			return Promise.all([
				fs.read(YAML_TMP).catch(function() { return null; }),
				fs.read(configpath).catch(function() { return null; }),
				fs.read(YAML_ERR).catch(function() { return ''; }),
				fs.read('/tmp/resolv.conf.d/resolv.conf.auto').catch(function() { return ''; }),
				fs.stat(binpath).then(function() { return true; }).catch(function() { return false; })
			]).then(function(r) {
				var text = r[0] || r[1] || '';
				var fromTemplate = false;
				if (!text) {
					fromTemplate = true;
				}
				return {
					configpath: configpath,
					binpath: binpath,
					text: text,
					draft: !!r[0],
					error: r[2] || '',
					resolv: resolvers(r[3]),
					hasBin: r[4],
					fromTemplate: fromTemplate
				};
			});
		});
	},

	render: function(data) {
		common.addStyles();
		loadCss('/luci-static/resources/codemirror/lib/codemirror.css');
		loadCss('/luci-static/resources/codemirror/theme/dracula.css');
		loadCss('/luci-static/resources/codemirror/addon/fold/foldgutter.css');

		var root = E('div', { 'class': 'adg-wrap adg-manual' });
		var warning = !data.hasBin ? E('div', { 'class': 'adg-manual-warning' }, _('WARNING: no binary found, config validation will be skipped')) : '';

		var area = E('textarea', { 'id': 'adg-yaml-editor', 'spellcheck': 'false', 'rows': '30' });
		area.value = data.text;

		var errPane = E('pre', { 'class': 'adg-manual-error' });
		errPane.textContent = data.error || '';
		errPane.style.display = data.error ? 'block' : 'none';

		var editor = null;
		function value() {
			return editor ? editor.getValue() : area.value;
		}
		function setValue(v) {
			if (editor) editor.setValue(v || '');
			else area.value = v || '';
		}

		var save = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-save' }, _('保存'));
		var apply = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply' }, _('保存并应用'));
		var templateBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button' }, _('Use template'));
		var reloadBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button' }, _('Reload Config'));

		function writeConfig(applyNow) {
			var v = value();
			if (!v || !v.trim()) {
				common.notify(_('配置内容为空'), 'error');
				return;
			}
			save.disabled = apply.disabled = true;
			fs.write(YAML_TMP, v).then(function() {
				if (!data.hasBin)
					return { code: 0, stdout: '', stderr: '' };
				return common.run(data.binpath, [ '-c', YAML_TMP, '--check-config' ]);
			}).then(function(r) {
				if (r.code !== 0) {
					return fs.read(YAML_ERR).catch(function() { return r.stderr || ''; }).then(function(err) {
						errPane.textContent = err || r.stderr || _('配置校验失败');
						errPane.style.display = 'block';
						throw new Error(_('配置校验失败'));
					});
				}
				return fs.read(data.configpath).catch(function() { return ''; }).then(function(old) {
					if (old) return fs.write(data.configpath + '.bak', old);
			}).then(function() {
					return fs.write(data.configpath, v);
				}).then(function() {
					return fs.remove(YAML_TMP).catch(function() {});
				}).then(function() {
					errPane.style.display = 'none';
					common.notify(_('配置已保存'));
					if (applyNow) {
						common.runInit('reload');
						common.notify(_('正在重载 AdGuardHome…'));
					}
				});
			}).catch(function(err) {
				common.notify(_('保存失败：') + (err.message || err), 'error');
			}).finally(function() {
				save.disabled = apply.disabled = false;
			});
		}

		save.addEventListener('click', function() { writeConfig(false); });
		apply.addEventListener('click', function() { writeConfig(true); });

		reloadBtn.addEventListener('click', function() {
			fs.read(data.configpath).then(function(v) { setValue(v || ''); common.notify(_('已重新加载配置')); })
			.catch(function(err) { common.notify(_('读取配置失败：') + err, 'error'); });
		});

		templateBtn.addEventListener('click', function() {
			if (!window.confirm(_('即将用模板覆盖当前 YAML，未保存的修改将丢失，是否继续？'))) return;
			fs.read(TEMPLATE).then(function(t) {
				var text = t || '';
				text = text.replace(/^#bootstrap_dns$/gm, data.resolv).replace(/^#upstream_dns$/gm, data.resolv);
				setValue(text);
			}).catch(function(err) { common.notify(_('读取模板失败：') + err, 'error'); });
		});

		var toolbar = E('div', { 'class': 'adg-manual-toolbar' }, [ save, apply, templateBtn, reloadBtn ]);
		if (warning) root.appendChild(warning);
		root.appendChild(toolbar);
		root.appendChild(area);
		root.appendChild(errPane);

		// Load CodeMirror after the textarea is in the DOM.
		Promise.all([
			loadScript('/luci-static/resources/codemirror/lib/codemirror.js')
		]).then(function() {
			return loadScript('/luci-static/resources/codemirror/mode/yaml/yaml.js');
		}).then(function() {
			if (typeof CodeMirror === 'undefined') return;
			editor = CodeMirror.fromTextArea(area, {
				mode: 'text/yaml',
				lineNumbers: true,
				theme: 'dracula',
				lineWrapping: true,
				showCursorWhenSelecting: true
			});
			editor.setSize('100%', '62vh');
		}).catch(function() {});
		return root;
	}
});
