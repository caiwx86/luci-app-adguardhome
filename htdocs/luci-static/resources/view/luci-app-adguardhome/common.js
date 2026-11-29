'use strict';
'require fs';
'require uci';
'require ui';
'require baseclass';

var AGH_INIT = '/etc/init.d/AdGuardHome';

function pageIsDark() {
	var html = document.documentElement;
	var body = document.body;
	var classes = (html.className || '') + ' ' + (body ? body.className : '');
	if (/(^|\s)dark(\s|$)/.test(classes))
		return true;

	// The theme used by this router exposes data-darkmode=true as a
	// capability flag too; the computed page background is authoritative.
	var bg = window.getComputedStyle(html).backgroundColor || '';
	var m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
	if (m) {
		var lum = (0.2126 * parseInt(m[1], 10) + 0.7152 * parseInt(m[2], 10) + 0.0722 * parseInt(m[3], 10)) / 255;
		if (lum < 0.42) return true;
		if (lum > 0.58) return false;
	}

	return html.getAttribute('data-darkmode') === 'true' &&
		window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function syncTheme() {
	var dark = pageIsDark();
	document.querySelectorAll('.adg-wrap').forEach(function(node) {
		node.classList.toggle('adg-dark', dark);
	});
}

function addStyles() {
	var id = 'adg-shared-css';
	var link = document.getElementById(id);
	if (!link) {
		var href = L.resource('adguardhome/adg.css');
		if (href.indexOf('?') < 0)
			href += '?v=27';
		link = E('link', {
			'id': id,
			'rel': 'stylesheet',
			'href': href
		});
		document.head.appendChild(link);
	}

	if (!window.__adgThemeObserver && window.MutationObserver && document.body) {
		var obs = new MutationObserver(syncTheme);
		obs.observe(document.documentElement, { attributes: true, attributeFilter: [ 'class', 'data-darkmode' ] });
		obs.observe(document.body, { attributes: true, attributeFilter: [ 'class' ] });
		obs.observe(document.body, { childList: true, subtree: true });
		window.__adgThemeObserver = obs;
	}
	syncTheme();
}

function notify(text, type) {
	if (window.ui && ui.addNotification) {
		var p = E('p', {}, text);
		ui.addNotification(null, p, type || 'info');
	}
}

function run(command, args) {
	return fs.exec(command, args || []).catch(function(err) {
		return { code: -1, stdout: '', stderr: String(err) };
	});
}

function runInit(action) {
	return run(AGH_INIT, [action]);
}

function serviceStatus() {
	return runInit('status').then(function(r) {
		return r.code === 0;
	});
}

function readDnsPort(path) {
	return fs.read(path).then(function(text) {
		var inDns = false, port = '53';
		var lines = text.split('\n');
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i];
			if (/^dns:\s*$/.test(line) || /^dns:\s*#/.test(line)) {
				inDns = true;
			}
			else if (/^\S/.test(line)) {
				inDns = false;
			}
			else if (inDns) {
				var m = line.match(/^\s+port:\s*(\d+)/);
				if (m) {
					port = (m[1] === '0') ? '53' : m[1];
					break;
				}
			}
		}
		return port;
	}).catch(function() { return '53'; });
}

function firewallBackend() {
	return Promise.all([
		fs.stat('/sbin/fw4').then(function() { return true; }).catch(function() { return false; }),
		fs.stat('/usr/sbin/fw4').then(function() { return true; }).catch(function() { return false; }),
		fs.stat('/sbin/iptables').then(function() { return true; }).catch(function() { return false; }),
		fs.stat('/usr/sbin/iptables').then(function() { return true; }).catch(function() { return false; })
	]).then(function(r) {
		if (r[0] || r[1]) return 'nftables (fw4)';
		if (r[2] || r[3]) return 'iptables (fw3)';
		return 'unknown';
	});
}

function readRedirectState() {
	// /var/run is readable for root, but fs.read can be denied by the
	// session ACL on some LuCI builds. The shell command is fixed text and
	// reads the same two state files.
	return run('/bin/sh', [ '-c', 'cat /var/run/AdGuardHome-redirect.state 2>/dev/null; echo; cat /var/run/AdGredir 2>/dev/null' ]).then(function(r) {
		var lines = ((r && r.stdout) || '').split(String.fromCharCode(10));
		var state = (lines[0] || '').trim();
		var old = (lines[1] || '').trim();
		var parts = state.split('|');
		if (parts.length > 2 && parts[2] === '1') {
			return { mode: parts[0] || '', port: parts[1] || '', applied: true };
		}
		return { mode: parts[0] || '', port: parts[1] || '', applied: old === '1' };
	});
}

function wanDevice() {
	return uci.get('network', 'wan', 'device') || uci.get('network', 'wan', 'ifname') || 'wan';
}

function addWrap(node) {
	node.classList.add('adg-wrap');
	return node;
}

return baseclass.extend({
	AGH_INIT: AGH_INIT,
	addStyles: addStyles,
	notify: notify,
	run: run,
	runInit: runInit,
	serviceStatus: serviceStatus,
	readDnsPort: readDnsPort,
	firewallBackend: firewallBackend,
	readRedirectState: readRedirectState,
	wanDevice: wanDevice,
	addWrap: addWrap
});
